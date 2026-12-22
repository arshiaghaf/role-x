import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_SETTINGS, normalizeSettings, getStorage, readSettings, saveSettings, saveSetting, grantConsent } from '../src/shared/settings';
import { ExtensionContext } from '../src/shared/context';

const requestedDefaults = { consentGranted: false, enabled: false, showRole: true };
const active = { consentGranted: true, enabled: true, showRole: true };
const oldAppearance = { size: 'large', background: false, showInfoIcon: true, hovercardTrigger: 'click', theme: 'light' };

test('settings require explicit consent and retain only valid preferences', () => {
  assert.deepEqual(DEFAULT_SETTINGS, requestedDefaults);
  for (const input of [undefined, null, false, 'invalid', { enabled: 'false', showRole: 0 }, { enabled: true }, { consentGranted: 'true', enabled: true }]) {
    assert.deepEqual(normalizeSettings(input), requestedDefaults);
  }
  assert.deepEqual(normalizeSettings({ ...oldAppearance, enabled: false, showRole: false, cloud: true }),
    { consentGranted: false, enabled: false, showRole: false });
  assert.deepEqual(normalizeSettings({ ...oldAppearance, showRole: false }), { consentGranted: false, enabled: false, showRole: false });
  assert.deepEqual(normalizeSettings(active), active);
  assert.equal(getStorage(), undefined);
});

function fakeStorage(initial: Record<string, unknown> = {}) {
  const values = structuredClone(initial);
  const writes: Record<string, unknown>[] = [];
  const requests: (string | string[])[] = [];
  let writeError: Error | undefined, readError: Error | undefined;
  let pendingRead: Promise<void> | undefined;
  const originalChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { storage: { local: {
      async get(keys: string | string[]) {
        requests.push(keys);
        if (readError) throw readError;
        const snapshot = Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, structuredClone(values[key])]));
        await pendingRead;
        return snapshot;
      },
      async set(update: Record<string, unknown>) {
        writes.push(structuredClone(update));
        if (writeError) throw writeError;
        Object.assign(values, structuredClone(update));
      }
    } } }
  });
  return { values, writes, requests,
    failWrites(error?: Error) { writeError = error; },
    failReads(error?: Error) { readError = error; },
    deferRead() {
      let release!: () => void;
      pendingRead = new Promise<void>(resolve => { release = resolve; });
      return release;
    },
    restore() {
      if (originalChrome) Object.defineProperty(globalThis, 'chrome', originalChrome);
      else Reflect.deleteProperty(globalThis, 'chrome');
    }
  };
}

test('an unset installation reads defaults without persisting anything', async () => {
  const storage = fakeStorage();
  try {
    assert.deepEqual(await readSettings(), requestedDefaults);
    assert.deepEqual(storage.values, {});
    assert.deepEqual(storage.writes, []);
    assert.deepEqual(storage.requests, ['xRoleSettings']);
  } finally { storage.restore(); }
});

test('old appearance choices and markers are ignored while pause, role visibility, and cache stay intact', async () => {
  for (const marker of [undefined, 1, 99]) {
    const initial = {
      xRoleSettings: { ...oldAppearance, enabled: false, showRole: false },
      xRoleAppearancePresetVersion: marker, xRoleAppearanceDefaultsVersion: marker,
      xRoleCache: [{ handle: 'example', bio: 'Engineer at OpenAI', observedAt: 123 }],
      unrelatedPreference: 'preserved'
    };
    const storage = fakeStorage(initial);
    try {
      assert.deepEqual(await readSettings(), { consentGranted: false, enabled: false, showRole: false });
      assert.deepEqual(await readSettings(), { consentGranted: false, enabled: false, showRole: false });
      assert.deepEqual(storage.requests, ['xRoleSettings', 'xRoleSettings']);
      assert.deepEqual(storage.writes, []);
      assert.deepEqual(storage.values, initial);
      await saveSettings({ ...oldAppearance, ...requestedDefaults });
      assert.deepEqual(storage.writes, [{ xRoleSettings: requestedDefaults }]);
      assert.deepEqual(storage.values, { ...initial, xRoleSettings: requestedDefaults });
    } finally { storage.restore(); }
  }
});

