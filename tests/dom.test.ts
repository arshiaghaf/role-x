import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { visibleBioText, identityHandle, collectVisibleBios, collectIdentities, visibleBioOwner, findInsertionPoint, ownerPresentation } from '../src/content/dom';
import { parseBio } from '../src/core/index';

// Model only the DOM APIs read by the walker; no layout engine or browser account
// is needed to verify ordering, visibility, semantic breaks, and size limits.
type TextNode = { nodeType: number; textContent: string; childNodes: never[]; parentElement: BioElement | null };
type BioNode = BioElement | TextNode;
type Style = { display?: string; visibility?: string; contentVisibility?: string; opacity?: string };
const fakeDocument = { defaultView: { getComputedStyle: (element: BioElement) => element.computed } };
class BioElement {
  readonly nodeType = 1;
  readonly ownerDocument = fakeDocument;
  parentElement: BioElement | null = null;
  childNodes: BioNode[];
  constructor(readonly tagName: string, children: (BioNode | string)[] = [], readonly attrs: Record<string, string> = {}, readonly computed: Style = {}) {
    this.childNodes = children.map(value => typeof value === 'string' ? { nodeType: 3, textContent: value, childNodes: [], parentElement: this } : value);
    this.childNodes.forEach(child => { child.parentElement = this; });
  }
  get textContent(): string { return this.childNodes.map(child => child.textContent).join(''); }
  get children(): BioElement[] { return this.childNodes.filter((node): node is BioElement => node instanceof BioElement); }
  get id(): string { return this.attrs.id || ''; }
  get className(): string { return this.attrs.class || ''; }
  get nextSibling(): BioNode | null { const siblings = this.parentElement?.childNodes || []; return siblings[siblings.indexOf(this) + 1] || null; }
  isConnected = true;
  classList = {
    contains: (value: string) => this.className.split(/\s+/).includes(value),
    add: (value: string) => { this.attrs.class = [...new Set([...this.className.split(/\s+/).filter(Boolean), value])].join(' '); },
  };
  insertBefore(node: BioElement, ref: BioNode | null): void {
    if (node.parentElement) node.parentElement.childNodes = node.parentElement.childNodes.filter(child => child !== node);
    const index = ref ? this.childNodes.indexOf(ref) : this.childNodes.length;
    this.childNodes.splice(index, 0, node); node.parentElement = this;
  }
  getClientRects(): unknown[] { return [{}]; }
  getAttribute(name: string): string | null { return this.attrs[name] ?? null; }
  hasAttribute(name: string): boolean { return Object.hasOwn(this.attrs, name); }
  contains(node: BioElement): boolean { return node === this || this.children.some(child => child.contains(node)); }
  closest(selectors: string): BioElement | null {
    for (let parent: BioElement | null = this; parent; parent = parent.parentElement) if (parent.matches(selectors)) return parent;
    return null;
  }
  querySelectorAll(selectors: string): BioElement[] {
    const result: BioElement[] = [];
    for (const child of this.children) {
      if (child.matches(selectors)) result.push(child);
      result.push(...child.querySelectorAll(selectors));
    }
    return result;
  }
  querySelector(selectors: string): BioElement | null { return this.querySelectorAll(selectors)[0] || null; }
  matches(selectors: string): boolean {
    const classes = (this.attrs.class || '').split(/\s+/);
    return selectors.split(',').some(selector => {
      const token = selector.trim();
      if (token.startsWith('.')) return classes.includes(token.slice(1));
      const match = token.match(/^(\w+)?(?:\[([\w-]+)(?:(\^?=)"?([^\]"]*)"?)?\])?$/);
      if (!match || (match[1] && this.tagName.toLowerCase() !== match[1].toLowerCase())) return false;
      if (!match[2]) return !!match[1];
      const actual = this.getAttribute(match[2]);
      if (!match[3]) return actual !== null;
      return actual !== null && (match[3] === '^=' ? actual.startsWith(match[4]) : actual === match[4]);
    });
  }
}
const element = (tag: string, children: (BioNode | string)[] = [], attrs: Record<string, string> = {}, style: Style = {}) => new BioElement(tag.toUpperCase(), children, attrs, style);
const read = (root: BioElement) => visibleBioText(root as unknown as HTMLElement);

test('live-style DIV-wrapped inline mentions preserve current work and exact evidence', () => {
  const description = element('div', [
    element('span', ['Developer Experience, SDKs, Tools ']),
    element('div', [element('a', ['@OpenAI'], { href: '/OpenAI' })]),
    element('span', [' - prev. SWE ']),
    element('div', [element('a', ['@Figma'], { href: '/Figma' })]),
    element('span', [' - Web Platform ']),
    element('div', [element('a', ['@Adobe'], { href: '/Adobe' })]),
  ]);
  const bio = 'Developer Experience, SDKs, Tools @OpenAI - prev. SWE @Figma - Web Platform @Adobe';
  assert.equal(read(description), bio);
  assert.deepEqual(parseBio(read(description)!), [{ companyId: 'openai', role: 'Developer Experience', evidence: bio }]);
});

test('hidden former text and hidden claims never enter observed evidence', () => {
  const hidden = [
    element('span', ['Previously at @Stripe. '], { hidden: '' }),
    element('span', ['Former engineer at @Google. '], { 'aria-hidden': 'true' }),
    element('span', ['Private hidden text. '], {}, { display: 'none' }),
    element('span', ['Engineer at @Meta. '], {}, { visibility: 'hidden' }),
    element('span', ['Engineer at @Apple. '], {}, { visibility: 'collapse' }),
    element('span', ['Engineer at @Figma. '], {}, { contentVisibility: 'hidden' }),
    element('script', ['Engineer at @Vercel. ']),
  ];
  const description = element('div', [...hidden, 'Engineer at ', element('a', ['@OpenAI'])]);
  assert.equal(read(description), 'Engineer at @OpenAI');
  assert.deepEqual(parseBio(read(description)!).map(item => item.companyId), ['openai']);
});

test('extension UI and non-text nodes do not become biography text', () => {
  const description = element('div', [
    'Engineer at @OpenAI',
    ...['x-role-badge', 'x-info-badge', 'x-role-details', 'x-posed-hovercard'].map(name => element('span', ['Former engineer at @OpenAI'], { class: name })),
    { nodeType: 8, textContent: ' Engineer at @Google', childNodes: [], parentElement: null },
  ]);
  assert.equal(read(description), 'Engineer at @OpenAI');
});

test('literal newlines and BRs preserve history scope while DIV wrappers do not invent resets', () => {
  const literal = element('div', ['Former engineer ', element('div', ['@Google']), '\nEngineer ', element('div', ['@OpenAI'])]);
  const lineBreak = element('div', ['Former engineer ', element('div', ['@Google']), element('br'), 'Engineer ', element('div', ['@OpenAI'])]);
  for (const description of [literal, lineBreak]) {
    assert.equal(read(description), 'Former engineer @Google\nEngineer @OpenAI');
    assert.deepEqual(parseBio(read(description)!).map(item => item.companyId), ['openai']);
  }
  const wrappedHistory = element('div', ['Former engineer ', element('div', ['@OpenAI']), ' and ', element('div', ['@Google'])]);
  assert.equal(read(wrappedHistory), 'Former engineer @OpenAI and @Google');
  assert.deepEqual(parseBio(read(wrappedHistory)!), []);
});

test('emoji image alt preserves public emoji but arbitrary image prose is excluded', () => {
  const description = element('div', [
    element('img', [], { alt: '🧑🏽‍💻' }), ' Engineer at @OpenAI ',
    element('img', [], { alt: '🇨🇦' }),
    element('img', [], { alt: 'Former engineer at @OpenAI' }),
    element('img', [], { alt: '🌍', 'aria-hidden': 'true' }),
  ]);
  assert.equal(read(description), '🧑🏽‍💻 Engineer at @OpenAI 🇨🇦');
});

test('hidden bio roots and ancestors abstain instead of returning hidden text', () => {
  const root = element('div', ['Engineer at @OpenAI'], {}, { display: 'none' });
  assert.equal(read(root), undefined);
  const child = element('div', ['Engineer at @OpenAI']);
  element('section', [child], { 'aria-hidden': 'true' });
  assert.equal(read(child), undefined);
});

test('4096-character boundary accepts the complete bio and rejects oversize without truncation', () => {
  assert.equal(read(element('div', ['x'.repeat(4096)])), 'x'.repeat(4096));
  assert.equal(read(element('div', ['x'.repeat(4096), element('span', ['!'])])), undefined);
  assert.equal(read(element('div', ['Engineer at @OpenAI ', 'x'.repeat(4096)])), undefined);
  assert.equal(read(element('div', ['Engineer at @OpenAI', element('span', ['x'.repeat(6000)], { hidden: '' })])), 'Engineer at @OpenAI');
});

const asHtml = (node: BioElement) => node as unknown as HTMLElement;
function nativeCard(options: { avatar?: string; secondAvatar?: string; handle?: string; name?: string; extraField?: boolean; visibleHelp?: boolean; hover?: boolean } = {}) {
  const handle = options.handle || 'fixture_devx';
  const avatar = element('div', [element('a', [element('img')], { href: `/${options.avatar || handle}`, 'aria-hidden': 'true' })], { 'data-testid': `UserAvatar-Container-${options.avatar || handle}` });
  const name = element('a', [element('div', [options.name || 'Rory Example'], { dir: 'auto' })], { href: `/${handle}` });
  const handleLink = element('a', [element('div', [element('span', [`@${handle}`])], { dir: 'ltr' })], { href: `/${handle}`, tabindex: '-1' });
  const help = element('div', [`Click to Unfollow ${handle}`], { dir: 'auto', id: 'unfollow-help' }, options.visibleHelp ? {} : { display: 'none' });
  const follow = element('button', [element('div', ['Following'], { dir: 'auto' })], { 'aria-describedby': 'unfollow-help' });
  const header = element('div', [element('div', [name, handleLink]), follow, help]);
  const bio = element('div', [
    element('span', ['Developer Experience, SDKs, Tools ']), element('div', [element('span', [element('a', ['@OpenAI'], { href: '/OpenAI' })])]),
    element('span', [' - prev. SWE ']), element('div', [element('span', [element('a', ['@Figma'], { href: '/Figma' })])]),
    element('span', [' - Web Platform ']), element('div', [element('span', [element('a', ['@Adobe'], { href: '/Adobe' })])]),
  ], { dir: 'auto' });
  const column = element('div', [header, bio, ...(options.extraField ? [element('div', ['Another visible text field'], { dir: 'auto' })] : [])]);
  const row = element('div', [avatar, ...(options.secondAvatar ? [element('div', [], { 'data-testid': `UserAvatar-Container-${options.secondAvatar}` })] : []), column]);
  const card = element(options.hover ? 'div' : 'button', [row], { 'data-testid': options.hover ? 'HoverCard' : 'UserCell', role: 'button' });
  return { card, bio, header, column, avatar, handleLink, help };
}
function fieldsIn(...cards: BioElement[]) { return collectVisibleBios(element('main', cards) as unknown as ParentNode); }

test('native UserCell owner is corroborated by avatar ID and exact visible handle despite unmarked bio mentions', () => {
  const { card, bio } = nativeCard();
  assert.equal(identityHandle(asHtml(card)), 'fixture_devx');
  assert.deepEqual(fieldsIn(card), [bio]);
  assert.deepEqual(parseBio(read(bio)!).map(item => [item.companyId, item.role]), [['openai', 'Developer Experience']]);
});

test('recognized native hovercards use the same corroboration and conservative bio field', () => {
  const { card, bio } = nativeCard({ hover: true });
  assert.equal(identityHandle(asHtml(card)), 'fixture_devx');
  assert.deepEqual(fieldsIn(card), [bio]);
});

test('avatar alone, mismatched avatar, conflicting avatars, and invisible owner links abstain', () => {
  const missingLink = nativeCard();
  missingLink.handleLink.attrs.href = '/someone_else';
  assert.equal(identityHandle(asHtml(missingLink.card)), null);
  assert.deepEqual(fieldsIn(missingLink.card), []);
  for (const fixture of [nativeCard({ avatar: 'someone_else' }), nativeCard({ secondAvatar: 'someone_else' })]) {
    assert.equal(identityHandle(asHtml(fixture.card)), null);
    assert.deepEqual(fieldsIn(fixture.card), []);
  }
  const hidden = nativeCard();
  hidden.handleLink.attrs['aria-hidden'] = 'true';
  assert.equal(identityHandle(asHtml(hidden.card)), null);
  assert.deepEqual(fieldsIn(hidden.card), []);
});

test('native corroboration ignores malicious display names and injected account metadata', () => {
  const fixture = nativeCard({ name: '@OpenAI' });
  fixture.card.attrs['data-x-screen-name'] = 'OpenAI';
  assert.equal(identityHandle(asHtml(fixture.card)), 'fixture_devx');
  assert.deepEqual(fieldsIn(fixture.card), [fixture.bio]);
  const unlinkedProfile = element('div', [element('div', [element('span', ['@OpenAI'])]), element('div', [element('span', ['@bob'])])], { 'data-testid': 'UserName' });
  assert.equal(identityHandle(asHtml(unlinkedProfile)), null);
  const spoofOnly = nativeCard();
  spoofOnly.avatar.attrs['data-testid'] = 'not-a-native-avatar';
  spoofOnly.card.attrs['data-x-screen-name'] = 'fixture_devx';
  assert.equal(identityHandle(asHtml(spoofOnly.card)), null);
  assert.deepEqual(fieldsIn(spoofOnly.card), []);
});

test('native control help remains excluded even if visible; multiple possible text fields abstain', () => {
  const helpVisible = nativeCard({ visibleHelp: true });
  assert.deepEqual(fieldsIn(helpVisible.card), [helpVisible.bio]);
  const ambiguous = nativeCard({ extraField: true });
  assert.deepEqual(fieldsIn(ambiguous.card), []);
  const hiddenBio = nativeCard();
  hiddenBio.bio.attrs.hidden = '';
  assert.deepEqual(fieldsIn(hiddenBio.card), []);
});

test('fallback does not collect header labels, nested controls, owner identity, or arbitrary card prose', () => {
  const fixture = nativeCard();
  fixture.column.childNodes = [fixture.header];
  assert.deepEqual(fieldsIn(fixture.card), []);
  const ownerInBio = nativeCard();
  ownerInBio.bio.childNodes.push(element('a', ['@fixture_devx'], { href: '/fixture_devx' }));
  assert.deepEqual(fieldsIn(ownerInBio.card), []);
  const nestedControl = nativeCard();
  nestedControl.bio.childNodes.push(element('button', ['Something']));
  assert.deepEqual(fieldsIn(nestedControl.card), []);
  const arbitrary = element('section', [nativeCard().bio], { 'data-x-screen-name': 'fixture_devx' });
  assert.deepEqual(fieldsIn(arbitrary), []);
});

test('existing explicit card descriptions and fixtures without native avatar IDs keep working', () => {
  const description = element('div', ['Engineer at ', element('a', ['@OpenAI'], { href: '/OpenAI' })], { 'data-testid': 'UserDescription' });
  const card = element('div', [element('a', [element('span', ['@fixture_user'])], { href: '/fixture_user' }), description], { 'data-testid': 'UserCell' });
  assert.equal(identityHandle(asHtml(card)), 'fixture_user');
  assert.deepEqual(fieldsIn(card), [description]);
  const native = nativeCard();
  const explicit = element('div', ['Engineer at @OpenAI'], { 'data-testid': 'UserDescription' });
  explicit.parentElement = native.column;
  native.column.childNodes.push(explicit);
  assert.deepEqual(fieldsIn(native.card), [explicit]);
});

class LoadedAvatar extends BioElement {
  complete = true; naturalWidth = 80; alt = '';
  currentSrc = 'https://pbs.twimg.com/profile_images/loaded-owner.jpg';
  src = this.currentSrc; crossOrigin: string | null = 'anonymous'; referrerPolicy = 'strict-origin';
}
function nativeGlobals(t: TestContext) {
  const values = { Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 }, Element: BioElement, HTMLElement: BioElement, HTMLImageElement: LoadedAvatar,
    getComputedStyle: (node: BioElement) => ({ display: 'block', visibility: 'visible', ...node.computed }) };
  const previous = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => { for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } });
}
function handleLink(handle = 'sample_owner') { return element('a', [element('span', [`@${handle}`])], { href: `/${handle}` }); }

