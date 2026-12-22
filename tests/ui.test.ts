import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { RoleDetails, updateBadge, type BadgeData } from '../src/content/ui';
import { BioCache } from '../src/core/index';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import { ownerPresentation } from '../src/content/dom';
import { ExtensionContext } from '../src/shared/context';
import { TECHNOKING_PRESENTATION } from '../src/shared/easter-egg';

// A small tree/event harness exercises controller state without timing sleeps or
// relying on CSS text. The browser fixture separately verifies native rendering.
class ElementStub extends EventTarget {
  readonly nodeType = 1;
  readonly namespaceURI = 'http://www.w3.org/2000/svg';
  className = ''; id = ''; hidden = false; hovered = false; detached = false; root = false;
  parentElement: ElementStub | null = null;
  children: ElementStub[] = [];
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  rect = { left: 200, top: 200, width: 80, height: 23, right: 280, bottom: 223 };
  style = { left: '', top: '', removeProperty() {} };
  textContent: string | null = '';
  crossOrigin: string | null = null;
  referrerPolicy = '';
  sourceAtAssignment: { url: string; crossOrigin: string | null; referrerPolicy: string } | undefined;
  set src(url: string) { this.sourceAtAssignment = { url, crossOrigin: this.crossOrigin, referrerPolicy: this.referrerPolicy }; }
  constructor(readonly tagName = 'DIV') { super(); }
  get isConnected(): boolean { return !this.detached && (this.parentElement ? this.parentElement.isConnected : this.root); }
  classList = {
    add: (...names: string[]) => { this.className = [...new Set([...this.className.split(' '), ...names])].join(' '); },
    remove: (...names: string[]) => { this.className = this.className.split(' ').filter(name => !names.includes(name)).join(' '); },
  };
  append(...nodes: (ElementStub | string)[]) {
    for (const node of nodes) {
      if (typeof node === 'string') { const text = new ElementStub('#TEXT'); text.textContent = node; this.append(text); continue; }
      node.remove(); node.parentElement = this; node.detached = false; this.children.push(node);
    }
  }
  replaceChildren(...nodes: (ElementStub | string)[]) { for (const child of [...this.children]) child.remove(); this.append(...nodes); }
  remove() {
    // Native DOM movement drops focus to body and emits bubbling focusout,
    // including when an existing focused control is moved to a fresh wrapper.
    if (this.isConnected && currentDocument?.activeElement && this.contains(currentDocument.activeElement)) {
      currentDocument.activeElement = currentDocument.body;
      let node: ElementStub | null = this;
      while (node) { node.dispatchEvent(event('focusout')); node = node.parentElement; }
    }
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this);
    this.parentElement = null; this.detached = true;
  }
  contains(node: unknown): boolean { return node === this || this.children.some(child => child.contains(node)); }
  matches(selector: string): boolean {
    if (selector === ':hover') return this.hovered;
    if (selector.startsWith('.')) return this.className.split(' ').includes(selector.slice(1));
    return this.tagName.toLowerCase() === selector;
  }
  closest() { return null; }
  querySelector(selector: string): ElementStub | null { for (const child of this.children) { if (child.matches(selector)) return child; const match = child.querySelector(selector); if (match) return match; } return null; }
  querySelectorAll(selector: string): ElementStub[] { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  private dataKey(key: string) { return key.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()); }
  setAttribute(key: string, value: string) { if (key.startsWith('data-')) this.dataset[this.dataKey(key)] = value; else this.attributes.set(key, value); }
  getAttribute(key: string) { return key.startsWith('data-') ? this.dataset[this.dataKey(key)] ?? null : this.attributes.get(key) ?? null; }
  removeAttribute(key: string) { if (key.startsWith('data-')) delete this.dataset[this.dataKey(key)]; else this.attributes.delete(key); }
  getClientRects() { return this.hidden ? [] : [this.rect]; }
  getBoundingClientRect() { return { ...this.rect }; }
  focus() { currentDocument.activeElement = this; }
}
const COMPANY_AVATARS = Object.freeze({
  openai: 'https://pbs.twimg.com/profile_images/100/openai_color.png',
  figma: 'https://pbs.twimg.com/profile_images/200/figma_color.jpg',
  apple: 'https://pbs.twimg.com/profile_images/300/apple_color.png',
  x: 'https://pbs.twimg.com/profile_images/400/x_color.png',
  spacex: 'https://pbs.twimg.com/profile_images/500/spacex_color.webp',
  stripe: 'https://pbs.twimg.com/profile_images/600/stripe_color.jpg',
});
let currentDocument: EventTarget & { body: ElementStub; activeElement: ElementStub | null; hidden: boolean };
function event(type: string, props: Record<string, unknown> = {}) {
  const value = new Event(type, { cancelable: true });
  for (const [key, prop] of Object.entries(props)) Object.defineProperty(value, key, { value: prop });
  return value;
}
function fixture(t: TestContext, context?: ExtensionContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let touch = false;
  let assetError: Error | undefined;
  let assetCalls = 0;
  const body = new ElementStub(); body.root = true;
  currentDocument = Object.assign(new EventTarget(), { body, activeElement: null, hidden: false,
    createElement: (tag: string) => new ElementStub(tag.toUpperCase()), createElementNS: (_: string, tag: string) => new ElementStub(tag.toUpperCase()) });
  const win = new EventTarget();
  const globals: Record<string, unknown> = { document: currentDocument, window: win,
    matchMedia: () => ({ matches: touch }), innerWidth: 1200, innerHeight: 900,
    getComputedStyle: () => ({ display: 'inline-flex', visibility: 'visible' }),
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    chrome: { runtime: { getURL: (path: string) => { assetCalls++; if (assetError) throw assetError; return `chrome-extension://synthetic/${path}`; } } },
  };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const details = new RoleDetails(context);
  const badge = new ElementStub('SPAN'); body.append(badge);
  const data: BadgeData = { observation: new BioCache().observe('reader', 'Engineer at @OpenAI\nPublic bio, exactly.'), settings: { ...DEFAULT_SETTINGS }, companyAvatars: COMPANY_AVATARS };
  const attach = () => { updateBadge(badge as unknown as HTMLElement, data, context); details.attach(badge as unknown as HTMLElement, data); };
  attach();
  const enter = () => { badge.hovered = true; badge.dispatchEvent(event('mouseenter')); };
  const leave = () => { badge.hovered = false; badge.dispatchEvent(event('mouseleave')); };
  const card = () => body.querySelector('.x-role-details');
  const open = () => !!card() && !card()!.hidden;
  t.after(() => {
    details.destroy();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  });
  return { badge, data, details, enter, leave, attach, card, open, doc: currentDocument, win, touch: () => { touch = true; }, tick: (ms: number) => t.mock.timers.tick(ms),
    failAssets: (error: Error) => { assetError = error; }, assetCalls: () => assetCalls };
}