test('a delayed read cannot overwrite a newer saved Pause', async () => {
  const storage = fakeStorage({ xRoleSettings: active });
  try {
    const release = storage.deferRead();
    const reading = readSettings();
    const paused = { consentGranted: true, enabled: false, showRole: false };
    await saveSettings(paused);
    release();
    await reading; // A snapshot may be old; content rejects it using its settings revision.
    assert.deepEqual(await readSettings(), paused);
    assert.deepEqual(storage.values.xRoleSettings, paused);
    assert.deepEqual(storage.writes, [{ xRoleSettings: paused }]);
  } finally { storage.restore(); }
});

test('ordinary settings read and save failures propagate without invalidating the context', async () => {
  const initial = { xRoleSettings: { consentGranted: false, enabled: false, showRole: false }, xRoleCache: [] };
  const storage = fakeStorage(initial);
  const context = new ExtensionContext(() => assert.fail('ordinary failure must not invalidate'));
  try {
    storage.failReads(new Error('Storage is unavailable'));
    await assert.rejects(readSettings(context), /Storage is unavailable/);
    assert.equal(context.active, true);
    assert.deepEqual(storage.writes, []);
    storage.failReads();
    storage.failWrites(new Error('QUOTA_BYTES quota exceeded'));
    assert.deepEqual(await readSettings(context), initial.xRoleSettings, 'reading never waits for a write');
    await assert.rejects(saveSettings(requestedDefaults, context), /quota exceeded/);
    assert.equal(context.active, true);
    assert.deepEqual(storage.values, initial);
  } finally { storage.restore(); }
});

test('invalidated settings reads and saves shut down once without changing saved data', async () => {
  for (const operation of ['read', 'save'] as const) {
    const initial = { xRoleSettings: { consentGranted: false, enabled: false, showRole: false }, xRoleCache: [] };
    const storage = fakeStorage(initial);
    let shutdowns = 0;
    const context = new ExtensionContext(() => shutdowns++);
    try {
      if (operation === 'read') {
        storage.failReads(new Error('Extension context invalidated.'));
        assert.equal((await readSettings(context)).enabled, false);
      } else {
        storage.failWrites(new Error('Extension context invalidated.'));
        await saveSettings(requestedDefaults, context);
      }
      assert.equal(context.active, false);
      assert.equal(shutdowns, 1);
      const calls = storage.requests.length + storage.writes.length;
      assert.equal((await readSettings(context)).enabled, false);
      await saveSettings(requestedDefaults, context);
      assert.equal(storage.requests.length + storage.writes.length, calls, 'a dead session cannot call Chrome again');
      assert.deepEqual(storage.values, initial);
    } finally { storage.restore(); }
  }
});

test('a pending settings snapshot cannot re-enable an invalidated or explicitly stopped session', async () => {
  for (const invalidated of [false, true]) {
    const storage = fakeStorage({ xRoleSettings: active });
    let shutdowns = 0;
    const context = new ExtensionContext(() => shutdowns++);
    try {
      const release = storage.deferRead();
      const pending = readSettings(context);
      if (invalidated) context.run(() => { throw new Error('Extension context invalidated.'); });
      else context.deactivate();
      release();
      assert.equal((await pending).enabled, false);
      assert.equal(shutdowns, invalidated ? 1 : 0);
      assert.deepEqual(storage.requests, ['xRoleSettings']);
      assert.deepEqual(storage.writes, []);
    } finally { storage.restore(); }
  }
});

test('MV3 distribution grants only local storage and the two intended X surfaces', () => {
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'Role-X');
  assert.deepEqual(manifest.permissions, ['storage']);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.optional_permissions, undefined);
  assert.equal(manifest.background, undefined);
  assert.equal(manifest.web_accessible_resources, undefined);
  assert.equal(manifest.externally_connectable, undefined);
  for (const script of manifest.content_scripts) {
    assert.deepEqual(script.matches, ['https://x.com/*', 'https://twitter.com/*']);
    assert.equal(script.all_frames, undefined);
  }
  assert.equal(manifest.content_scripts.filter((item: {world?:string}) => item.world === 'MAIN').length, 1);
  assert.match(manifest.content_security_policy.extension_pages, /connect-src 'none'/);
});