test('native suggestion handle columns share a row with existing legacy and independent badges without changing Follow or legacy controls', t => {
  nativeGlobals(t);
  const link = handleLink();
  const legacy = element('span', [element('button', ['US Apple'], { 'aria-expanded': 'true' })], { class: 'x-info-badge', style: 'display: inline-flex' });
  const row = element('div', [link, legacy]);
  const follow = element('button', ['Follow']);
  const card = element('li', [element('div', [element('div', ['Sample Owner']), row]), follow], { 'data-testid': 'UserCell' });
  const point = findInsertionPoint({ element: asHtml(card), handle: 'sample_owner', userCell: true })!;
  assert.equal(point.target, row); assert.equal(point.ref, null);
  const own = element('span', [], { class: 'x-role-badge' }); row.insertBefore(own, point.ref as BioNode | null);
  assert.deepEqual(row.children, [link, legacy, own]);
  assert.equal(row.classList.contains('x-role-shared-row'), true);
  assert.equal(link.classList.contains('x-role-handle-link'), true);
  assert.equal(legacy.attrs.class, 'x-info-badge'); assert.equal(legacy.attrs.style, 'display: inline-flex');
  assert.equal(legacy.querySelector('button')!.getAttribute('aria-expanded'), 'true');
  assert.equal(follow.parentElement, card);
});