test('hover waits 300 ms, retains the card when entering it, and closes after the leave grace', t => {
  const f = fixture(t);
  f.enter(); f.tick(299); assert.equal(f.open(), false);
  f.tick(1); assert.equal(f.open(), true);
  f.leave(); f.tick(100); f.card()!.dispatchEvent(event('mouseenter'));
  f.tick(500); assert.equal(f.open(), true);
  f.card()!.dispatchEvent(event('mouseleave')); f.tick(119); assert.equal(f.open(), true);
  f.tick(1); assert.equal(f.open(), false);
});

test('hover intent rejects a departed pointer, hidden/detached badge, layout shift, scroll and blur', t => {
  const f = fixture(t);
  for (const change of [
    () => { f.badge.hovered = false; },
    () => { f.badge.hidden = true; },
    () => { f.badge.detached = true; },
    () => { f.badge.rect.left += 20; },
    () => f.win.dispatchEvent(event('scroll')),
    () => f.win.dispatchEvent(event('blur')),
    () => { f.doc.hidden = true; },
  ]) {
    f.badge.detached = false; f.badge.hidden = false; f.doc.hidden = false;
    f.enter(); change(); f.tick(400); assert.equal(f.open(), false);
  }
});

test('hover is always available; repeated attach retains one click toggle and touch still uses click', t => {
  const f = fixture(t);
  f.attach(); f.attach();
  f.enter(); f.tick(400); assert.equal(f.open(), true);
  f.badge.dispatchEvent(event('click', { detail: 1 })); assert.equal(f.open(), true);
  f.leave(); f.tick(400); assert.equal(f.open(), true);
  f.badge.dispatchEvent(event('click', { detail: 1 })); assert.equal(f.open(), false);
  f.attach(); f.touch();
  f.enter(); f.tick(400); assert.equal(f.open(), false);
  f.badge.dispatchEvent(event('click', { detail: 1 })); assert.equal(f.open(), true);
  f.badge.dispatchEvent(event('click', { detail: 1 })); assert.equal(f.open(), false);
});

test('keyboard activation focuses close, Escape restores focus, and outside press dismisses', t => {
  const f = fixture(t);
  f.badge.dispatchEvent(event('click', { detail: 0 }));
  assert.equal(f.doc.activeElement, f.card()!.querySelector('.x-posed-card-close'));
  f.doc.dispatchEvent(event('keydown', { key: 'Escape' }));
  assert.equal(f.open(), false); assert.equal(f.doc.activeElement, f.badge.querySelector('button'));
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  f.doc.dispatchEvent(event('pointerdown', { target: f.doc.body })); assert.equal(f.open(), false);
});

test('Enter and Space stay inside badges while native clicks and navigation keys keep working', t => {
  const f = fixture(t);
  for (const type of ['keydown', 'keyup']) {
    for (const key of ['Enter', ' ', 'Tab', 'ArrowDown']) {
      let stopped = false;
      const activation = event(type, { key, stopPropagation: () => { stopped = true; } });
      f.badge.dispatchEvent(activation);
      assert.equal(stopped, key === 'Enter' || key === ' ', `${type} ${key}`);
      assert.equal(activation.defaultPrevented, false, 'preserve native button activation');
    }
  }
  f.badge.dispatchEvent(event('click', { detail: 0 }));
  assert.equal(f.open(), true);
  assert.equal(f.doc.activeElement, f.card()!.querySelector('.x-posed-card-close'));
  f.doc.dispatchEvent(event('keydown', { key: 'Escape' }));
  assert.equal(f.open(), false);
  assert.equal(f.doc.activeElement, f.badge.querySelector('button'));
});

test('refreshing observed bio preserves close-button focus and keeps the keyboard-opened card visible', async t => {
  const f = fixture(t);
  f.badge.dispatchEvent(event('click', { detail: 0 }));
  const close = f.card()!.querySelector('.x-posed-card-close');
  assert.equal(f.doc.activeElement, close);
  f.data.observation = new BioCache().observe('reader', 'Designer at @Figma\nUpdated public bio.', f.data.observation.observedAt + 1);
  f.attach();
  await Promise.resolve(); // Let native-style focusout's dismissal microtask run.
  assert.equal(f.open(), true);
  assert.equal(f.doc.activeElement, close);
  assert.equal(f.card()!.querySelector('.x-role-company-name')!.textContent, 'Figma');
  assert.equal((f.card()!.querySelector('time') as unknown as HTMLTimeElement).dateTime, new Date(f.data.observation.observedAt).toISOString());

  f.details.hide();
  f.doc.activeElement = f.doc.body;
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  f.data.observation = new BioCache().observe('reader', 'Engineer at @OpenAI', f.data.observation.observedAt + 1);
  f.attach();
  await Promise.resolve();
  assert.equal(f.open(), true);
  assert.equal(f.doc.activeElement, f.doc.body, 'a refresh must not take focus from outside the card');
});

