import assert from 'node:assert/strict';
import test from 'node:test';
import { installPassive, PASSIVE_EVENTS, PASSIVE_LIMITS, readProfiles, readPublicData } from '../src/passive/relay';
import { COMPANY_AVATAR_CANDIDATES_EVENT, MAX_COMPANY_AVATARS } from '../src/shared/company-avatar';
import type { PublicData } from '../src/passive/profiles';

const first = 'https://pbs.twimg.com/profile_images/123/company_normal.png';
const second = 'https://pbs.twimg.com/profile_images/456/company_bigger.jpg';
const user = (name = 'OpenAI', image: unknown = first, type?: string) => ({
  __typename: 'User', rest_id: '123', core: { screen_name: name }, avatar: { image_url: image },
  ...(type ? { verification: { verified_type: type } } : {}),
});

test('company projection reads exact modern and matching legacy owners without needing bios', () => {
  assert.deepEqual(readPublicData(user()), { profiles: [], companies: [{ handle: 'openai', accountId: '123', avatarUrl: first }] });
  assert.deepEqual(readPublicData({ __typename: 'User', core: { screen_name: 'OpenAI' }, legacy: {
    screen_name: 'OPENAI', profile_image_url_https: first,
  } }).companies, [{ handle: 'openai', avatarUrl: first }]);
  assert.deepEqual(readPublicData({ __typename: 'User', legacy: { screen_name: 'Figma', profile_image_url_https: first } }).companies,
    [{ handle: 'figma', avatarUrl: first }]);
  const withBio = { ...user(), profile_bio: { description: 'Public company bio' } };
  assert.deepEqual(readProfiles(withBio), [{ handle: 'openai', bio: 'Public company bio' }]);
});

test('employee photos, company display names, product handles and boolean checkmarks never establish a company avatar', () => {
  for (const name of ['Employee', 'OpenAI_team', 'ChatGPT']) {
    assert.deepEqual(readPublicData({ ...user(name), name: 'OpenAI', is_blue_verified: true,
      profile_bio: { description: 'Engineer at @OpenAI' }, legacy: { verified_type: 'Business' } }).companies, []);
  }
  assert.deepEqual(readPublicData(user('UnlistedOrg', first, 'Business')).companies,
    [{ handle: 'unlistedorg', verifiedType: 'business', accountId: '123', avatarUrl: first }]);
  for (const type of ['Blue', 'Government']) {
    assert.deepEqual(readPublicData(user('Employee', first, type)).companies,
      [{ handle: 'employee', verifiedType: type.toLowerCase(), accountId: '123' }]);
  }
  assert.deepEqual(readPublicData({ ...user(), __typename: 'Tweet' }).companies, []);
});

test('conflicting or malformed identities abstain and never borrow adjacent owner fields', () => {
  for (const mismatch of ['Figma', '', 'bad-handle', null]) {
    assert.deepEqual(readPublicData({ ...user(), legacy: { screen_name: mismatch, profile_image_url_https: second } }).companies, []);
  }
  assert.deepEqual(readPublicData({ ...user(), screen_name: 'Figma' }).companies, []);
  assert.deepEqual(readPublicData({ __typename: 'User', core: { screen_name: 'OpenAI' }, unrelated: { avatar: { image_url: first } } }).companies, []);
  assert.deepEqual(readPublicData({ __typename: 'User', core: { screen_name: 'Employee' },
    legacy: { screen_name: 'OpenAI', profile_image_url_https: first }, verification: { verified_type: 'Business' } }).companies, []);
});

test('avatars accept only static HTTPS X profile images; malformed modern fields cannot expose stale legacy images', () => {
  for (const image of [
    'http://pbs.twimg.com/profile_images/123/photo.jpg', 'https://pbs.twimg.com.evil.test/profile_images/123/photo.jpg',
    'https://user:secret@pbs.twimg.com/profile_images/123/photo.jpg', 'https://pbs.twimg.com:444/profile_images/123/photo.jpg',
    'https://pbs.twimg.com/profile_images/no-id/photo.jpg', 'https://pbs.twimg.com/profile_images/123/photo.svg',
    'https://pbs.twimg.com/profile_images/123/photo.jpg?token=secret', 'https://pbs.twimg.com/profile_images/123/photo.jpg#fragment',
    'https://pbs.twimg.com/media/photo.jpg', 'data:image/png;base64,abc', 'javascript:alert(1)',
    12, {}, false, 'x'.repeat(2048),
  ]) {
    const observed = readPublicData({ ...user('OpenAI', image), legacy: { screen_name: 'OpenAI', profile_image_url_https: second } });
    assert.equal(observed.companies[0]?.avatarUrl, undefined, String(image));
  }
  for (const id of ['not-numeric', 123, '-1', '9'.repeat(31), null]) {
    assert.equal(readPublicData({ ...user(), rest_id: id }).companies[0]?.accountId, undefined);
  }
});