test('feed metadata keeps its name column separate and inserts X role after X-Posed before native time', t => {
  nativeGlobals(t);
  const link = handleLink(); const slot = element('div', [link]);
  const name = element('div', ['Sample Owner']);
  const legacy = element('span', ['US Apple'], { class: 'x-info-badge' });
  const separator = element('div', ['·']); const date = element('div', [element('a', [element('time', ['2h'])], { href: '/sample_owner/status/1' })]);
  const metadata = element('div', [slot, legacy, separator, date]);
  const identity = element('div', [name, metadata], { 'data-testid': 'User-Name' });
  const point = findInsertionPoint({ element: asHtml(identity), handle: 'sample_owner', userCell: false })!;
  assert.equal(point.target, metadata); assert.equal(point.ref, separator);
  metadata.insertBefore(element('span', [], { class: 'x-role-badge' }), point.ref as BioNode);
  assert.deepEqual(metadata.children.map(node => node.attrs.class || node.tagName), ['x-role-handle-slot', 'x-info-badge', 'x-role-badge', 'DIV', 'DIV']);
  assert.equal(metadata.classList.contains('x-role-shared-meta'), true);
  assert.equal(name.parentElement, identity); assert.equal(name.classList.contains('x-role-shared-meta'), false);
});

test('late legacy insertion and nested native handle wrappers produce deterministic ordering', t => {
  nativeGlobals(t);
  const link = handleLink(), own = element('span', [], { class: 'x-role-badge' }), legacy = element('span', ['US'], { class: 'x-info-badge' });
  const row = element('div', [link, own, legacy]);
  const identity = element('div', [element('div', ['Owner']), row], { 'data-testid': 'User-Name' });
  const point = findInsertionPoint({ element: asHtml(identity), handle: 'sample_owner', userCell: false })!;
  assert.equal(point.target, row); assert.equal(point.ref, null);
  row.insertBefore(own, point.ref as BioNode | null);
  assert.deepEqual(row.children, [link, legacy, own]);
  const repeated = findInsertionPoint({ element: asHtml(identity), handle: 'sample_owner', userCell: false })!;
  assert.equal(repeated.ref, own, 'already correctly positioned badges must remain stable');
});

