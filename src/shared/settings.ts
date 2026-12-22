import type { ExtensionContext } from './context';

export interface Settings {
  enabled: boolean;
  showRole: boolean;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  enabled: true, showRole: true
});

export function normalizeSettings(input: unknown): Settings {
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  return {
    enabled: typeof value.enabled === 'boolean' ? value.enabled : true,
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
export async function saveSetting(key: keyof Settings, value: boolean, context?: ExtensionContext): Promise<void> {
  if (context && !context.active) return;
  if (!globalThis.navigator?.locks) throw new Error('Could not safely save settings. Reopen Role-X and try again.');
  await navigator.locks.request('role-x:settings', async () => {
    const latest = await readSettings(context);
    await saveSettings({ ...latest, [key]: value }, context);
  });
}