test('missing image stays unknown, explicit null clears, and duplicate representations preserve only same-account data', () => {
  const missing = { __typename: 'User', core: { screen_name: 'OpenAI' }, rest_id: '123' };
  assert.deepEqual(readPublicData(missing).companies, [{ handle: 'openai', accountId: '123' }]);
  assert.equal(readPublicData([user(), missing]).companies[0]?.avatarUrl, first);
  assert.equal(readPublicData([user(), user('OpenAI', null)]).companies[0]?.avatarUrl, null);
  assert.equal(readPublicData({ __typename: 'User', legacy: { screen_name: 'OpenAI', profile_image_url_https: null } }).companies[0]?.avatarUrl, null);
  assert.equal(readPublicData([user(), { ...missing, rest_id: '456' }]).companies[0]?.avatarUrl, undefined);
  assert.equal(readPublicData([user('UnlistedOrg', first, 'Business'), user('UnlistedOrg', second, 'Blue')]).companies[0]?.avatarUrl, undefined);
  let invoked = false;
  const guarded = { ...user(), avatar: {} };
  Object.defineProperty(guarded.avatar, 'image_url', { get() { invoked = true; throw Error('accessor'); }, enumerable: true });
  assert.equal(readPublicData(guarded).companies[0]?.avatarUrl, undefined);
  assert.equal(invoked, false);
});

test('company-only traversal shares account, breadth, character, cycle and entry budgets', () => {
  const many = Array.from({ length: PASSIVE_LIMITS.maxProfiles * 2 }, (_, i) => user(`org${i}`, first, 'Business'));
  assert.equal(readPublicData(many).companies.length, PASSIVE_LIMITS.maxProfiles);
  const mixed = readPublicData(many.map(value => ({ ...value, profile_bio: { description: 'Bio' } })));
  assert.equal(new Set([...mixed.profiles, ...mixed.companies].map(value => value.handle)).size, PASSIVE_LIMITS.maxProfiles);
  const cyclic: Record<string, unknown> = { company: user() }; cyclic.self = cyclic;
  assert.equal(readPublicData(cyclic).companies.length, 1);
  assert.deepEqual(readPublicData({ huge: 'x'.repeat(PASSIVE_LIMITS.maxResponseChars + 1), company: user() }).companies, []);
  let deep: unknown = user();
  for (let i = 0; i < PASSIVE_LIMITS.maxWalkEntries; i++) deep = { next: deep };
  assert.deepEqual(readPublicData(deep).companies, []);
});

function relayRealm() {
  class FakeResponse {
    status = 200;
    url = 'https://x.com/i/api/graphql/abc/UserByScreenName';
    result: Promise<unknown>;
    constructor(value: unknown) { this.result = Promise.resolve(value); }
    json() { return this.result; }
  }
  class FakeXHR extends EventTarget {}
  const scope = Object.assign(new EventTarget(), { Response: FakeResponse, XMLHttpRequest: FakeXHR, CustomEvent });
  const batches: PublicData[] = [], details: string[] = [];
  scope.addEventListener(PASSIVE_EVENTS.profiles, event => {
    const text = (event as CustomEvent<string>).detail;
    details.push(text); const data = JSON.parse(text); batches.push({ companies: [], ...data });
  });
  const enabled = (value: boolean) => scope.dispatchEvent(new CustomEvent(PASSIVE_EVENTS.enabled, { detail: JSON.stringify({ enabled: value }) }));
  const cleanup = installPassive(scope as unknown as Parameters<typeof installPassive>[0]);
  const send = async (value: unknown) => { new FakeResponse(value).json(); await Promise.resolve(); await Promise.resolve(); };
  return { scope, Response: FakeResponse, enabled, cleanup, send, batches, details };
}

test('company-only relays survive missing bios and deduplicate by avatar, numeric identity and classification', async () => {
  const env = relayRealm();
  try {
    env.enabled(true);
    await env.send(user()); await env.send(user());
    await env.send(user('OpenAI', second));
    await env.send({ ...user('OpenAI', second), rest_id: '456' });
    await env.send(user('OpenAI', null));
    assert.deepEqual(env.batches.map(batch => batch.companies[0]?.avatarUrl), [first, second, second, null]);
    assert.ok(env.batches.every(batch => batch.profiles.length === 0));
    const employee = (type: string) => ({ ...user('Employer', first, type), profile_bio: { description: 'Unchanged bio' } });
    await env.send(employee('Business')); await env.send(employee('Blue')); await env.send(employee('Blue'));
    assert.deepEqual(env.batches.slice(-2).map(batch => batch.companies[0]?.verifiedType), ['business', 'blue']);
    assert.equal(env.batches.at(-1)?.companies[0]?.avatarUrl, undefined);
  } finally { env.cleanup(); }
});