test('whole-card identities reuse physically visible decorative owner avatars on suggestions and hovercards', t => {
  nativeGlobals(t);
  for (const kind of ['UserCell', 'HoverCard']) {
    const avatar = new LoadedAvatar('IMG');
    const nativeAvatar = element('div', [element('a', [avatar], { href: '/sample_owner', 'aria-hidden': 'true' })], { 'data-testid': 'UserAvatar-Container-sample_owner' });
    const card = element('div', [nativeAvatar, handleLink()], { 'data-testid': kind });
    const presentation = ownerPresentation({ element: asHtml(card), handle: 'sample_owner', userCell: kind === 'UserCell' });
    assert.equal(presentation.avatarUrl, avatar.currentSrc, kind);
    assert.equal(presentation.avatarCrossOrigin, 'anonymous'); assert.equal(presentation.avatarReferrerPolicy, 'strict-origin');
  }
});

test('profile ancestor search chooses the first local loaded owner photo before broader post avatars', t => {
  nativeGlobals(t);
  const identity = element('div', [handleLink()], { 'data-testid': 'UserName' });
  const metadata = element('div', [identity, element('div', ['Engineer at @OpenAI'], { 'data-testid': 'UserDescription' })]);
  const avatar = new LoadedAvatar('IMG');
  const profile = element('section', [element('a', [avatar], { href: '/sample_owner/photo', 'aria-hidden': 'true' }), metadata]);
  const other = new LoadedAvatar('IMG'); other.currentSrc = 'https://pbs.twimg.com/profile_images/post-avatar.jpg';
  element('div', [profile, element('article', [element('a', [other], { href: '/sample_owner' })])]);
  const presentation = ownerPresentation({ element: asHtml(identity), handle: 'sample_owner', userCell: false });
  assert.equal(presentation.avatarUrl, avatar.currentSrc);
});

