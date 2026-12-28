import test from 'node:test';
import assert from 'node:assert/strict';
import { startContent } from '../src/content/index';
import { installPassive } from '../src/passive/relay';
import { BioCache, type BioObservation } from '../src/core/index';
import type { DatedEasterEggIdentity } from '../src/core/easter-egg';
import type { CompanyAvatarRecord } from '../src/core/company-avatars';
import { TECHNOKING_ACCOUNT } from '../src/shared/easter-egg';

// Small synthetic DOM keeps storage coordination isolated; optional native-like
// profile markup verifies rendering can start before cache hydration resolves.
class EmptyElement extends EventTarget {
  constructor(readonly tagName = 'DIV') { super(); }
  get nodeType() { return this.tagName === '#TEXT' ? 3 : 1; }
  nodes: EmptyElement[] = [];
  parentElement: EmptyElement | null = null;
  attributes = new Map<string, string>();
  className = '';
  complete = false; naturalWidth = 0; currentSrc = ''; src = ''; crossOrigin: string | null = null; referrerPolicy = '';
  private ownText = '';
  get textContent(): string { return this.ownText + this.nodes.map(node => node.textContent).join(''); }
  set textContent(value: string) {
    this.ownText = this.nodeType === 3 ? value : ''; this.nodes = [];
    if (value && this.nodeType === 1) {
      const text = new EmptyElement('#TEXT'); text.ownText = value; text.parentElement = this; this.nodes.push(text);
    }
  }
  get childNodes() { return this.nodes; }
  get children() { return this.nodes.filter(node => node.nodeType === 1); }
  get nextSibling() { const siblings = this.parentElement?.nodes || []; return siblings[siblings.indexOf(this) + 1] || null; }
  get ownerDocument() { return globalThis.document; }
  dataset: Record<string, string> = {};
  style = { removeProperty() {} };
  classList = {
    contains: (value: string) => this.className.split(/\s+/).includes(value),
    add: (value: string) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), value])].join(' '); },
    remove: (value: string) => { this.className = this.className.split(/\s+/).filter(token => token !== value).join(' '); },
  };
  hidden = false;
  isConnected = true;
  append(...nodes: (EmptyElement | string)[]) {
    for (const value of nodes) {
      const node = typeof value === 'string' ? Object.assign(new EmptyElement('#TEXT'), { textContent: value }) : value;
      node.remove(); node.parentElement = this; node.isConnected = true; this.nodes.push(node);
    }
  }
  insertBefore(node: EmptyElement, ref: EmptyElement | null) {
    if (!ref) { this.append(node); return; }
    node.remove(); node.parentElement = this; node.isConnected = true; this.nodes.splice(this.nodes.indexOf(ref), 0, node);
  }
  replaceChildren(...nodes: (EmptyElement | string)[]) { this.nodes = []; this.ownText = ''; this.append(...nodes); }
  remove() { if (this.parentElement) this.parentElement.nodes = this.parentElement.nodes.filter(node => node !== this); this.parentElement = null; this.isConnected = false; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  hasAttribute(name: string) { return this.attributes.has(name); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  getClientRects() { return this.isConnected && !this.hidden ? [{}] : []; }
  getBoundingClientRect() { return { left: 20, top: 20, width: 100, height: 25, right: 120, bottom: 45 }; }
  matches(selectors: string): boolean {
    return selectors.split(',').some(value => {
      const selector = value.trim();
      if (selector.startsWith('.')) return this.className.split(/\s+/).includes(selector.slice(1));
      const match = selector.match(/^(\w+)?(?:\[([\w-]+)(?:(\^?=)"?([^\]"]*)"?)?\])?$/);
      if (!match || (match[1] && this.tagName.toLowerCase() !== match[1].toLowerCase())) return false;
      if (!match[2]) return !!match[1];
      const actual = this.getAttribute(match[2]);
      return !match[3] ? actual !== null : actual !== null && (match[3] === '^=' ? actual.startsWith(match[4]) : actual === match[4]);
    });
  }
  closest(selector: string): EmptyElement | null { for (let node: EmptyElement | null = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  querySelectorAll(selector: string): EmptyElement[] {
    // Owner presentation is outside this storage/renderer harness's scope.
    if (selector.includes(':scope')) return [];
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] || null; }
  contains(node: unknown): boolean { return node === this || this.children.some(child => child.contains(node)); }
}
class BridgeEvent extends Event {
  detail: unknown;
  constructor(type: string, init: { detail?: unknown } = {}) { super(type); this.detail = init.detail; }
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const observation = (handle: string, now = Date.now()) => new BioCache().observe(handle, 'Engineer at @OpenAI', now);

type Change = { [key: string]: { oldValue?: unknown; newValue?: unknown } };
async function harness(initial: Record<string, unknown> = {}, delayFirstWrite = false,
  failures: { settingsRead?: boolean; cacheRead?: boolean; delayCacheRead?: boolean; delaySettingsRead?: boolean; deferDom?: boolean; visibleProfile?: boolean; profileHandle?: string; profileBio?: string | null; delayedAvatar?: boolean; startupInvalidation?: 'sync-get' | 'async-get' | 'sync-set' | 'async-set' } = {},
  duringStartup?: (controls: { nativePage: EventTarget; enabled: boolean[]; profile: (handle: string) => void; companies: (values: unknown[]) => void; identities: (values: unknown[]) => void; releaseCache: () => void; releaseSettings: () => void; external: (values: Record<string, unknown>) => void; readyDom: () => void }) => Promise<void>) {
  let state = structuredClone({ xRoleSettings: { consentGranted: true, enabled: true }, ...initial }) as Record<string, unknown>;
  const requestedKeys: string[] = [];
  const listeners = new Set<(changes: Change, area: string) => void>();
  const writes: Record<string, unknown>[] = [];
  const enabled: boolean[] = [];
  let release: (() => void) | undefined;
  let releaseCache: (() => void) | undefined;
  let releaseSettings: (() => void) | undefined;
  let contextFailure: 'sync-get' | 'async-get' | 'sync-set' | 'async-set' | undefined = failures.startupInvalidation;
  let reads = 0, disconnects = 0, observers = 0, queries = 0;
  let notifyMutation: ((records: unknown[]) => void) | undefined;
  const activeIntervals = new Set<ReturnType<typeof setInterval>>();
  const nativeSetInterval = globalThis.setInterval;
  const nativeClearInterval = globalThis.clearInterval;
  const runtime = { id: 'synthetic-extension-id' as string | undefined };
  const external = (values: Record<string, unknown>) => {
    const changes = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { oldValue: state[key], newValue: structuredClone(value) }]));
    state = { ...state, ...structuredClone(values) };
    listeners.forEach(listener => listener(changes, 'local'));
  };
  const root = new EmptyElement();
  let nativeAvatar: EmptyElement | undefined;
  let profileName: EmptyElement | undefined, profileLink: EmptyElement | undefined, profileHandleText: EmptyElement | undefined;
  const style = () => ({ backgroundColor: 'rgb(0, 0, 0)', display: 'block', visibility: 'visible' });
  const doc = Object.assign(new EventTarget(), {
    body: failures.deferDom ? null : new EmptyElement(), documentElement: root, hidden: false,
    createElement: (tag: string) => Object.assign(new EmptyElement(tag.toUpperCase()), { isConnected: false }), createElementNS: (_: string, tag: string) => Object.assign(new EmptyElement(tag.toUpperCase()), { isConnected: false }),
    querySelectorAll: (selector: string) => { queries++; return root.querySelectorAll(selector); },
    defaultView: { getComputedStyle: style },
  });
  if (doc.body) root.append(doc.body);
  if (failures.visibleProfile && doc.body) {
    const profileHandle = failures.profileHandle ?? 'fresh_owner';
    const section = new EmptyElement('SECTION');
    if (failures.delayedAvatar) {
      nativeAvatar = new EmptyElement('IMG'); nativeAvatar.currentSrc = nativeAvatar.src = 'https://pbs.twimg.com/profile_images/loaded-owner.jpg';
      nativeAvatar.crossOrigin = 'anonymous'; nativeAvatar.referrerPolicy = 'strict-origin';
      const photo = new EmptyElement('A'); photo.setAttribute('href', `/${profileHandle}/photo`); photo.setAttribute('aria-hidden', 'true');
      photo.append(nativeAvatar); section.append(photo);
    }
    const name = new EmptyElement(); name.setAttribute('data-testid', 'UserName');
    const link = new EmptyElement('A'); link.setAttribute('href', `/${profileHandle}`);
    const handle = new EmptyElement('SPAN'); handle.textContent = `@${profileHandle}`; link.append(handle); name.append(link);
    profileName = name; profileLink = link; profileHandleText = handle;
    section.append(name);
    if (failures.profileBio !== null) {
      const bio = new EmptyElement(); bio.setAttribute('data-testid', 'UserDescription'); bio.textContent = failures.profileBio || 'Engineer at @OpenAI';
      section.append(bio);
    }
    doc.body.append(section);
  }
  const windowTarget = new EventTarget();
  windowTarget.addEventListener('x-role:enabled', event => {
    enabled.push(JSON.parse((event as BridgeEvent).detail as string).enabled);
  });
  const mocks: Record<string, unknown> = {
    document: doc, window: windowTarget, CustomEvent: BridgeEvent, Element: EmptyElement, HTMLElement: EmptyElement, HTMLImageElement: EmptyElement,
    innerWidth: 1200, innerHeight: 900, requestAnimationFrame: () => 1,
    matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
    getComputedStyle: style,
    MutationObserver: class { constructor(callback: (records: unknown[]) => void) { notifyMutation = callback; } observe() { observers++; } disconnect() { disconnects++; notifyMutation = undefined; } },
    setInterval: (...args: Parameters<typeof setInterval>) => { const timer = nativeSetInterval(...args); activeIntervals.add(timer); return timer; },
    clearInterval: (timer: ReturnType<typeof setInterval>) => { activeIntervals.delete(timer); nativeClearInterval(timer); },
    cancelAnimationFrame() {},
    chrome: { runtime, storage: {
      local: {
        get: (keys: string | string[]) => {
          reads++;
          requestedKeys.push(...(Array.isArray(keys) ? keys : [keys]));
          if (contextFailure === 'sync-get') throw new Error('Extension context invalidated.');
          if (contextFailure === 'async-get') return Promise.reject(new Error('Extension context invalidated.'));
          return (async () => {
          const requested = Array.isArray(keys) ? keys : [keys];
          const snapshot = Object.fromEntries(requested.map(key => [key, structuredClone(state[key])]));
          if (failures.delaySettingsRead && requested.includes('xRoleSettings') && !releaseSettings)
            await new Promise<void>(resolve => { releaseSettings = resolve; });
          if ((failures.settingsRead && requested.includes('xRoleSettings')) || (failures.cacheRead && requested.includes('xRoleCache')))
            throw new Error('Synthetic storage read failure');
          if (failures.delayCacheRead && requested.includes('xRoleCache') && !releaseCache)
            await new Promise<void>(resolve => { releaseCache = resolve; });
          return snapshot;
          })();
        },
        set: (values: Record<string, unknown>) => {
          if (contextFailure === 'sync-set') throw new Error('Extension context invalidated.');
          if (contextFailure === 'async-set') return Promise.reject(new Error('Extension context invalidated.'));
          return (async () => {
          writes.push(structuredClone(values));
          if (delayFirstWrite && writes.length === 1) await new Promise<void>(resolve => { release = resolve; });
          external(values);
          })();
        },
      },
      onChanged: { addListener: (listener: (changes: Change, area: string) => void) => listeners.add(listener), removeListener: (listener: (changes: Change, area: string) => void) => { listeners.delete(listener); if (contextFailure) throw new Error('Extension context invalidated.'); } },
    } },
  };
  const previous = new Map(Object.keys(mocks).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(mocks)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const profile = (handle: string) => windowTarget.dispatchEvent(new BridgeEvent('x-role:profiles', { detail: JSON.stringify({ profiles: [{ handle, bio: 'Engineer at @OpenAI' }] }) }));
  const companies = (values: unknown[]) => windowTarget.dispatchEvent(new BridgeEvent('x-role:profiles', { detail: JSON.stringify({ profiles: [], companies: values }) }));
  const identities = (values: unknown[]) => windowTarget.dispatchEvent(new BridgeEvent('x-role:profiles', { detail: JSON.stringify({ identities: values }) }));
  const starting = startContent();
  if (duringStartup) await duringStartup({ nativePage: windowTarget, enabled, profile, companies, identities, external, releaseCache: () => releaseCache?.(), releaseSettings: () => releaseSettings?.(), readyDom: () => {
    doc.body = new EmptyElement(); root.append(doc.body); doc.dispatchEvent(new Event('DOMContentLoaded'));
  } });
  const stop = await starting;
  return {
    external, writes, enabled, requestedKeys, read: () => state, release: () => release?.(),
    silentStorageUpdate: (values: Record<string, unknown>) => { state = { ...state, ...structuredClone(values) }; },
    releaseCache: () => releaseCache?.(),
    stop,
    badges: () => root.querySelectorAll('.x-role-badge'),
    card: () => root.querySelector('.x-role-details'),
    openFirstBadge: () => { const event = new Event('click'); Object.defineProperty(event, 'detail', { value: 1 }); root.querySelector('.x-role-badge')?.dispatchEvent(event); },
    loadNativeAvatar: () => {
      if (!nativeAvatar) return;
      nativeAvatar.complete = true; nativeAvatar.naturalWidth = 80;
      const event = new Event('load'); Object.defineProperty(event, 'target', { value: nativeAvatar }); doc.dispatchEvent(event);
    },
    loadOwnedAvatar: () => { const image = root.querySelector('.x-role-details')?.querySelector('img'); if (image) { const event = new Event('load'); Object.defineProperty(event, 'target', { value: image }); doc.dispatchEvent(event); } },
    removeBadgeAsFramework: () => {
      const badge = root.querySelector('.x-role-badge');
      if (!badge) return;
      const parent = badge.parentElement; badge.remove();
      notifyMutation?.([{ type: 'childList', target: parent, addedNodes: [], removedNodes: [badge] }]);
    },
    reuseProfile: (handle: string) => {
      if (!profileName || !profileLink || !profileHandleText) throw new Error('Synthetic visible profile required');
      profileLink.setAttribute('href', `/${handle}`); profileHandleText.textContent = `@${handle}`;
      notifyMutation?.([{ type: 'attributes', target: profileLink, attributeName: 'href' }]);
    },
    diagnostics: () => root.dataset,
    invalidate: (mode: typeof contextFailure) => { contextFailure = mode; },
    expireRuntime: () => { runtime.id = undefined; },
    counts: () => ({ reads, queries, observers, disconnects, intervals: activeIntervals.size, listeners: listeners.size }),
    nativePage: windowTarget,
    profile, companies, identities,
    cleanup: () => { stop(); for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } },
  };
}

test('fresh and legacy installs neither hydrate caches nor observe X data before consent', async () => {
  const legacyCache = {
    xRoleCache: [observation('legacy_owner')],
    xRoleCompanyAvatars: [{ handle: 'OpenAI', avatarUrl: 'https://pbs.twimg.com/profile_images/123/openai.png', observedAt: Date.now() }],
    xRoleEasterEggIdentity: [{ ...TECHNOKING_ACCOUNT, observedAt: Date.now() }],
  };
  for (const initial of [{ xRoleSettings: undefined }, { xRoleSettings: { enabled: true, showRole: false }, ...legacyCache }]) {
    const fixture = await harness(initial, false, { visibleProfile: true });
    try {
      fixture.profile('pre_opt_in');
      fixture.companies(legacyCache.xRoleCompanyAvatars);
      fixture.identities([TECHNOKING_ACCOUNT]);
      await wait(500);
      assert.deepEqual(fixture.enabled, [false]);
      assert.deepEqual(fixture.requestedKeys, ['xRoleSettings']);
      assert.deepEqual(fixture.writes, []);
      assert.equal(fixture.badges().length, 0);
      assert.deepEqual(fixture.read(), initial);

      fixture.external({ xRoleSettings: { consentGranted: true, enabled: true, showRole: false } });
      fixture.profile('post_opt_in');
      await wait(650);
      assert.equal(fixture.enabled.at(-1), true);
      assert.equal(fixture.badges().length, 1);
      assert.ok(fixture.requestedKeys.includes('xRoleCache'));
      const handles = (fixture.read().xRoleCache as Pick<BioObservation, 'handle'>[]).map(item => item.handle);
      assert.ok(handles.includes('post_opt_in'));
      assert.ok(!handles.includes('pre_opt_in'));
      if ('xRoleCache' in initial) assert.ok(handles.includes('legacy_owner'));
    } finally { fixture.cleanup(); }
  }
});

test('malformed mixed relay events cannot partially mutate or persist any cache', async () => {
  const fixture = await harness({ xRoleSettings: { consentGranted: true, enabled: true, showRole: true } });
  try {
    const emit = (payload: unknown) => fixture.nativePage.dispatchEvent(new BridgeEvent('x-role:profiles', { detail: JSON.stringify(payload) }));
    emit({ profiles: [{ handle: 'poisoned', bio: 'Engineer at @OpenAI' }], identities: [{ handle: 'elonmusk', accountId: 44196397 }] });
    emit({ profiles: [{ handle: 'poisoned', bio: 'Engineer at @OpenAI', observedAt: Date.now() }] });
    emit({ profiles: Array.from({ length: 33 }, (_, i) => ({ handle: `poison${i}`, bio: 'Engineer at @OpenAI' })) });
    emit({ profiles: [{ handle: 'poisoned', bio: 'Engineer at @OpenAI' }], companies: [{ handle: 'openai', avatarUrl: 'https://evil.invalid/image.png' }] });
    await wait(450);
    assert.deepEqual(fixture.writes, []);
    assert.equal(fixture.read().xRoleCache, undefined);
    assert.equal(fixture.read().xRoleCompanyAvatars, undefined);
    assert.equal(fixture.read().xRoleEasterEggIdentity, undefined);
    fixture.profile('legitimate'); await wait(450);
    assert.deepEqual((fixture.read().xRoleCache as Pick<BioObservation, 'handle'>[]).map(item => item.handle), ['legitimate']);
  } finally { fixture.cleanup(); }
});

test('validated preferences enable cold-feed capture before optional cache and DOM readiness', async () => {
  const fixture = await harness({ xRoleCache: [] }, false, { delayCacheRead: true, deferDom: true }, async controls => {
    await wait(0);
    assert.deepEqual(controls.enabled, [true]);
    controls.profile('cold_feed');
    controls.releaseCache();
    await wait(0);
    controls.readyDom();
  });
  try {
    await wait(450);
    assert.deepEqual((fixture.read().xRoleCache as Pick<BioObservation, 'handle'>[]).map(item => item.handle), ['cold_feed']);
  } finally { fixture.cleanup(); }
});

test('a newer pause event wins over a stale or failed initial settings read', async () => {
  for (const settingsRead of [false, true]) {
    const fixture = await harness({ xRoleSettings: { consentGranted: true, enabled: true }, xRoleCache: [] }, false,
      { delaySettingsRead: true, settingsRead }, async controls => {
        controls.external({ xRoleSettings: { consentGranted: true, enabled: false } });
        controls.releaseSettings();
      });
    try {
      assert.deepEqual(fixture.enabled, [false]);
      fixture.profile('paused_feed');
      await wait(450);
      assert.deepEqual(fixture.writes, []);
    } finally { fixture.cleanup(); }
  }
});

test('an external partial cache snapshot preserves and saves this tab’s pending observations', async () => {
  const fixture = await harness({ xRoleCache: [] });
  try {
    fixture.profile('bob');
    await wait(150);
    fixture.external({ xRoleCache: [observation('alice')] });
    await wait(650);
    assert.ok(fixture.writes.length > 0);
    assert.deepEqual((fixture.read().xRoleCache as Pick<BioObservation, 'handle'>[]).map(item => item.handle).sort(), ['alice', 'bob']);
  } finally { fixture.cleanup(); }
});

test('a write already in flight when cache is cleared cannot resurrect old observations', async () => {
  const fixture = await harness({ xRoleCache: [] }, true);
  try {
    fixture.profile('bob');
    await wait(450);
    assert.equal(fixture.writes.length, 1);
    fixture.external({ xRoleCache: [], xRoleCacheClearedAt: Date.now() });
    fixture.release();
    await wait(700);
    assert.deepEqual(fixture.read().xRoleCache, []);
  } finally { fixture.release(); fixture.cleanup(); }
});

test('a new tab rejects a stale snapshot written after a persisted clear marker', async () => {
  const stale = observation('bob', Date.now() - 100);
  const fixture = await harness({ xRoleCache: [stale], xRoleCacheClearedAt: Date.now() - 50 });
  try { await wait(600); assert.deepEqual(fixture.read().xRoleCache, []); }
  finally { fixture.cleanup(); }
});

test('a cache read failure preserves the saved pause preference in the passive handshake', async () => {
  const fixture = await harness({ xRoleSettings: { consentGranted: true, enabled: false } }, false, { cacheRead: true });
  try {
    assert.deepEqual(fixture.enabled, [false]);
    fixture.profile('bob');
    await wait(450);
    assert.deepEqual(fixture.writes, []);
    assert.ok(fixture.enabled.every(value => value === false));
  } finally { fixture.cleanup(); }
});

test('unreadable settings keep collection disabled even when the optional cache is readable', async () => {
  const fixture = await harness({ xRoleCache: [observation('alice')] }, false, { settingsRead: true });
  try {
    assert.deepEqual(fixture.enabled, [false]);
    fixture.profile('bob');
    await wait(450);
    assert.ok(fixture.enabled.every(value => value === false));
    assert.deepEqual((fixture.read().xRoleCache as Pick<BioObservation, 'handle'>[]).map(item => item.handle), ['alice']);
  } finally { fixture.cleanup(); }
});

test('invalidated storage reads and writes stop collection and dispose only extension work', async () => {
  for (const mode of ['sync-get', 'async-get', 'sync-set', 'async-set'] as const) {
    const saved = { xRoleSettings: { consentGranted: true, enabled: true }, xRoleCache: [observation('alice')] };
    const fixture = await harness(saved);
    let nativeCalls = 0;
    fixture.nativePage.addEventListener('native-check', () => nativeCalls++);
    try {
      assert.equal(fixture.diagnostics().xRoleState, 'active');
      assert.ok(fixture.diagnostics().xRoleVersion);
      fixture.profile('bob');
      fixture.invalidate(mode);
      await wait(450);
      assert.equal(fixture.enabled.at(-1), false, mode);
      assert.equal(fixture.diagnostics().xRoleState, 'invalidated', mode);
      const stopped = fixture.counts();
      assert.equal(stopped.listeners, 0, mode);
      assert.equal(stopped.intervals, 0, mode);
      assert.equal(stopped.disconnects, 1, mode);
      fixture.profile('after_reload');
      fixture.nativePage.dispatchEvent(new Event('native-check'));
      await wait(450);
      assert.deepEqual(fixture.counts(), stopped, 'no later save/collection work may run');
      assert.equal(nativeCalls, 1, 'native page listeners remain operational');
      assert.deepEqual(fixture.read().xRoleSettings, saved.xRoleSettings);
      assert.deepEqual(fixture.read().xRoleCache, saved.xRoleCache);
      assert.deepEqual(fixture.writes, [], 'shutdown must not clear saved cache or preferences');
    } finally { fixture.cleanup(); }
  }
});

test('a vanished established runtime ID shuts down before accepting another profile', async () => {
  const fixture = await harness({ xRoleCache: [] });
  try {
    fixture.expireRuntime(); fixture.profile('after_reload');
    assert.equal(fixture.diagnostics().xRoleState, 'invalidated');
    assert.equal(fixture.enabled.at(-1), false);
    assert.equal(fixture.counts().listeners, 0); assert.equal(fixture.counts().intervals, 0);
    await wait(450); assert.deepEqual(fixture.writes, []);
  } finally { fixture.cleanup(); }
});

test('startup invalidation resolves into cleanup without enabling collection or leaving timers', async () => {
  for (const startupInvalidation of ['sync-get', 'async-get'] as const) {
    const fixture = await harness({ xRoleCache: [] }, false, { startupInvalidation });
    try {
      assert.equal(fixture.diagnostics().xRoleState, 'invalidated');
      assert.ok(fixture.enabled.every(enabled => enabled === false));
      assert.equal(fixture.counts().listeners, 0); assert.equal(fixture.counts().intervals, 0);
      fixture.profile('after_reload'); await wait(0); assert.deepEqual(fixture.writes, []);
    } finally { fixture.cleanup(); }
  }
});

test('startup does not attempt settings writes when storage writes are unavailable', async () => {
  for (const startupInvalidation of ['sync-set', 'async-set'] as const) {
    const saved = { xRoleSettings: { consentGranted: true, enabled: true, showRole: false }, xRoleCache: [observation('alice')] };
    const fixture = await harness(saved, false, { startupInvalidation });
    try {
      assert.equal(fixture.diagnostics().xRoleState, 'active');
      assert.equal(fixture.enabled.at(-1), true);
      assert.deepEqual(fixture.writes, []);
      assert.deepEqual(fixture.read(), saved);
    } finally { fixture.cleanup(); }
  }
});

test('a pending optional cache never delays DOM observer startup or a visible bio badge', async () => {
  const fixture = await harness({ xRoleCache: [] }, false, { delayCacheRead: true, visibleProfile: true });
  try {
    assert.equal(fixture.diagnostics().xRoleState, 'active');
    assert.equal(fixture.counts().observers, 1);
    assert.equal(fixture.counts().intervals, 1);
    assert.equal(fixture.badges().length, 1, 'the first scan must render visible evidence before releasing cache I/O');
    assert.equal(fixture.badges()[0].dataset.handle, 'fresh_owner');
    assert.equal(fixture.badges()[0].className, 'x-role-badge', 'preserve independent badge ownership');
    fixture.releaseCache(); await wait(450);
    assert.deepEqual((fixture.read().xRoleCache as Pick<BioObservation, 'handle'>[]).map(item => item.handle), ['fresh_owner']);
  } finally { fixture.releaseCache(); fixture.cleanup(); }
});

test('late optional hydration preserves fresher visible observations over older stored claims', async () => {
  const older = new BioCache().observe('fresh_owner', 'Designer at @Figma', Date.now() - 1000);
  const fixture = await harness({ xRoleCache: [older] }, false, { delayCacheRead: true, visibleProfile: true });
  try {
    assert.equal(fixture.badges().length, 1);
    fixture.releaseCache(); await wait(450);
    const saved = fixture.read().xRoleCache as Pick<BioObservation, 'handle' | 'bio'>[];
    assert.equal(saved.length, 1); assert.equal(saved[0].bio, 'Engineer at @OpenAI');
    assert.equal(fixture.badges()[0].querySelector('.x-role-role')?.textContent, 'Engineer');
  } finally { fixture.releaseCache(); fixture.cleanup(); }
});

test('an explicit cache clear fences the still-pending initial hydration', async () => {
  const old = observation('stale_owner', Date.now() - 1000);
  const fixture = await harness({ xRoleCache: [old] }, false, { delayCacheRead: true });
  try {
    fixture.external({ xRoleCache: [], xRoleCacheClearedAt: Date.now() });
    fixture.releaseCache(); await wait(500);
    assert.deepEqual(fixture.read().xRoleCache, []);
    assert.deepEqual(fixture.writes, [], 'late startup cache data must not be persisted after clear');
    assert.equal(fixture.badges().length, 0);
  } finally { fixture.releaseCache(); fixture.cleanup(); }
});

test('late hydration after invalidation cannot restart observers, timers, writes, or badges', async () => {
  const fixture = await harness({ xRoleCache: [observation('stale_owner')] }, false, { delayCacheRead: true });
  try {
    fixture.expireRuntime(); fixture.profile('trigger_shutdown');
    assert.equal(fixture.diagnostics().xRoleState, 'invalidated');
    const stopped = fixture.counts();
    fixture.releaseCache(); await wait(500);
    assert.deepEqual(fixture.counts(), stopped);
    assert.equal(fixture.counts().intervals, 0);
    assert.equal(fixture.counts().listeners, 0);
    assert.deepEqual(fixture.writes, []); assert.equal(fixture.badges().length, 0);
    assert.equal(fixture.enabled.at(-1), false);
  } finally { fixture.releaseCache(); fixture.cleanup(); }
});

test('a newly enabled installation renders an explicit unknown employer through the full visible-bio pipeline', async () => {
  const fixture = await harness({ xRoleCache: [] }, false,
    { visibleProfile: true, profileBio: 'Engineer at @NorthstarDev' });
  try {
    assert.equal(fixture.diagnostics().xRoleState, 'active');
    assert.deepEqual(fixture.writes, [], 'startup must not persist settings or appearance defaults');
    assert.equal(fixture.badges().length, 1);
    assert.equal(fixture.badges()[0].querySelector('.x-role-company-text')!.textContent, 'NorthstarDev');
    assert.match(fixture.badges()[0].querySelector('button')!.getAttribute('aria-label')!, /Engineer at NorthstarDev/);
    assert.equal(fixture.badges()[0].querySelector('img'), null);
  } finally { fixture.cleanup(); }
});

test('an unavailable optional cache still renders a current unknown organization from a visible bio', async () => {
  const fixture = await harness({ xRoleCache: [] }, false,
    { cacheRead: true, visibleProfile: true, profileBio: 'Engineer at @NorthstarDev' });
  try {
    assert.equal(fixture.diagnostics().xRoleState, 'active');
    assert.equal(fixture.badges().length, 1);
    assert.equal(fixture.badges()[0].querySelector('.x-role-company-text')!.textContent, 'NorthstarDev');
  } finally { fixture.cleanup(); }
});

test('populated cache reparsing reaches the unknown-company renderer without trusting stored company metadata', async () => {
  const saved = { ...observation('fresh_owner'), bio: 'Engineer at @NorthstarDev',
    affiliations: [{ companyId: 'openai', role: 'CEO', evidence: 'forged', company: { name: 'Injected Company', logo: 'https://invalid.example/image' } }] };
  const fixture = await harness({ xRoleCache: [saved] }, false, { visibleProfile: true, profileBio: null });
  try {
    await wait(150);
    assert.equal(fixture.badges().length, 1);
    assert.equal(fixture.badges()[0].querySelector('.x-role-company-text')!.textContent, 'NorthstarDev');
    assert.equal(fixture.badges()[0].querySelector('.x-role-role')!.textContent, 'Engineer');
    assert.equal(fixture.badges()[0].querySelector('img'), null);
    assert.ok(!fixture.badges()[0].querySelector('button')!.getAttribute('aria-label')!.includes('Injected Company'));
  } finally { fixture.cleanup(); }
});

test('obsolete appearance marker events cannot reread settings or undo a newer Pause', async () => {
  const fixture = await harness({ xRoleSettings: { consentGranted: true, enabled: true } });
  try {
    fixture.external({ xRoleSettings: { consentGranted: true, enabled: false, showRole: false } });
    const reads = fixture.counts().reads;
    fixture.silentStorageUpdate({ xRoleSettings: { consentGranted: true, enabled: true } });
    fixture.external({ xRoleAppearanceDefaultsVersion: 1, xRoleAppearancePresetVersion: 1 });
    await wait(150);
    assert.equal(fixture.counts().reads, reads);
    assert.equal(fixture.diagnostics().xRoleState, 'paused');
    assert.equal(fixture.enabled.at(-1), false);
    assert.equal(fixture.badges().length, 0);
    assert.deepEqual(fixture.writes, []);
  } finally { fixture.cleanup(); }
});

test('legacy appearance fields cannot override the current role visibility preference', async () => {
  const fixture = await harness({ xRoleSettings: { consentGranted: true, enabled: true, showRole: false, size: 'large', background: false,
    showInfoIcon: true, hovercardTrigger: 'click', theme: 'light' } }, false, { visibleProfile: true });
  try {
    assert.equal(fixture.badges().length, 1);
    assert.equal(fixture.badges()[0].querySelector('.x-role-role'), null);
    fixture.external({ xRoleSettings: { consentGranted: true, enabled: true, showRole: true } });
    await wait(150);
    assert.equal(fixture.badges()[0].querySelector('.x-role-role')?.textContent, 'Engineer');
    assert.equal(fixture.enabled.at(-1), true);
  } finally { fixture.cleanup(); }
});

test('obsolete preference events after explicit cleanup cannot restart Chrome calls or collection', async () => {
  const fixture = await harness({ xRoleSettings: { consentGranted: true, enabled: true } });
  try {
    fixture.stop();
    const stopped = fixture.counts();
    fixture.external({ xRoleAppearancePresetVersion: 1, xRoleAppearanceDefaultsVersion: 1, xRoleSettings: { consentGranted: true, enabled: true } });
    await wait(150);
    assert.deepEqual(fixture.counts(), stopped);
    assert.deepEqual(fixture.writes, []);
    assert.equal(fixture.enabled.at(-1), false);
  } finally { fixture.cleanup(); }
});

test('an in-flight bio cache write cannot overwrite a later Pause', async () => {
  const fixture = await harness({ xRoleSettings: { consentGranted: true, enabled: true }, xRoleCache: [] }, true,
    { visibleProfile: true, profileBio: 'Engineer at @NorthstarDev' });
  try {
    assert.equal(fixture.diagnostics().xRoleState, 'active');
    assert.equal(fixture.badges().length, 1);
    await wait(400);
    assert.ok(fixture.writes.length > 0, 'the bio snapshot has entered the delayed write');
    fixture.external({ xRoleSettings: { consentGranted: true, enabled: false, showRole: false } });
    fixture.release(); await wait(150);
    assert.equal(fixture.enabled.at(-1), false);
    assert.equal(fixture.diagnostics().xRoleState, 'paused');
    assert.equal(fixture.badges().length, 0);
    assert.deepEqual(fixture.read().xRoleSettings, { consentGranted: true, enabled: false, showRole: false });
    for (const update of fixture.writes) assert.equal('xRoleSettings' in update, false);
  } finally { fixture.release(); fixture.cleanup(); }
});

test('native reconciliation removing only the inserted badge recovers without waiting for another page mutation', async () => {
  const fixture = await harness({ xRoleCache: [] }, false, { visibleProfile: true, profileBio: 'Engineer at @NorthstarDev' });
  try {
    assert.equal(fixture.badges().length, 1);
    fixture.removeBadgeAsFramework();
    assert.equal(fixture.badges().length, 0);
    await wait(150);
    assert.equal(fixture.badges().length, 1);
    assert.equal(fixture.badges()[0].querySelector('.x-role-company-text')!.textContent, 'NorthstarDev');
    fixture.external({ xRoleSettings: { consentGranted: true, enabled: false } });
    await wait(150);
    assert.equal(fixture.badges().length, 0, 'intentional removal while paused must remain removed');
  } finally { fixture.cleanup(); }
});

test('delayed native profile-avatar load refreshes an already-open hover card without reacting to its own image load', async () => {
  const fixture = await harness({ xRoleCache: [] }, false, { visibleProfile: true, delayedAvatar: true });
  try {
    fixture.openFirstBadge();
    assert.equal(fixture.card()!.querySelector('.x-posed-card-avatar'), null);
    fixture.loadNativeAvatar(); await wait(150);
    const image = fixture.card()!.querySelector('.x-posed-card-avatar')!;
    assert.equal(image.src, 'https://pbs.twimg.com/profile_images/loaded-owner.jpg');
    assert.equal(image.crossOrigin, 'anonymous'); assert.equal(image.referrerPolicy, 'strict-origin');
    const queries = fixture.counts().queries;
    fixture.loadOwnedAvatar(); await wait(150);
    assert.equal(fixture.counts().queries, queries, 'owned card assets must not schedule another scan');
  } finally { fixture.cleanup(); }
});

test('clearing independently old classification preserves a newer bio while fresh Business classification still suppresses', async () => {
  const now = Date.now(), clearedAt = now - 1000, bioAt = now - 100;
  const record = { ...observation('fresh_owner', bioAt), verification: { type: 'business', observedAt: now - 2000 } };
  for (const initiallyPresent of [true, false]) {
    const fixture = await harness({ xRoleCache: initiallyPresent ? [record] : [] }, false, { visibleProfile: true, profileBio: null });
    try {
      assert.equal(fixture.badges().length, 0);
      fixture.external({ xRoleCacheClearedAt: clearedAt });
      if (!initiallyPresent) fixture.external({ xRoleCache: [record] });
      await wait(450);
      assert.equal(fixture.badges().length, 1);
      const saved = (fixture.read().xRoleCache as Pick<BioObservation, 'observedAt' | 'verification'>[])[0];
      assert.equal(saved.observedAt, bioAt, 'cleanup must not refresh the bio timestamp');
      assert.equal(saved.verification, undefined, 'pre-clear metadata must not survive through persistence');
      fixture.external({ xRoleCache: [{ ...record, verification: { type: 'business', observedAt: now - 200 } }] });
      await wait(150);
      assert.equal(fixture.badges().length, 0, 'post-clear independently fresh Business metadata remains effective');
    } finally { fixture.cleanup(); }
  }
});

const companyImageA='https://pbs.twimg.com/profile_images/123/openai.png';
const companyImageB='https://pbs.twimg.com/profile_images/456/openai_new.png';
test('exact company metadata updates a cold visible badge and open card without borrowing a person avatar', async () => {
  const f=await harness({},false,{visibleProfile:true});
  try{
    assert.equal(f.badges()[0].querySelector('img'),null);
    f.companies([{handle:'fresh_owner',avatarUrl:companyImageA,verifiedType:'blue'},{handle:'OpenAICommunity',avatarUrl:companyImageA,verifiedType:'blue'}]);await wait(150);assert.equal(f.badges()[0].querySelector('img'),null);
    f.companies([{handle:'OpenAI',avatarUrl:companyImageA,accountId:'1'}]);await wait(150);assert.equal(f.badges()[0].querySelector('img')?.src,companyImageA);
    f.openFirstBadge();assert.equal(f.card()?.querySelector('.x-role-company-avatar')?.src,companyImageA);
    f.companies([{handle:'OpenAI',avatarUrl:companyImageB,accountId:'1'}]);await wait(150);assert.equal(f.card()?.querySelector('.x-role-company-avatar')?.src,companyImageB);
    f.companies([{handle:'OpenAI',avatarUrl:null,accountId:'1'}]);await wait(150);assert.equal(f.badges()[0].querySelector('img'),null);assert.match(f.badges()[0].textContent,/OpenAI/);
  }finally{f.cleanup();}
});
test('a newer observed company reclassification fences a delayed old image hydration', async () => {
  const now=Date.now();
  const f=await harness({xRoleCompanyAvatars:[{handle:'helio',avatarUrl:companyImageA,accountId:'1',verifiedType:'business',observedAt:now-1000}]},false,{visibleProfile:true,profileBio:'Engineer at @helio',delayCacheRead:true},async c=>{
    await wait(0); c.companies([{handle:'helio',accountId:'1',verifiedType:'blue'}]);
  });
  try{f.releaseCache();await wait(200);assert.equal(f.badges()[0].querySelector('img'),null);assert.match(f.badges()[0].textContent,/helio/);}finally{f.cleanup();}
});
test('Clear fences delayed avatar hydration and Pause prevents new company observations', async () => {
  const now=Date.now();const f=await harness({xRoleCompanyAvatars:[{handle:'openai',avatarUrl:companyImageA,observedAt:now-1000}]},false,{visibleProfile:true,delayCacheRead:true});
  try{
    f.external({xRoleCache:[],xRoleCompanyAvatars:[],xRoleCacheClearedAt:Date.now()});f.releaseCache();await wait(200);assert.equal(f.badges().length,0);
    f.external({xRoleSettings:{consentGranted:true,enabled:false}});f.companies([{handle:'OpenAI',avatarUrl:companyImageB}]);await wait(400);assert.deepEqual(f.read().xRoleCompanyAvatars,[]);
  }finally{f.cleanup();}
});

const targetIdentity = { ...TECHNOKING_ACCOUNT };
const mismatchedIdentity = { ...targetIdentity, accountId: `${targetIdentity.accountId}0` };
const targetProfile = { visibleProfile: true, profileHandle: targetIdentity.handle, profileBio: null };

test('a newer mismatched identity fences delayed exact-pair cache hydration', async () => {
  const older = { ...targetIdentity, observedAt: Date.now() - 1000 };
  const fixture = await harness({ xRoleCache: [], xRoleEasterEggIdentity: [older] }, false,
    { ...targetProfile, delayCacheRead: true }, async controls => {
      await wait(0);
      controls.identities([mismatchedIdentity]);
    });
  try {
    assert.equal(fixture.badges().length, 0);
    fixture.releaseCache(); await wait(450);
    assert.equal(fixture.badges().length, 0, 'late exact identity must not replace the newer mismatch');
    const saved = fixture.read().xRoleEasterEggIdentity as Pick<DatedEasterEggIdentity, 'accountId' | 'observedAt'>[];
    assert.equal(saved.length, 1);
    assert.equal(saved[0].accountId, mismatchedIdentity.accountId);
    assert.ok(saved[0].observedAt > older.observedAt);
    assert.deepEqual(fixture.read().xRoleCache, [], 'identity-only evidence must not fabricate a biography');
  } finally { fixture.releaseCache(); fixture.cleanup(); }
});

test('the clear marker fences delayed and subsequently replayed exact identity snapshots', async () => {
  const older = { ...targetIdentity, observedAt: Date.now() - 1000 };
  const fixture = await harness({ xRoleCache: [], xRoleEasterEggIdentity: [older] }, false,
    { ...targetProfile, delayCacheRead: true });
  try {
    const clearedAt = Date.now();
    fixture.external({ xRoleCache: [], xRoleCompanyAvatars: [], xRoleEasterEggIdentity: [], xRoleCacheClearedAt: clearedAt });
    fixture.releaseCache(); await wait(450);
    assert.deepEqual(fixture.read().xRoleEasterEggIdentity, []);
    assert.equal(fixture.badges().length, 0);
    assert.deepEqual(fixture.writes, [], 'the fenced hydration must not schedule a stale identity write');
    fixture.external({ xRoleEasterEggIdentity: [older] }); await wait(450);
    assert.deepEqual(fixture.read().xRoleEasterEggIdentity, [], 'a stale replay must be repaired against the persisted clear marker');
    assert.equal(fixture.read().xRoleCacheClearedAt, clearedAt);
    assert.equal(fixture.badges().length, 0);
  } finally { fixture.releaseCache(); fixture.cleanup(); }
});

test('an identity write already in flight cannot resurrect a cleared badge or identity cache', async () => {
  const fixture = await harness({ xRoleCache: [], xRoleEasterEggIdentity: [] }, true, targetProfile);
  try {
    fixture.identities([targetIdentity]); await wait(450);
    assert.equal(fixture.writes.length, 1);
    assert.equal((fixture.writes[0].xRoleEasterEggIdentity as unknown[]).length, 1);
    assert.match(fixture.badges()[0]?.textContent ?? '', /Technoking/);
    fixture.openFirstBadge();
    assert.equal(fixture.card()?.hidden, false);
    fixture.external({ xRoleCache: [], xRoleCompanyAvatars: [], xRoleEasterEggIdentity: [], xRoleCacheClearedAt: Date.now() });
    await wait(150);
    assert.equal(fixture.badges().length, 0);
    assert.equal(fixture.card()?.hidden, true);
    fixture.release(); await wait(700);
    assert.deepEqual(fixture.read().xRoleEasterEggIdentity, []);
    assert.deepEqual(fixture.read().xRoleCache, []);
    assert.equal(fixture.badges().length, 0, 'late storage completion must not revive the cleared presentation');
    assert.equal(fixture.card()?.hidden, true);
  } finally { fixture.release(); fixture.cleanup(); }
});

test('Pause ignores identity-only bridge updates instead of queueing them for Resume', async () => {
  const fixture = await harness({ xRoleCache: [], xRoleEasterEggIdentity: [] }, false, targetProfile);
  try {
    fixture.external({ xRoleSettings: { consentGranted: true, enabled: false } });
    fixture.identities([targetIdentity]); await wait(450);
    assert.deepEqual(fixture.writes, []);
    assert.deepEqual(fixture.read().xRoleEasterEggIdentity, []);
    assert.equal(fixture.badges().length, 0);
    fixture.external({ xRoleSettings: { consentGranted: true, enabled: true } }); await wait(150);
    assert.equal(fixture.badges().length, 0, 'Resume must not replay the ignored exact identity');
    fixture.identities([targetIdentity]); await wait(450);
    assert.match(fixture.badges()[0]?.textContent ?? '', /Technoking/);
    assert.equal((fixture.read().xRoleEasterEggIdentity as unknown[]).length, 1);
    assert.deepEqual(fixture.read().xRoleCache, []);
  } finally { fixture.cleanup(); }
});

test('a newer exact pair updates a visible profile without a bio and cannot lend its role to reused DOM', async () => {
  const now = Date.now();
  const bio = observation(targetIdentity.handle, now - 1000);
  const fixture = await harness({ xRoleCache: [bio], xRoleEasterEggIdentity: [{ ...mismatchedIdentity, observedAt: now - 500 }] }, false, targetProfile);
  try {
    // Cache hydration now waits for the consent snapshot; initial render is asynchronous.
    await wait(150);
    assert.match(fixture.badges()[0]?.textContent ?? '', /Engineer/);
    fixture.openFirstBadge();
    fixture.identities([targetIdentity]); await wait(450);
    const badge = fixture.badges()[0];
    assert.match(badge?.textContent ?? '', /Technoking/);
    assert.doesNotMatch(badge?.textContent ?? '', /Engineer/);
    assert.match(fixture.card()?.textContent ?? '', /Technoking/);
    assert.doesNotMatch(fixture.card()?.textContent ?? '', /Engineer/);
    assert.deepEqual(fixture.read().xRoleCache, [bio], 'identity updates must not alter cached biography evidence or time');
    fixture.reuseProfile('other_owner'); await wait(150);
    assert.equal(fixture.badges().length, 0, 'the recycled name row must shed the previous account badge');
    assert.equal(fixture.card()?.hidden, true);
    fixture.profile('other_owner'); await wait(150);
    assert.equal(fixture.badges()[0]?.dataset.handle, 'other_owner');
    assert.match(fixture.badges()[0]?.textContent ?? '', /Engineer/);
    assert.doesNotMatch(fixture.badges()[0]?.textContent ?? '', /Technoking/);
    fixture.reuseProfile(targetIdentity.handle); await wait(150);
    assert.equal(fixture.badges()[0]?.dataset.handle, targetIdentity.handle);
    assert.match(fixture.badges()[0]?.textContent ?? '', /Technoking/);
    assert.doesNotMatch(fixture.badges()[0]?.textContent ?? '', /Engineer/);
  } finally { fixture.cleanup(); }
});

test('a newer stored identity mismatch discovered during unrelated persistence removes the visible exact-pair presentation', async () => {
  const older = { ...targetIdentity, observedAt: Date.now() - 1000 };
  const fixture = await harness({ xRoleCache: [], xRoleEasterEggIdentity: [older] }, false, targetProfile);
  try {
    // Cache hydration now waits for the consent snapshot; initial render is asynchronous.
    await wait(150);
    assert.match(fixture.badges()[0]?.textContent ?? '', /Technoking/);
    fixture.openFirstBadge();
    assert.equal(fixture.card()?.hidden, false);
    const newer = { ...mismatchedIdentity, observedAt: Date.now() };
    // Emulate another tab's newer stored tombstone whose onChanged event has
    // not arrived. Only read-before-write coordination can discover it here.
    fixture.silentStorageUpdate({ xRoleEasterEggIdentity: [newer] });
    fixture.profile('unrelated_owner'); await wait(550);
    assert.deepEqual(fixture.read().xRoleEasterEggIdentity, [newer]);
    assert.equal(fixture.badges().length, 0, 'the storage merge must schedule a visible rescan even if its own write event is deduplicated');
    assert.equal(fixture.card()?.hidden, true);
    assert.ok((fixture.read().xRoleCache as Pick<BioObservation, 'handle'>[]).some(item => item.handle === 'unrelated_owner'));
  } finally { fixture.cleanup(); }
});

test('classification-only data received before hydration suppresses an older stored human badge', async () => {
  const prior = observation('fresh_owner', Date.now() - 1_000);
  const fixture = await harness({ xRoleCache: [prior] }, false,
    { delayCacheRead: true, visibleProfile: true, profileBio: null }, async controls => {
      await wait(0);
      controls.companies([
        { handle: 'fresh_owner', verifiedType: 'business' },
        { handle: 'no_stored_bio', verifiedType: 'business' },
      ]);
      controls.releaseCache();
    });
  try {
    await wait(500);
    assert.equal(fixture.badges().length, 0);
    const saved = fixture.read().xRoleCache as typeof prior[];
    assert.deepEqual(saved.map(entry => entry.handle), [prior.handle], 'classification must never seed a bio');
    assert.equal(saved[0].observedAt, prior.observedAt, 'classification must not renew a saved bio');
    assert.equal(saved[0].verification?.type, 'business');
  } finally { fixture.cleanup(); }
});

test('an empty lane in another tab’s first save preserves local pending observations', async () => {
  const fixture = await harness();
  try {
    fixture.profile('fresh_owner');
    fixture.companies([{ handle: 'OpenAI', avatarUrl: companyImageA }]);
    fixture.identities([TECHNOKING_ACCOUNT]);
    fixture.external({ xRoleCache: [], xRoleCompanyAvatars: [], xRoleEasterEggIdentity: [] });
    await wait(500);
    const saved = fixture.read();
    assert.deepEqual((saved.xRoleCache as Pick<BioObservation, 'handle'>[]).map(entry => entry.handle), ['fresh_owner']);
    assert.deepEqual((saved.xRoleCompanyAvatars as Pick<CompanyAvatarRecord, 'avatarUrl'>[]).map(entry => entry.avatarUrl), [companyImageA]);
    assert.deepEqual((saved.xRoleEasterEggIdentity as Pick<DatedEasterEggIdentity, 'handle'>[]).map(entry => entry.handle), [TECHNOKING_ACCOUNT.handle]);
    fixture.external({ xRoleCache: [], xRoleCompanyAvatars: [], xRoleEasterEggIdentity: [], xRoleCacheClearedAt: Date.now() });
    await wait(450);
    for (const key of ['xRoleCache', 'xRoleCompanyAvatars', 'xRoleEasterEggIdentity']) assert.deepEqual(fixture.read()[key], []);
  } finally { fixture.cleanup(); }
});

class PendingResponse {
  status = 200;
  url = 'https://x.com/i/api/graphql/fixture/HomeTimeline';
  finish!: (value: unknown) => void;
  result = new Promise(resolve => { this.finish = resolve; });
  json() { return this.result; }
}
const clearTimingBody = { data: { user: { __typename: 'User', core: { screen_name: 'fresh_owner' }, profile_bio: { description: 'Engineer at @OpenAI' } } } };

for (const live of [false, true]) test(live
  ? 'a live clear before preferences fences old pending transport without losing newer pending reads'
  : 'a historical clear marker does not drop a fresh tab’s pending native response', async () => {
  class SyntheticResponse extends PendingResponse { override json() { return super.json(); } }
  let endRelay: (() => void) | undefined;
  let pendingAfterClear: SyntheticResponse | undefined;
  const fixture = await harness({ xRoleSettings: { consentGranted: true, enabled: true }, xRoleCache: [],
    ...(!live ? { xRoleCacheClearedAt: Date.now() - 1000 } : {}) }, false,
    { visibleProfile: true, profileBio: null, delayCacheRead: true, delaySettingsRead: live }, async controls => {
      const scope = Object.assign(controls.nativePage, { Response: SyntheticResponse, CustomEvent: BridgeEvent });
      endRelay = installPassive(scope as unknown as Window);
      const pending = new SyntheticResponse();
      void pending.json();
      if (live) {
        controls.external({ xRoleCache: [], xRoleCacheClearedAt: Date.now() });
        pendingAfterClear = new SyntheticResponse();
        void pendingAfterClear.json();
        controls.releaseSettings();
      }
      await wait(0);
      controls.releaseCache();
      await wait(0);
      pending.finish(clearTimingBody);
    });
  try {
    await wait(160);
    assert.equal(fixture.badges().length, live ? 0 : 1, `enable handshake ${JSON.stringify(fixture.enabled)}`);
    if (pendingAfterClear) {
      pendingAfterClear.finish(clearTimingBody);
      await wait(160);
      assert.equal(fixture.badges().length, 1, 'the same bio arriving from a post-clear read is fresh evidence');
    }
  } finally { endRelay?.(); fixture.cleanup(); }
});