test('compact details retain affiliation and observed time without exposing the bio or disclaimer', t => {
  const f = fixture(t);
  assert.equal(f.badge.querySelector('.x-hover-hint'), null);
  assert.equal(f.badge.querySelector('.x-sep'), null);
  f.attach();
  assert.equal(f.badge.querySelector('.x-hover-hint'), null); assert.equal(f.badge.querySelector('.x-sep'), null);
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.equal(f.card()!.querySelector('.x-role-company-name')!.textContent, 'OpenAI');
  assert.equal(f.card()!.querySelector('.x-role-company-role')!.textContent, 'Engineer');
  assert.ok(f.card()!.querySelector('.x-role-observed'));
  assert.equal((f.card()!.querySelector('time') as unknown as HTMLTimeElement).dateTime, new Date(f.data.observation.observedAt).toISOString());
  assert.equal(f.card()!.querySelector('.x-role-bio-label'), null);
  assert.equal(f.card()!.querySelector('.x-role-bio'), null);
  assert.equal(f.card()!.querySelector('.x-role-footnote'), null);
  assert.equal(f.card()!.querySelector('.x-posed-row')!.getAttribute('title'), null);
  assert.equal(f.data.observation.bio, 'Engineer at @OpenAI\nPublic bio, exactly.');
  assert.equal(f.card()!.querySelector('.x-posed-card-avatar'), null);
  assert.equal(f.card()!.querySelector('.x-posed-tags'), null);
  assert.equal(f.card()!.querySelector('.x-role-status')!.textContent, 'Self-described · Unverified');
  assert.equal(f.card()!.querySelector('.x-role-status')!.parentElement, f.card()!.querySelector('.x-role-observed')!.parentElement);
});

test('an observed avatar retains its original CORS and referrer policy before assigning its source', t => {
  const f = fixture(t);
  const link = { getAttribute: () => '/reader/photo' };
  const image = {
    isConnected: true, complete: true, naturalWidth: 48,
    currentSrc: 'https://pbs.twimg.com/profile_images/observed-avatar.jpg',
    src: 'https://pbs.twimg.com/profile_images/fallback.jpg',
    crossOrigin: 'anonymous' as string | null, referrerPolicy: 'strict-origin',
    closest: (selector: string) => selector === 'a[href]' ? link : null,
    getClientRects: () => [{}],
  };
  const scope = { querySelectorAll: () => [image] };
  const owner = { querySelectorAll: () => [], closest: () => scope, contains: () => false };
  for (const mode of ['anonymous', 'use-credentials', '', null]) {
    image.crossOrigin = mode;
    f.data.presentation = ownerPresentation({ element: owner as unknown as HTMLElement, handle: 'reader', userCell: false });
    assert.equal(f.data.presentation.avatarUrl, image.currentSrc);
    assert.equal(f.data.presentation.avatarCrossOrigin, mode);
    assert.equal(f.data.presentation.avatarReferrerPolicy, image.referrerPolicy);
    f.attach();
    if (!f.open()) f.badge.dispatchEvent(event('click', { detail: 1 }));
    const avatar = f.card()!.querySelector('.x-posed-card-avatar');
    assert.deepEqual(avatar!.sourceAtAssignment, {
      url: image.currentSrc, crossOrigin: mode, referrerPolicy: image.referrerPolicy,
    });
  }
});

test('invalidated context cancels delayed hover and subsequent updates without reviving the UI', t => {
  let f!: ReturnType<typeof fixture>;
  let shutdowns = 0;
  const context = new ExtensionContext(() => { shutdowns++; f.details.destroy(); f.badge.remove(); });
  f = fixture(t, context);
  f.enter();
  context.run(() => { throw new Error('Extension context invalidated.'); });
  assert.equal(context.active, false); assert.equal(shutdowns, 1);
  assert.doesNotThrow(() => { f.attach(); f.tick(1000); });
  assert.equal(f.open(), false); assert.equal(f.badge.isConnected, false);
  assert.equal(f.assetCalls(), 0);
});

test('company rendering never calls bundled-asset APIs, including when those APIs would fail', t => {
  const f = fixture(t);
  f.failAssets(new Error('Extension context invalidated.'));
  assert.doesNotThrow(() => { f.attach(); f.enter(); f.tick(300); });
  assert.equal(f.open(), true);
  assert.equal(f.assetCalls(), 0);
  assert.equal(f.badge.querySelector('img')!.sourceAtAssignment!.url, COMPANY_AVATARS.openai);
});

test('unrelated native rendering errors remain visible', t => {
  const context = new ExtensionContext(() => assert.fail('unrelated errors must remain visible'));
  const f = fixture(t, context);
  const failure = new TypeError('Synthetic unrelated native DOM failure');
  f.badge.dataset = new Proxy({}, { set() { throw failure; } });
  assert.throws(() => f.attach(), error => error === failure);
  assert.equal(context.active, true);
  assert.equal(f.badge.isConnected, true);
});

function unknownCompany(name: string, role = 'Engineer') {
  return { companyId: `name:${encodeURIComponent(name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase())}`,
    role, evidence: `${role} at ${name}`, company: { name } };
}

test('unknown explicit organizations render meaningful local text, full details, role and observed time without asset calls', t => {
  const f = fixture(t);
  const calls = f.assetCalls();
  const affiliation = { companyId: 'handle:northstardev', role: 'Engineer', evidence: 'Engineer at @NorthstarDev', company: { name: 'NorthstarDev', handle: 'NorthstarDev' } };
  f.data.observation = { ...f.data.observation, bio: affiliation.evidence, affiliations: [affiliation] };
  f.attach();
  assert.equal(f.badge.querySelector('.x-role-company-text')!.textContent, 'NorthstarDev');
  assert.equal(f.badge.querySelector('.x-role-role')!.textContent, 'Engineer');
  assert.match(f.badge.querySelector('button')!.getAttribute('aria-label')!, /Engineer at NorthstarDev \(@NorthstarDev\)/);
  assert.equal(f.badge.querySelector('img'), null);
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.equal(f.card()!.querySelector('.x-role-company-name')!.textContent, 'NorthstarDev');
  assert.equal(f.card()!.querySelector('.x-role-company-handle')!.textContent, '@NorthstarDev');
  assert.equal(f.card()!.querySelector('.x-role-company-role')!.textContent, 'Engineer');
  assert.equal((f.card()!.querySelector('time') as unknown as HTMLTimeElement).dateTime, new Date(f.data.observation.observedAt).toISOString());
  assert.equal(f.assetCalls(), calls, 'unknown organizations must not trigger any runtime asset lookup');
  assert.equal(f.card()!.querySelector('img'), null);
});