test('feed/reply avatars require loaded owner evidence; inline name icons and ambiguous photos stay avatarless', t => {
  nativeGlobals(t);
  const identity = element('div', [handleLink()], { 'data-testid': 'User-Name' });
  const icon = new LoadedAvatar('IMG'); identity.insertBefore(element('a', [icon], { href: '/sample_owner' }), null);
  const article = element('article', [identity]);
  assert.equal(ownerPresentation({ element: asHtml(identity), handle: 'sample_owner', userCell: false }).avatarUrl, undefined);
  const avatar = new LoadedAvatar('IMG');
  article.insertBefore(element('div', [element('a', [avatar], { href: '/sample_owner', 'aria-hidden': 'true' })], { 'data-testid': 'UserAvatar-Container-sample_owner' }), identity);
  assert.equal(ownerPresentation({ element: asHtml(identity), handle: 'sample_owner', userCell: false }).avatarUrl, avatar.currentSrc);
  avatar.complete = false;
  assert.equal(ownerPresentation({ element: asHtml(identity), handle: 'sample_owner', userCell: false }).avatarUrl, undefined);
});

function identityDocument(t: TestContext, root: BioElement) {
  nativeGlobals(t);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelectorAll: (selector: string) => root.querySelectorAll(selector) } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'document', previous); else Reflect.deleteProperty(globalThis, 'document'); });
}

