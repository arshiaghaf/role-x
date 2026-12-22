import { DEFAULT_SETTINGS, readSettings, saveSetting, grantConsent, getStorage, type Settings } from './shared/settings';
import { BioCache } from './core';
import { ExtensionContext } from './shared/context';
import { cacheClearTime, observationsAfterClear } from './shared/cache-fence';

const status = document.querySelector<HTMLElement>('#save-status')!;
let settings: Settings = { ...DEFAULT_SETTINGS };
let saving = Promise.resolve();
let settingsRevision = 0;
let cacheCountRevision = 0;
let pendingSaves = 0;
const controls = document.querySelectorAll<HTMLInputElement>('input');
const consentButton = document.querySelector<HTMLButtonElement>('#grant-consent')!;
const consentPanel = document.querySelector<HTMLElement>('#first-run')!;
const form = document.querySelector<HTMLFormElement>('#settings-form')!;
const cacheTotal = document.querySelector<HTMLElement>('#cache-total')!;
const context = new ExtensionContext(() => {
  controls.forEach(control => { control.disabled = true; });
  consentButton.disabled = true;
  document.querySelector<HTMLButtonElement>('#clear-cache')!.disabled = true;
  status.textContent = 'Extension reloaded. Reopen settings to continue.';
});
// Do not let an early edit replace preferences that have not loaded yet.
controls.forEach(control => { control.disabled = true; });

function applyTheme() {
  document.documentElement.dataset.xRoleTheme = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function preview() {
  applyTheme();
  const badge = document.querySelector<HTMLElement>('#preview-badge')!;
  badge.dataset.size = 'small';
  badge.dataset.background = 'true';
  badge.hidden = !settings.enabled;
  document.querySelector<HTMLElement>('#preview-role')!.textContent = settings.showRole ? 'Designer' : '';
  document.querySelector<HTMLElement>('#extension-status')!.textContent = settings.enabled ? 'Role-X is on' : 'Role-X is paused';
  document.querySelector<HTMLElement>('#extension-state')!.dataset.state = settings.enabled ? 'on' : 'off';
}

function populate() {
  for (const key of ['enabled', 'showRole'] as const) {
    (document.querySelector(`[name="${key}"]`) as HTMLInputElement).checked = settings[key];
  }
  preview();
}

async function cacheCount() {
  const revision = ++cacheCountRevision;
  if (!settings.consentGranted) return;
  const storage = context.run(getStorage);
  const data = storage ? await context.runAsync(() => storage.get(['xRoleCache', 'xRoleCacheClearedAt'])) : undefined;
  if (!context.active || revision !== cacheCountRevision) return;
  const cache = new BioCache();
  cache.restore(observationsAfterClear(data?.xRoleCache, cacheClearTime(data?.xRoleCacheClearedAt)));
  document.querySelector<HTMLElement>('#cache-count')!.textContent = String(cache.snapshot().length);
}

async function refreshSettings() {
  const revision = ++settingsRevision;
  const loaded = await readSettings(context);
  if (!context.active || revision !== settingsRevision) return;
  settings = loaded;
  populate();
  consentPanel.hidden = settings.consentGranted;
  form.hidden = !settings.consentGranted;
  cacheTotal.hidden = !settings.consentGranted;
  consentButton.disabled = settings.consentGranted;
  controls.forEach(control => { control.disabled = !settings.consentGranted; });
  void cacheCount().catch(() => {});
}

function reportReadError(error: unknown) {
  consentButton.disabled = true;
  controls.forEach(control => { control.disabled = true; });
  status.textContent = `Could not read local settings: ${(error as Error).message}`;
}

consentButton.addEventListener('click', async () => {
  if (!context.active || consentButton.disabled || settings.consentGranted) return;
  consentButton.disabled = true;
  const moveFocus = document.activeElement === consentButton;
  status.textContent = 'Enabling Role-X…';
  pendingSaves++;
  try {
    await grantConsent(context);
    if (!context.active) return;
    await refreshSettings();
    if (!context.active || !settings.consentGranted) return;
    if (moveFocus) document.querySelector<HTMLInputElement>('[name="enabled"]')!.focus();
    status.textContent = 'Role-X enabled. Refresh X to see badges on already-loaded posts.';
  } catch (error) {
    if (context.active) {
      status.textContent = `Could not enable Role-X: ${(error as Error).message}`;
      consentButton.disabled = false;
    }
  } finally { pendingSaves--; }
});

form.addEventListener('change', event => {
  if (!context.active || Array.from(controls).some(control => control.disabled)) return;
  const target = event.target as HTMLInputElement | null;
  if (!target || (target.name !== 'enabled' && target.name !== 'showRole')) return;
  const key = target.name;
  const value = target.checked;
  const revision = ++settingsRevision;
  settings = { ...settings, [key]: value };
  preview();
  status.textContent = 'Saving…';
  pendingSaves++;
  saving = saving.catch(() => {}).then(() => saveSetting(key, value, context)).then(() => {
    if (context.active && revision === settingsRevision) status.textContent = 'Saved on this device';
  }).catch(error => {
    if (context.active && revision === settingsRevision) status.textContent = error.message;
  }).finally(() => {
    pendingSaves--;
    if (!pendingSaves && context.active) void refreshSettings().catch(reportReadError);
  });
});

document.querySelector<HTMLButtonElement>('#clear-cache')!.addEventListener('click', async event => {
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true;
  try {
    const storage = context.run(getStorage);
    if (!context.active) return;
    if (!storage) throw new Error('Extension storage is unavailable.');
    // Session tombstone makes already-open tabs forget observations too.
    await context.runAsync(() => storage.set({ xRoleCache: [], xRoleCompanyAvatars: [], xRoleEasterEggIdentity: [], xRoleCacheClearedAt: Date.now() }));
    if (!context.active) return;
    await cacheCount();
    status.textContent = 'Saved bios cleared';
  } catch (error) { status.textContent = (error as Error).message; }
  finally { if (context.active) button.disabled = false; }
});

context.run(() => { if (typeof chrome !== 'undefined') chrome.storage?.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (!pendingSaves && changes.xRoleSettings) {
    void refreshSettings().catch(reportReadError);
  }
  if (changes.xRoleCache || changes.xRoleCacheClearedAt) void cacheCount().catch(() => {});
}); });
matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);
applyTheme();

try {
  await refreshSettings();
  if (context.active && !context.run(getStorage)) status.textContent = 'Preview · settings save when opened as an extension';
} catch (error) {
  status.textContent = `Could not read local settings: ${(error as Error).message}`;
  document.querySelectorAll<HTMLInputElement>('input').forEach(control => { control.disabled = true; });
}