test('long organization names remain complete in text and accessible labels when role text is hidden', t => {
  const f = fixture(t);
  const name = 'Northstar International Research Infrastructure Collective';
  const affiliation = unknownCompany(name, 'Product Designer');
  f.data.settings.showRole = false;
  f.data.observation = { ...f.data.observation, bio: affiliation.evidence, affiliations: [affiliation] };
  f.attach();
  assert.equal(f.badge.querySelector('.x-role-company-text')!.textContent, name);
  assert.equal(f.badge.querySelector('.x-role-role'), null);
  assert.ok(f.badge.querySelector('button')!.getAttribute('aria-label')!.includes(`Product Designer at ${name}`));
  f.badge.dispatchEvent(event('click', { detail: 0 }));
  assert.equal(f.card()!.querySelector('.x-role-company-name')!.textContent, name);
  assert.equal(f.card()!.querySelector('.x-role-company-role')!.textContent, 'Product Designer');
  assert.equal(f.doc.activeElement, f.card()!.querySelector('.x-posed-card-close'));
});

test('known and unknown affiliations stay grouped and malformed metadata cannot inject assets or markup', t => {
  const f = fixture(t);
  const affiliation = { ...unknownCompany('Northstar Labs'), company: { name: 'Northstar Labs', logo: 'https://invalid.example/track.svg' } };
  const malformed = { companyId: 'handle:malicious', evidence: 'Former Engineer at @malicious', role: 'Engineer', company: { name: '<img src=x onerror=alert(1)>', handle: 'malicious' } };
  const known = new BioCache().observe('reader', 'Designer at @Figma').affiliations[0];
  f.data.observation = { ...f.data.observation, affiliations: [affiliation, malformed, known] };
  f.attach();
  assert.equal(f.badge.querySelectorAll('.x-role-affiliation').length, 2);
  assert.equal(f.badge.querySelectorAll('.x-role-company-text').length, 1);
  assert.ok(!f.badge.querySelector('button')!.getAttribute('aria-label')!.includes('malicious'));
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-name').map(node => node.textContent), ['Northstar Labs', 'Figma']);
  assert.equal(f.card()!.querySelector('a'), null);
  for (const image of f.doc.body.querySelectorAll('img')) {
    assert.ok(Object.values(COMPANY_AVATARS).includes(image.sourceAtAssignment!.url), 'only supplied company avatars are permitted');
  }
});

test('inline, details and accessible role labels use shared display normalization without mutating source observations', t => {
  const f = fixture(t);
  const affiliation = Object.freeze({ companyId: 'openai', role: 'head of design', evidence: 'head of design @OpenAI' });
  f.data.observation = { ...f.data.observation, bio: affiliation.evidence, affiliations: [affiliation] };
  const before = structuredClone(f.data.observation);
  f.attach();
  assert.equal(f.badge.querySelector('.x-role-role')!.textContent, 'Head of Design');
  assert.match(f.badge.querySelector('button')!.getAttribute('aria-label')!, /Head of Design at OpenAI/);
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.equal(f.card()!.querySelector('.x-role-company-role')!.textContent, 'Head of Design');
  assert.deepEqual(f.data.observation, before);
});

test('the shared X and SpaceX work area shows two distinct company avatars and one role without merging affiliations', t => {
  const f = fixture(t);
  f.data.observation = new BioCache().observe('reader', 'head of design @x & @SpaceX');
  const before = structuredClone(f.data.observation);
  assert.deepEqual(f.data.observation.affiliations.map(affiliation => affiliation.companyId), ['x', 'spacex']);
  f.attach();
  assert.equal(f.badge.querySelectorAll('.x-role-affiliation').length, 1);
  assert.equal(f.badge.querySelectorAll('.x-role-role').length, 1);
  assert.equal(f.badge.querySelector('.x-role-role')!.textContent, 'Head of Design');
  const sources = f.badge.querySelectorAll('img').map(image => image.sourceAtAssignment!.url);
  assert.equal(sources.length, 2);
  assert.ok(sources.includes(COMPANY_AVATARS.x));
  assert.ok(sources.includes(COMPANY_AVATARS.spacex));
  const aria = f.badge.querySelector('button')!.getAttribute('aria-label')!;
  assert.match(aria, /Head of Design at X \(@X\) and SpaceX \(@SpaceX\)/);
  assert.equal(aria.match(/Head of Design/g)?.length, 1);
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-name').map(node => node.textContent), ['X', 'SpaceX']);
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-role').map(node => node.textContent), ['Head of Design']);
  assert.deepEqual(f.data.observation, before);
  f.data.observation = new BioCache().observe('reader', 'head of design @SpaceX');
  f.attach();
  assert.equal(f.badge.querySelectorAll('img').length, 1);
  assert.equal(f.badge.querySelector('img')!.sourceAtAssignment!.url, COMPANY_AVATARS.spacex);
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-name').map(node => node.textContent), ['SpaceX'], 'SpaceX alone must never add X');
});