test('a hidden linked remnant cannot override the visible unlinked owner or choose its insertion point', t => {
  const hidden = element('a', [element('span', ['@probe_wrong'])], { href: '/probe_wrong', hidden: '' });
  const visibleHandle = element('div', [element('span', ['@probe_real'])]);
  const identity = element('div', [element('div', ['Visible Person'], { dir: 'ltr' }), hidden, visibleHandle], { 'data-testid': 'UserName' });
  const bio = element('div', ['Engineer at @OpenAI'], { 'data-testid': 'UserDescription' });
  identityDocument(t, element('section', [identity, bio]));
  assert.equal(identityHandle(asHtml(identity)), 'probe_real');
  const identities = collectIdentities();
  assert.deepEqual(identities.map(item => item.handle), ['probe_real']);
  assert.equal(visibleBioOwner(asHtml(bio), identities)?.handle, 'probe_real');
  assert.equal(findInsertionPoint(identities[0])!.target, visibleHandle);
});

test('display-none, aria-hidden and transparent linked remnants do not make a visible linked owner ambiguous', () => {
  for (const hidden of [
    element('a', [element('span', ['@probe_wrong'])], { href: '/probe_wrong' }, { display: 'none' }),
    element('a', [element('span', ['@probe_wrong'])], { href: '/probe_wrong', 'aria-hidden': 'true' }),
    element('a', [element('span', ['@probe_wrong'])], { href: '/probe_wrong' }, { opacity: '0' }),
  ]) {
    const identity = element('div', [hidden, handleLink('probe_real')], { 'data-testid': 'UserName' });
    assert.equal(identityHandle(asHtml(identity)), 'probe_real');
  }
});