test('same-bio avatar updates relay independently, pause/reset fences pending reads and clears avatar dedup', async () => {
  const env = relayRealm();
  try {
    const body = (image: string) => ({ ...user('OpenAI', image), profile_bio: { description: 'Unchanged bio' } });
    await env.send(body(first)); assert.equal(env.batches.length, 0);
    env.enabled(true); await env.send(body(first)); await env.send(body(second));
    assert.equal(env.batches[0].profiles.length, 1);
    assert.equal(env.batches[1].profiles.length, 0);
    assert.equal(env.batches[1].companies[0].avatarUrl, second);
    let finish!: (value: unknown) => void;
    const pending = new env.Response(null); pending.result = new Promise(resolve => { finish = resolve; }); pending.json();
    env.enabled(false); await env.send(body(first)); env.enabled(true); finish(body(first));
    await Promise.resolve(); await Promise.resolve(); assert.equal(env.batches.length, 2);
    await env.send(body(second)); assert.equal(env.batches.length, 3);
  } finally { env.cleanup(); }
});

test('company batches stay within account and encoded-length budgets; disabling cancels remaining batches', async () => {
  const env = relayRealm();
  try {
    env.enabled(true);
    const users = Array.from({ length: 80 }, (_, i) => ({ ...user(`org${i}`, first, 'Business'),
      profile_bio: { description: '\u0000'.repeat(PASSIVE_LIMITS.maxBioChars) } }));
    await env.send(users);
    assert.equal(env.batches.flatMap(batch => batch.companies).length, 80);
    assert.ok(env.batches.every((batch, index) => new Set([...batch.profiles, ...batch.companies].map(item => item.handle)).size <= PASSIVE_LIMITS.maxBatchProfiles && env.details[index].length <= PASSIVE_LIMITS.maxRelayChars));
    env.enabled(false); env.enabled(true);
    const prior = env.batches.length;
    env.scope.addEventListener(PASSIVE_EVENTS.profiles, () => env.enabled(false), { once: true });
    await env.send(users); assert.equal(env.batches.length, prior + 1);
  } finally { env.cleanup(); }
});

test('company dedup is bounded by accounts and identical avatars refresh after the dedup interval', async () => {
  const env = relayRealm();
  const nativeNow = Date.now;
  try {
    env.enabled(true); await env.send(user());
    await env.send(Array.from({ length: PASSIVE_LIMITS.maxDedupEntries }, (_, i) => user(`org${i}`, first, 'Business')));
    const before = env.batches.length;
    await env.send(user()); assert.equal(env.batches.length, before + 1, 'evicted account may be observed again');
    await env.send(user()); assert.equal(env.batches.length, before + 1, 'unchanged fresh avatar deduplicates');
    Date.now = () => nativeNow() + PASSIVE_LIMITS.dedupMs + 1;
    await env.send(user()); assert.equal(env.batches.length, before + 2, 'same avatar refreshes only after dedup expires');
  } finally { Date.now = nativeNow; env.cleanup(); }
});

test('unclassified identities cross the relay only for cached candidate handles, without avatars or a retained dedup record', async () => {
  const env = relayRealm();
  try {
    const sendCandidates = (value: unknown) => env.scope.dispatchEvent(new CustomEvent(COMPANY_AVATAR_CANDIDATES_EVENT, { detail: JSON.stringify(value) }));
    env.enabled(true);
    const candidate = { ...user('Helio', second), rest_id: '456' };
    const ordinary = { ...user('Ordinary', second), rest_id: '777' };
    await env.send([candidate, ordinary]);
    assert.deepEqual(env.batches, []);
    sendCandidates(['helio']);
    await env.send([candidate, ordinary]);
    assert.deepEqual(env.batches[0].companies, [{ handle: 'helio', accountId: '456' }]);
    await env.send(candidate);
    assert.equal(env.batches.length, 2, 'numeric comparison evidence is not retained in the producer dedup cache');
    await env.send({ ...candidate, rest_id: 'bad' });
    await env.send({ ...candidate, legacy: { screen_name: 'Other' } });
    assert.equal(env.batches.length, 2);
    env.enabled(false); env.enabled(true);
    await env.send(candidate);
    assert.equal(env.batches.length, 2, 'pause clears candidate scope');
    sendCandidates(['helio', ...Array.from({ length: MAX_COMPANY_AVATARS }, (_, i) => `fake${i}`)]);
    await env.send(candidate);
    assert.equal(env.batches.length, 2);
  } finally { env.cleanup(); }
});