test('only consecutive equal formatted roles share a label; distinct roles retain their identities and order', t => {
  const f = fixture(t);
  f.data.observation = { ...f.data.observation, affiliations: [
    { companyId: 'x', role: 'head of design', evidence: 'head of design @X' },
    { companyId: 'spacex', role: 'cto', evidence: 'cto @SpaceX' },
    { companyId: 'openai', role: 'Head of Design', evidence: 'Head of Design @OpenAI' },
  ] };
  f.attach();
  assert.equal(f.badge.querySelectorAll('.x-role-affiliation').length, 3);
  assert.deepEqual(f.badge.querySelectorAll('.x-role-role').map(node => node.textContent), ['Head of Design', 'CTO', 'Head of Design']);
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-name').map(node => node.textContent), ['X', 'SpaceX', 'OpenAI']);
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-role').map(node => node.textContent), ['Head of Design', 'CTO', 'Head of Design']);
});

test('company-only affiliations can pair company avatars without inventing any shared role', t => {
  const f = fixture(t);
  f.data.observation = new BioCache().observe('reader', '@OpenAI & @Stripe');
  f.attach();
  assert.equal(f.badge.querySelectorAll('.x-role-affiliation').length, 1);
  assert.equal(f.badge.querySelectorAll('img').length, 2);
  assert.equal(f.badge.querySelector('.x-role-role'), null);
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-name').map(node => node.textContent), ['OpenAI', 'Stripe']);
  assert.equal(f.card()!.querySelector('.x-role-company-role'), null);
  assert.ok(f.data.observation.affiliations.every(affiliation => affiliation.role === undefined));
});

test('consecutive canonical role aliases and long unknown-company fallbacks stay accessible and asset-free', t => {
  const f = fixture(t);
  const first = 'Northstar International Research Infrastructure Collective';
  const second = 'Evergreen International Technology Research Group';
  f.data.observation = { ...f.data.observation, affiliations: [unknownCompany(first), unknownCompany(second)] };
  const before = structuredClone(f.data.observation);
  const calls = f.assetCalls();
  f.attach();
  assert.equal(f.badge.querySelectorAll('.x-role-affiliation').length, 1);
  assert.deepEqual(f.badge.querySelectorAll('.x-role-company-text').map(node => node.textContent), [first, second]);
  assert.equal(f.badge.querySelectorAll('.x-role-role').length, 1);
  const label = f.badge.querySelector('button')!.getAttribute('aria-label')!;
  assert.ok(label.includes(first) && label.includes(second));
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-name').map(node => node.textContent), [first, second]);
  assert.equal(f.card()!.querySelectorAll('.x-role-company-role').length, 1);
  assert.equal(f.assetCalls(), calls); assert.deepEqual(f.data.observation, before);
  f.data.observation = { ...f.data.observation, affiliations: [
    { companyId: 'openai', role: 'DX', evidence: 'DX @OpenAI' },
    { companyId: 'stripe', role: 'dev ex', evidence: 'dev ex @Stripe' },
  ] };
  f.attach();
  assert.equal(f.badge.querySelectorAll('.x-role-role').length, 1);
  assert.equal(f.badge.querySelector('.x-role-role')!.textContent, 'Developer Experience');
});

test('all registered companies use supplied avatars with independent person identity and safe image policies', t => {
  const f = fixture(t);
  f.data.observation = new BioCache().observe('reader', 'Engineer at @OpenAI & @Apple & @X');
  f.data.presentation = { displayName: 'Reader Person', avatarUrl: 'https://pbs.twimg.com/profile_images/999/person.jpg', avatarCrossOrigin: null, avatarReferrerPolicy: 'strict-origin' };
  f.attach();
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  for (const container of [f.badge, f.card()!]) {
    const images = container.querySelectorAll('.x-role-company-avatar');
    assert.deepEqual(images.map(image => image.sourceAtAssignment!.url), [COMPANY_AVATARS.openai, COMPANY_AVATARS.apple, COMPANY_AVATARS.x]);
    for (const image of images) {
      assert.equal(image.crossOrigin, 'anonymous'); assert.equal(image.referrerPolicy, 'no-referrer');
      assert.equal(image.matches('.x-role-company-logo'), false);
      assert.deepEqual(image.sourceAtAssignment, { url: image.sourceAtAssignment!.url, crossOrigin: 'anonymous', referrerPolicy: 'no-referrer' });
      assert.ok(image.parentElement!.matches('.x-role-company-mark'));
    }
  }
  assert.equal(f.card()!.querySelector('.x-posed-card-avatar')!.sourceAtAssignment!.url, f.data.presentation.avatarUrl);
  assert.equal(f.card()!.querySelector('.x-role-details-title')!.textContent, 'Reader Person');
  assert.equal(f.assetCalls(), 0);
});

test('missing registered-company avatars retain readable company names and role plus details initials', t => {
  const f = fixture(t);
  f.data.companyAvatars = undefined;
  f.data.observation = new BioCache().observe('reader', 'Engineer at @OpenAI & @Apple & @X');
  f.attach();
  assert.equal(f.badge.querySelector('img'), null);
  assert.deepEqual(f.badge.querySelectorAll('.x-role-company-text').map(node => node.textContent), ['OpenAI', 'Apple', 'X']);
  assert.equal(f.badge.querySelector('.x-role-role')!.textContent, 'Engineer');
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.equal(f.card()!.querySelector('img'), null);
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-mark').map(node => node.textContent), ['OA', 'A', 'X']);
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-name').map(node => node.textContent), ['OpenAI', 'Apple', 'X']);
  assert.equal(f.assetCalls(), 0);
});