test('hidden identity roots and hidden ancestors cannot own a visible sibling bio', t => {
  const hiddenRoot = element('div', [element('span', ['@probe_hidden'])], { 'data-testid': 'UserName', hidden: '' });
  const bio = element('div', ['Designer at @Figma'], { 'data-testid': 'UserDescription' });
  identityDocument(t, element('section', [hiddenRoot, bio]));
  assert.equal(identityHandle(asHtml(hiddenRoot)), null);
  assert.deepEqual(collectIdentities(), []);
  assert.equal(visibleBioOwner(asHtml(bio), collectIdentities()), null);
  for (const style of [{ display: 'none' }, { visibility: 'hidden' }, { contentVisibility: 'hidden' }, { opacity: '0' }]) {
    const identity = element('div', [handleLink()], { 'data-testid': 'UserName' });
    element('div', [identity], {}, style);
    assert.equal(identityHandle(asHtml(identity)), null);
  }
  const noLayout = element('div', [handleLink()], { 'data-testid': 'UserName' });
  noLayout.getClientRects = () => [];
  assert.equal(identityHandle(asHtml(noLayout)), null);
});

test('candidate wrapper text excludes hidden handles and empty hidden-text links do not corroborate another owner', () => {
  const wrapped = element('a', [element('span', [element('span', ['@probe_wrong'], {}, { display: 'none' }), element('span', ['@probe_real'])])], { href: '/probe_real' });
  assert.equal(identityHandle(asHtml(element('div', [wrapped], { 'data-testid': 'UserName' }))), 'probe_real');
  for (const hiddenText of [element('span', ['@probe_wrong'], { hidden: '' }), element('span', ['@probe_wrong'], {}, { opacity: '0' })]) {
    const emptyVisibleLink = element('a', [hiddenText], { href: '/probe_wrong' });
    const unlinked = element('span', ['@probe_real']);
    assert.equal(identityHandle(asHtml(element('div', [emptyVisibleLink, unlinked], { 'data-testid': 'UserName' }))), 'probe_real');
  }
});

test('visible ambiguous owners still abstain and recycling visibility changes selects only the current identity', () => {
  const old = handleLink('probe_old'), current = handleLink('probe_current');
  const identity = element('div', [old, current], { 'data-testid': 'UserName' });
  assert.equal(identityHandle(asHtml(identity)), null);
  old.attrs['aria-hidden'] = 'true';
  assert.equal(identityHandle(asHtml(identity)), 'probe_current');
  delete old.attrs['aria-hidden']; current.attrs.hidden = '';
  assert.equal(identityHandle(asHtml(identity)), 'probe_old');
  assert.equal(identityHandle(asHtml(element('div', [element('span', ['@first']), element('span', ['@second'])], { 'data-testid': 'UserName' }))), null);
});

test('nested native controls and legacy widget text cannot become card owners', () => {
  const real = handleLink('probe_real');
  const card = element('button', [real,
    element('button', [handleLink('probe_wrong')]),
    element('div', [element('span', ['@probe_tooltip'])], { role: 'tooltip' }),
    element('span', [handleLink('probe_legacy')], { class: 'x-info-badge' }),
    element('div', [handleLink('OpenAI')], { 'data-testid': 'UserDescription' }),
  ], { 'data-testid': 'UserCell', role: 'button' });
  assert.equal(identityHandle(asHtml(card)), 'probe_real');
  const native = nativeCard();
  native.handleLink.attrs.hidden = '';
  native.header.insertBefore(element('button', [handleLink('fixture_devx')]), null);
  assert.equal(identityHandle(asHtml(native.card)), null, 'an avatar plus a control-help handle is not an owner header');
});