test('settings controls wait for the initial snapshot before accepting and saving an edit', async () => {
  const saved = { consentGranted: true, enabled: false, showRole: false };
  const storage = fakeStorage({ xRoleSettings: saved });
  const originals = new Map(['document', 'matchMedia'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const element = () => ({ dataset: {} as Record<string, string>, disabled: false, checked: false, value: '', hidden: false, textContent: '', replaceChildren() {}, addEventListener() {} });
  const named = Object.fromEntries(['enabled', 'showRole'].map(key => [key, { ...element(), name: key }]));
  const nodes = new Map<string, ReturnType<typeof element>>();
  let change!: (event: { target: typeof named[string] }) => void;
  const form = { elements: { namedItem(name: string) { return named[name]; } }, addEventListener(event: string, callback: typeof change) { if (event === 'change') change = callback; } };
  try {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: {
      documentElement: element(),
      querySelector(selector: string) {
        if (selector === '#settings-form') return form;
        const name = selector.match(/^\[name="(\w+)"\]$/)?.[1];
        if (name) return named[name];
        if (!nodes.has(selector)) nodes.set(selector, element());
        return nodes.get(selector);
      },
      querySelectorAll() { return Object.values(named); }, createElement: element
    } });
    Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {} }) });
    (globalThis as unknown as {chrome: {storage: {onChanged: unknown}}}).chrome.storage.onChanged = { addListener() {} };
    const release = storage.deferRead();
    const loaded = import('../src/settings');
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(Object.values(named).every(control => control.disabled));
    named.enabled.checked = true;
    change({ target: named.enabled });
    assert.deepEqual(storage.writes, [], 'an early interaction must not save defaults over unread preferences');
    release();
    await loaded;
    assert.ok(Object.values(named).every(control => !control.disabled));
    assert.equal(named.enabled.checked, false);
    assert.equal(named.showRole.checked, false);
    named.showRole.checked = true;
    change({ target: named.showRole });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(storage.values.xRoleSettings, { ...saved, showRole: true });
    assert.equal(named.enabled.checked, false, 'editing role visibility preserves the loaded Pause');
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    storage.restore();
  }
});


test('single-field saves preserve default, legacy and concurrently edited preferences', async () => {
  for (const initial of [{}, {xRoleSettings: {enabled: false, ...oldAppearance}}]) {
    const storage = fakeStorage(initial);
    try {
      await saveSetting('showRole', false);
      assert.deepEqual(storage.values.xRoleSettings, {...requestedDefaults, showRole: false});
      await Promise.all([saveSetting('enabled', false), saveSetting('showRole', true)]);
      assert.deepEqual(storage.values.xRoleSettings, requestedDefaults);
      storage.failReads(new Error('Failed to read preferences'));
      const writes = storage.writes.length;
      await assert.rejects(saveSetting('enabled', true), /Failed to read/);
      assert.equal(storage.writes.length, writes);
    } finally { storage.restore(); }
  }
});


test('granting consent is explicit and a stale popup cannot undo a newer pause', async () => {
  const cache = [{ handle: 'example', bio: 'Engineer at OpenAI', observedAt: 123 }];
  const storage = fakeStorage({ xRoleSettings: { enabled: true, showRole: false }, xRoleCache: cache });
  try {
    await saveSetting('enabled', true);
    assert.deepEqual(storage.values.xRoleSettings, { ...requestedDefaults, showRole: false });
    await grantConsent();
    assert.deepEqual(storage.values.xRoleSettings, { ...active, showRole: false });
    await Promise.all([saveSetting('enabled', false), grantConsent()]);
    assert.deepEqual(storage.values.xRoleSettings, { ...active, enabled: false, showRole: false });
    assert.deepEqual(storage.values.xRoleCache, cache);
  } finally { storage.restore(); }
});