test('untrusted URLs cannot become images and do not suppress the valid company role', t => {
  const f = fixture(t);
  for (const url of [
    'javascript:alert(1)', 'data:image/png;base64,a', 'http://pbs.twimg.com/profile_images/1/openai.png',
    'https://pbs.twimg.com.evil.example/profile_images/1/openai.png', 'https://example.com/openai.png',
    'https://pbs.twimg.com/profile_images/1/openai.png?token=secret',
    'https://user:secret@pbs.twimg.com/profile_images/1/openai.png',
    'https://pbs.twimg.com/profile_images/1/openai.svg', 'chrome-extension://synthetic/companies/openai.svg',
  ]) {
    f.data.companyAvatars = { openai: url }; f.attach();
    assert.equal(f.badge.querySelector('img'), null, url);
    assert.equal(f.badge.querySelector('.x-role-company-text')!.textContent, 'OpenAI');
    assert.equal(f.badge.querySelector('.x-role-role')!.textContent, 'Engineer');
    if (!f.open()) f.badge.dispatchEvent(event('click', { detail: 1 }));
    assert.equal(f.card()!.querySelector('img'), null, url);
    assert.equal(f.card()!.querySelector('.x-role-company-name')!.textContent, 'OpenAI');
  }
  f.data.companyAvatars = Object.create({ openai: COMPANY_AVATARS.openai }); f.attach();
  assert.equal(f.badge.querySelector('img'), null, 'inherited records are not selected avatars');
  assert.equal(f.assetCalls(), 0);
});

test('failed company images fall back to inline name and detail initials without losing the role', t => {
  const f = fixture(t);
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  f.badge.querySelector('img')!.dispatchEvent(event('error'));
  f.card()!.querySelector('.x-role-company-avatar')!.dispatchEvent(event('error'));
  assert.equal(f.badge.querySelector('img'), null);
  assert.equal(f.badge.querySelector('.x-role-company-text')!.textContent, 'OpenAI');
  assert.equal(f.badge.querySelector('.x-role-role')!.textContent, 'Engineer');
  assert.equal(f.card()!.querySelector('.x-role-company-avatar'), null);
  assert.equal(f.card()!.querySelector('.x-role-company-mark')!.textContent, 'OA');
  assert.equal(f.card()!.querySelector('.x-role-company-role')!.textContent, 'Engineer');
  assert.equal(f.card()!.querySelector('.x-role-company-name')!.textContent, 'OpenAI');
  assert.equal(f.assetCalls(), 0);
});

test('same-bio company-avatar changes refresh an open card and stale company/person errors cannot overwrite it', t => {
  const f = fixture(t);
  f.data.presentation = { displayName: 'Reader', avatarUrl: 'https://pbs.twimg.com/profile_images/900/reader.jpg' };
  f.attach(); f.badge.dispatchEvent(event('click', { detail: 1 }));
  const oldInline = f.badge.querySelector('.x-role-company-avatar')!;
  const oldCompany = f.card()!.querySelector('.x-role-company-avatar')!;
  const oldPerson = f.card()!.querySelector('.x-posed-card-avatar')!;
  const observation = f.data.observation;
  const changedUrl = 'https://pbs.twimg.com/profile_images/101/openai_new_color.png';
  f.data.companyAvatars = { openai: changedUrl }; f.attach();
  const newCompany = f.card()!.querySelector('.x-role-company-avatar')!;
  const newPerson = f.card()!.querySelector('.x-posed-card-avatar')!;
  assert.equal(f.data.observation, observation);
  assert.notEqual(newCompany, oldCompany);
  assert.equal(newCompany.sourceAtAssignment!.url, changedUrl);
  assert.equal(f.badge.querySelector('.x-role-company-avatar')!.sourceAtAssignment!.url, changedUrl);
  for (const old of [oldInline, oldCompany, oldPerson]) old.dispatchEvent(event('error'));
  assert.equal(f.card()!.querySelector('.x-role-company-avatar'), newCompany);
  assert.equal(f.card()!.querySelector('.x-posed-card-avatar'), newPerson);
  assert.equal(f.card()!.querySelector('.x-posed-card-header')!.getAttribute('data-has-avatar'), 'true');
  assert.equal(f.badge.querySelector('.x-role-company-text'), null);
  assert.equal(f.open(), true);
});

test('deactivated context fences pending image errors and does not revive a destroyed card', t => {
  const context = new ExtensionContext(() => {});
  const f = fixture(t, context);
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  const inline = f.badge.querySelector('.x-role-company-avatar')!;
  const company = f.card()!.querySelector('.x-role-company-avatar')!;
  context.deactivate(); f.details.destroy();
  inline.dispatchEvent(event('error')); company.dispatchEvent(event('error'));
  f.attach(); f.enter(); f.tick(1000);
  assert.equal(f.card(), null);
  assert.equal(f.badge.querySelector('.x-role-company-avatar'), inline);
  assert.equal(f.badge.querySelector('.x-role-company-text'), null);
});

test('role visibility changes retain original colored avatar sources and the same bounded mark class', t => {
  const f = fixture(t);
  for (const showRole of [true, false]) {
    f.data.settings.showRole = showRole; f.attach();
    if (!f.open()) f.badge.dispatchEvent(event('click', { detail: 1 }));
    for (const container of [f.badge, f.card()!]) {
      const image = container.querySelector('img')!;
      assert.equal(image.className, 'x-role-company-avatar');
      assert.equal(image.sourceAtAssignment!.url, COMPANY_AVATARS.openai);
      assert.equal(image.parentElement!.className, 'x-role-company-mark');
      assert.equal(container.querySelector('.x-role-company-logo'), null);
    }
  }
});

test('explicit unregistered companies use their own selected company avatar and keep identity in grouped details', t => {
  const f = fixture(t);
  const unknown = { companyId: 'handle:northstardev', role: 'Engineer', evidence: 'Engineer at @NorthstarDev', company: { name: 'NorthstarDev', handle: 'NorthstarDev' } };
  const avatar = 'https://pbs.twimg.com/profile_images/700/northstar_color.png';
  f.data.observation = { ...f.data.observation, affiliations: [unknown, f.data.observation.affiliations[0]] };
  f.data.companyAvatars = { ...COMPANY_AVATARS, 'handle:northstardev': avatar }; f.attach();
  assert.deepEqual(f.badge.querySelectorAll('img').map(image => image.sourceAtAssignment!.url), [avatar, COMPANY_AVATARS.openai]);
  assert.equal(f.badge.querySelectorAll('.x-role-role').length, 1);
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-name').map(node => node.textContent), ['NorthstarDev', 'OpenAI']);
  assert.equal(f.card()!.querySelector('.x-role-company-handle')!.textContent, '@NorthstarDev');
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-avatar').map(image => image.sourceAtAssignment!.url), [avatar, COMPANY_AVATARS.openai]);
  assert.equal(f.assetCalls(), 0);
});


