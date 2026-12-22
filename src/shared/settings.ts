import type { ExtensionContext } from './context';

export interface Settings {
  consentGranted: boolean;
  enabled: boolean;
  showRole: boolean;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  consentGranted: false, enabled: false, showRole: true
});

export function normalizeSettings(input: unknown): Settings {
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const consentGranted = value.consentGranted === true;
  return {
    consentGranted,
    enabled: consentGranted && value.enabled === true,
    showRole: typeof value.showRole === 'boolean' ? value.showRole : true
  };
}

export function getStorage(): chrome.storage.StorageArea | undefined {
  return typeof chrome !== 'undefined' ? chrome.storage?.local : undefined;
}

export async function readSettings(context?: ExtensionContext): Promise<Settings> {
  const storage = context ? context.run(getStorage) : getStorage();
  if (context && !context.active) return { ...DEFAULT_SETTINGS, enabled: false };
  if (!storage) return { ...DEFAULT_SETTINGS, enabled: context ? false : DEFAULT_SETTINGS.enabled };
  const read = () => storage.get('xRoleSettings');
  const result = context ? await context.runAsync(read) : await read();
  // A different API may have invalidated the session while this read waited.
  if (context && !context.active) return { ...DEFAULT_SETTINGS, enabled: false };
  if (!result) return { ...DEFAULT_SETTINGS, enabled: false };
  return normalizeSettings(result.xRoleSettings);
}

export async function saveSettings(settings: Settings, context?: ExtensionContext): Promise<void> {
  const storage = context ? context.run(getStorage) : getStorage();
  if (context && !context.active) return;
  if (!storage) throw new Error('Extension storage is unavailable. Open this screen from Role-X.');
  const write = () => storage.set({ xRoleSettings: normalizeSettings(settings) });
  if (context) await context.runAsync(write);
  else await write();
}

// Options and popup share the extension origin, but not a JavaScript queue.
// Merge only the edited preference while holding the same cross-page lock.
async function updateSettings(edit: (latest: Settings) => Settings, context?: ExtensionContext): Promise<void> {
  if (context && !context.active) return;
  if (!globalThis.navigator?.locks) throw new Error('Could not safely save settings. Reopen Role-X and try again.');
  await navigator.locks.request('role-x:settings', async () => {
    const latest = await readSettings(context);
    await saveSettings(edit(latest), context);
  });
}

export function saveSetting(key: 'enabled' | 'showRole', value: boolean, context?: ExtensionContext): Promise<void> {
  return updateSettings(latest => ({ ...latest, [key]: value }), context);
}

export function grantConsent(context?: ExtensionContext): Promise<void> {
  // A second popup with stale onboarding must not undo a newer Pause.
  return updateSettings(latest => latest.consentGranted ? latest : {
    ...latest, consentGranted: true, enabled: true
  }, context);
}