test('hidden nested identity markers do not suppress a visible outer identity or whole-card fallback', t => {
  const remnant = element('div', [handleLink('probe_wrong')], { 'data-testid': 'UserName', hidden: '' });
  const outer = element('div', [remnant, element('span', ['@probe_real'])], { 'data-testid': 'UserName' });
  const bio = element('div', ['Engineer at @OpenAI'], { 'data-testid': 'UserDescription' });
  const cardRemnant = element('div', [handleLink('probe_wrong')], { 'data-testid': 'UserName', 'aria-hidden': 'true' });
  const card = element('div', [cardRemnant, handleLink('probe_card')], { 'data-testid': 'UserCell' });
  identityDocument(t, element('section', [element('section', [outer, bio]), card]));
  const identities = collectIdentities();
  assert.deepEqual(identities.map(item => item.handle), ['probe_real', 'probe_card']);
  assert.equal(visibleBioOwner(asHtml(bio), identities)?.handle, 'probe_real');
});

test('display-name presentation ignores hidden first rows and hidden nested text', t => {
  nativeGlobals(t);
  const identity = element('div', [
    element('div', ['Wrong Recycled Name'], { dir: 'ltr', hidden: '' }),
    element('div', [element('span', ['Hidden Old Text'], {}, { display: 'none' }), element('span', ['Visible Person'])], { dir: 'ltr' }),
    handleLink('probe_real'),
  ], { 'data-testid': 'UserName' });
  assert.equal(ownerPresentation({ element: asHtml(identity), handle: 'probe_real', userCell: false }).displayName, 'Visible Person');
});

test('native identity markers inside nested card controls are not independently collected as owners', t => {
  const native = nativeCard();
  const controlMarker = element('div', [handleLink('probe_control')], { 'data-testid': 'UserName' });
  native.header.insertBefore(element('button', [controlMarker]), null);
  identityDocument(t, element('section', [native.card]));
  assert.equal(identityHandle(asHtml(controlMarker)), null);
  const identities = collectIdentities();
  assert.deepEqual(identities.map(item => item.handle), ['fixture_devx']);
  assert.equal(visibleBioOwner(asHtml(native.bio), identities)?.handle, 'fixture_devx');
});

test('a hidden or ambiguous local profile identity blocks lending its bio to a neighboring visible profile', t => {
  const hidden = element('div', [handleLink('probe_absent')], { 'data-testid': 'UserName', hidden: '' });
  const bio = element('div', ['Designer at @Figma'], { 'data-testid': 'UserDescription' });
  const local = element('section', [element('div', [hidden]), element('div', [bio])]);
  const neighbor = element('section', [element('div', [handleLink('probe_near')], { 'data-testid': 'UserName' })]);
  identityDocument(t, element('div', [local, neighbor]));
  const identities = collectIdentities();
  assert.deepEqual(identities.map(item => item.handle), ['probe_near']);
  assert.equal(visibleBioOwner(asHtml(bio), identities), null);
  delete hidden.attrs.hidden;
  hidden.insertBefore(handleLink('probe_ambiguous'), null);
  assert.equal(identityHandle(asHtml(hidden)), null);
  assert.equal(visibleBioOwner(asHtml(bio), collectIdentities()), null);
});

test('a valid native profile identity still binds through nested layout wrappers before any neighboring profile', t => {
  const owner = element('div', [handleLink('probe_local')], { 'data-testid': 'UserName' });
  const bio = element('div', ['Designer at @Figma'], { 'data-testid': 'UserDescription' });
  const local = element('section', [element('div', [owner]), element('div', [element('div', [bio])])]);
  const neighbor = element('section', [element('div', [handleLink('probe_near')], { 'data-testid': 'UserName' })]);
  identityDocument(t, element('div', [local, neighbor]));
  assert.equal(visibleBioOwner(asHtml(bio), collectIdentities())?.handle, 'probe_local');
});