const EASTER_COMPANY_NAMES = ['Tesla', 'SpaceX', 'Neuralink', 'Starlink', 'X', 'The Boring Company'];
function setEasterEgg(f: ReturnType<typeof fixture>) {
  f.data.easterEgg = TECHNOKING_PRESENTATION;
  f.data.companyAvatars = undefined;
  f.data.observation = { ...f.data.observation, bio: '', bioHash: 'virtual', affiliations: TECHNOKING_PRESENTATION.associations.map(({ companyId }) => ({ companyId, role: 'Technoking', evidence: '' })) };
}
function classStructure(node: ElementStub): unknown {
  return [node.tagName, node.className, node.children.map(classStructure)];
}

test('Technoking override uses all six companies and one role through the ordinary badge and detail structure', t => {
  const f = fixture(t); setEasterEgg(f);
  f.data.presentation = { displayName: 'Observed Person', avatarUrl: 'https://pbs.twimg.com/profile_images/999/person.jpg' };
  const before = structuredClone(f.data.observation); f.attach();
  assert.equal(f.badge.getAttribute('data-easter-egg'), null);
  assert.deepEqual(f.badge.querySelectorAll('.x-role-company-text').map(node => node.textContent), EASTER_COMPANY_NAMES);
  assert.equal(f.badge.querySelectorAll('.x-role-affiliation').length, 1);
  assert.equal(f.badge.querySelectorAll('.x-role-role').length, 1);
  assert.equal(f.badge.querySelector('.x-role-role')!.textContent, 'Technoking');
  for (const className of ['x-role-company-overflow', 'x-role-easter-title', 'x-role-easter-label']) assert.equal(f.badge.querySelector('.'+className), null);
  const aria = f.badge.querySelector('button')!.getAttribute('aria-label')!;
  assert.match(aria, /Affiliation details.*Technoking; Companies: Tesla.*SpaceX.*Neuralink.*Starlink.*X.*The Boring Company.*Unverified/);
  assert.doesNotMatch(aria, /Technoking at|Self-described|Easter egg|curated|Public context|Optimus|not bio-derived/i);
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-name').map(node => node.textContent), EASTER_COMPANY_NAMES);
  assert.deepEqual(f.card()!.querySelectorAll('.x-posed-row-label').map(node => node.textContent), ['Companies', 'Role']);
  assert.equal(f.card()!.querySelector('.x-role-company-role')!.textContent, 'Technoking');
  for (const className of ['x-role-association-description', 'x-role-association-service', 'x-role-associations-row', 'x-role-easter-title']) assert.equal(f.card()!.querySelector('.'+className), null);
  assert.equal(f.card()!.querySelectorAll('.x-role-company-mark').length, 6);
  assert.equal(f.card()!.querySelector('.x-role-status')!.textContent, 'Unverified');
  assert.equal(f.card()!.querySelector('.x-role-details-title')!.textContent, 'Observed Person');
  assert.equal(f.card()!.querySelector('.x-posed-card-avatar')!.sourceAtAssignment!.url, f.data.presentation.avatarUrl);
  assert.equal((f.card()!.querySelector('time') as unknown as HTMLTimeElement).dateTime, new Date(before.observedAt).toISOString());
  assert.equal(f.card()!.querySelector('.x-role-bio'), null);
  assert.deepEqual(f.data.observation, before);
  assert.equal(f.assetCalls(), 0);
});

test('Technoking partial avatars retain all six companies and use the ordinary safe image fallback behavior', t => {
  const f = fixture(t); setEasterEgg(f);
  f.data.companyAvatars = { tesla: COMPANY_AVATARS.apple, spacex: COMPANY_AVATARS.spacex, x: COMPANY_AVATARS.x, neuralink: 'javascript:alert(1)', optimus: COMPANY_AVATARS.openai };
  f.attach(); f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.deepEqual(f.badge.querySelectorAll('img').map(image => image.sourceAtAssignment!.url), [COMPANY_AVATARS.apple, COMPANY_AVATARS.spacex, COMPANY_AVATARS.x]);
  assert.deepEqual(f.badge.querySelectorAll('.x-role-company-text').map(node => node.textContent), ['Neuralink', 'Starlink', 'The Boring Company']);
  assert.equal(f.card()!.querySelectorAll('.x-role-company-avatar').length, 3);
  for (const image of f.card()!.querySelectorAll('.x-role-company-avatar')) {
    assert.equal(image.className, 'x-role-company-avatar');
    assert.equal(image.crossOrigin, 'anonymous'); assert.equal(image.referrerPolicy, 'no-referrer');
  }
  const oldCompany = f.card()!.querySelector('.x-role-company-avatar')!;
  const oldInline = f.badge.querySelector('img')!;
  f.data.companyAvatars = { ...f.data.companyAvatars, tesla: COMPANY_AVATARS.openai }; f.attach();
  oldCompany.dispatchEvent(event('error')); oldInline.dispatchEvent(event('error'));
  assert.equal(f.card()!.querySelector('.x-role-company-avatar')!.sourceAtAssignment!.url, COMPANY_AVATARS.openai);
  assert.equal(f.badge.querySelector('img')!.sourceAtAssignment!.url, COMPANY_AVATARS.openai);
  f.badge.querySelector('img')!.dispatchEvent(event('error'));
  f.card()!.querySelector('.x-role-company-avatar')!.dispatchEvent(event('error'));
  assert.deepEqual(f.badge.querySelectorAll('.x-role-company-text').map(node => node.textContent), ['Tesla', 'Neuralink', 'Starlink', 'The Boring Company']);
  assert.equal(f.card()!.querySelector('.x-role-company-mark')!.textContent, 'T');
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-name').map(node => node.textContent), EASTER_COMPANY_NAMES);
  assert.equal(f.card()!.querySelector('.x-role-company-role')!.textContent, 'Technoking');
  assert.equal(f.assetCalls(), 0);
});

test('the usual showRole setting hides Technoking inline while preserving all companies and the normal detail role', t => {
  const f = fixture(t); setEasterEgg(f); f.data.settings.showRole = false; f.attach();
  assert.equal(f.badge.querySelector('.x-role-role'), null);
  assert.deepEqual(f.badge.querySelectorAll('.x-role-company-text').map(node => node.textContent), EASTER_COMPANY_NAMES);
  assert.equal(f.badge.querySelector('.x-role-company-overflow'), null);
  assert.match(f.badge.querySelector('button')!.getAttribute('aria-label')!, /Technoking.*Unverified/);
  f.badge.dispatchEvent(event('click', { detail: 0 }));
  assert.equal(f.card()!.querySelector('.x-role-company-role')!.textContent, 'Technoking');
  assert.equal(f.card()!.querySelectorAll('.x-role-company-name').length, 6);
  assert.equal(f.doc.activeElement, f.card()!.querySelector('.x-posed-card-close'));
});

test('an open normal card updates to the virtual observation and returns without stale image interference', async t => {
  const f = fixture(t); const ordinaryObservation = f.data.observation;
  f.badge.dispatchEvent(event('click', { detail: 0 }));
  const close = f.card()!.querySelector('.x-posed-card-close');
  setEasterEgg(f); f.data.companyAvatars = { ...COMPANY_AVATARS, tesla: COMPANY_AVATARS.apple }; f.attach();
  await Promise.resolve();
  assert.equal(f.data.observation.bio, '');
  assert.equal(f.card()!.querySelector('.x-role-status')!.textContent, 'Unverified');
  assert.equal(f.card()!.querySelectorAll('.x-role-company-name').length, 6);
  assert.equal(f.card()!.querySelector('.x-role-company-role')!.textContent, 'Technoking');
  const oldEggImage = f.card()!.querySelector('.x-role-company-avatar')!;
  const oldInline = f.badge.querySelector('img')!;
  f.data.easterEgg = undefined; f.data.observation = ordinaryObservation; f.attach(); await Promise.resolve();
  oldEggImage.dispatchEvent(event('error')); oldInline.dispatchEvent(event('error'));
  assert.equal(f.open(), true); assert.equal(f.doc.activeElement, close);
  assert.equal(f.card()!.querySelector('.x-role-status')!.textContent, 'Self-described · Unverified');
  assert.equal(f.card()!.querySelector('.x-role-company-name')!.textContent, 'OpenAI');
  assert.equal(f.card()!.querySelector('.x-role-company-role')!.textContent, 'Engineer');
  assert.equal(f.card()!.querySelector('.x-role-company-avatar')!.sourceAtAssignment!.url, COMPANY_AVATARS.openai);
  assert.match(f.badge.querySelector('button')!.getAttribute('aria-label')!, /Engineer at OpenAI.*Self-described, unverified/);
});

test('override and ordinary equivalent six-company observations render the exact same tag and class structure', t => {
  const f = fixture(t); setEasterEgg(f); f.attach();
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  const overrideBadge = classStructure(f.badge), overrideCard = classStructure(f.card()!);
  f.data.easterEgg = undefined;
  f.data.observation = { ...f.data.observation, bio: 'Technoking at Tesla, SpaceX, Neuralink, Starlink, X and The Boring Company', bioHash: 'ordinary' };
  f.attach();
  assert.deepEqual(classStructure(f.badge), overrideBadge);
  assert.deepEqual(classStructure(f.card()!), overrideCard);
  assert.equal(f.card()!.querySelector('.x-role-status')!.textContent, 'Self-described · Unverified');
  assert.equal(f.card()!.querySelector('.x-role-company-role')!.textContent, 'Technoking');
});

test('ordinary X and the exact SpaceXSI handle are separate companies without Easter egg provenance', t => {
  const f = fixture(t);
  f.data.observation = new BioCache().observe('reader', 'Head of Design @X & @SpaceXSI'); f.attach();
  assert.deepEqual(f.data.observation.affiliations.map(item => item.companyId), ['x', 'xsi']);
  assert.equal(f.badge.getAttribute('data-easter-egg'), null);
  assert.equal(f.badge.querySelector('.x-role-easter-label'), null);
  f.badge.dispatchEvent(event('click', { detail: 1 }));
  assert.deepEqual(f.card()!.querySelectorAll('.x-role-company-name').map(node => node.textContent), ['X', 'xSI']);
  assert.equal(f.card()!.querySelector('.x-role-status')!.textContent, 'Self-described · Unverified');
});


test('each badge update fixes compact size and background while exposing only role visibility as a display setting', t => {
  const f = fixture(t);
  f.data.settings = { enabled: true, showRole: true };
  for (const showRole of [true, false, true]) {
    // A stale DOM presentation cannot change the extension's fixed appearance.
    f.badge.dataset.size = 'large'; f.badge.dataset.background = 'false';
    f.data.settings.showRole = showRole; f.attach();
    assert.equal(f.badge.dataset.size, 'small');
    assert.equal(f.badge.dataset.background, 'true');
    assert.equal(f.badge.querySelector('.x-hover-hint'), null);
    assert.equal(f.badge.querySelector('.x-sep'), null);
    assert.equal(f.badge.querySelector('.x-role-role') !== null, showRole);
    assert.ok(f.badge.querySelector('button')!.getAttribute('aria-label')!.includes('Engineer at OpenAI'));
  }
});
