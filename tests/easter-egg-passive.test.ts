import assert from 'node:assert/strict';
import test from 'node:test';
import { installPassive, PASSIVE_EVENTS, PASSIVE_LIMITS, readProfiles, readPublicData, type PublicData } from '../src/passive/relay';
import { TECHNOKING_ACCOUNT } from '../src/shared/easter-egg';

const candidate = (handle: unknown = 'ElonMusk', accountId: unknown = '44196397') => ({
  __typename: 'User', core: { screen_name: handle }, rest_id: accountId,
});
const expected = { handle: 'elonmusk', accountId: '44196397' };

test('curated identity projects exact public handle and numeric ID with no bio', () => {
  assert.deepEqual(readPublicData(candidate()), { profiles: [], companies: [], identities: [expected] });
  assert.deepEqual(readProfiles(candidate()), []);
  assert.deepEqual(readPublicData({ __typename: 'User', legacy: { screen_name: 'ElonMusk' }, rest_id: '44196397' }).identities, [expected]);
  assert.deepEqual(readPublicData({ ...candidate(), legacy: { screen_name: 'ELONMUSK' } }).identities, [expected]);
});

test('relevant mismatched handle/ID pairs relay for invalidation without capturing unrelated user IDs', () => {
  assert.deepEqual(readPublicData(candidate('elonmusk', '123')).identities, [{ handle: 'elonmusk', accountId: '123' }]);
  assert.deepEqual(readPublicData(candidate('RenamedUser')).identities, [{ handle: 'renameduser', accountId: '44196397' }]);
  const unrelated = { ...candidate('OtherUser', '123'), name: 'Elon Musk', profile_bio: { description: 'Technoking @Tesla' } };
  assert.deepEqual(readPublicData(unrelated), { profiles: [{ handle: 'otheruser', bio: 'Technoking @Tesla' }], companies: [] });
  assert.deepEqual(readPublicData(Array.from({ length: 600 }, (_, i) => candidate(`other${i}`, `${i}`))), { profiles: [], companies: [] });
});

test('missing, non-string and malformed IDs stay unknown; numeric account identity is never inferred from other fields', () => {
  for (const accountId of [undefined, null, 44196397, '', '44196397x', '-44196397', '4'.repeat(31), {}, ['44196397']]) {
    assert.equal(readPublicData({ ...candidate(), rest_id: accountId }).identities, undefined);
  }
  assert.equal(readPublicData({ __typename: 'User', core: { screen_name: 'elonmusk' }, id: '44196397',
    legacy: { id_str: '44196397' }, avatar: { image_url: 'https://pbs.twimg.com/profile_images/44196397/picture.jpg' } }).identities, undefined);
  assert.equal(readPublicData({ ...candidate(), __typename: 'Tweet' }).identities, undefined);
  for (const handle of ['', 'bad-handle', 'this_handle_is_too_long', null]) {
    assert.equal(readPublicData(candidate(handle)).identities, undefined);
  }
});

test('all present owner handles must agree; accessors are never invoked or treated as identity fields', () => {
  for (const screen_name of ['OtherUser', null, 'bad-handle']) {
    assert.equal(readPublicData({ ...candidate(), legacy: { screen_name } }).identities, undefined);
  }
  assert.equal(readPublicData({ ...candidate(), screen_name: 'OtherUser' }).identities, undefined);
  const accessor = (key: 'rest_id' | 'core' | 'legacy') => {
    const value = candidate();
    Object.defineProperty(value, key, { enumerable: true, get() { throw Error('identity accessor must not run'); } });
    return value;
  };
  for (const key of ['rest_id', 'core', 'legacy'] as const) assert.equal(readPublicData(accessor(key)).identities, undefined);
  const nameGetter = { ...candidate(), legacy: {} };
  Object.defineProperty(nameGetter.legacy, 'screen_name', { enumerable: true, get() { throw Error('name accessor must not run'); } });
  assert.equal(readPublicData(nameGetter).identities, undefined);
  const displayGetter = candidate();
  Object.defineProperty(displayGetter, 'name', { enumerable: true, get() { throw Error('display name is irrelevant'); } });
  assert.deepEqual(readPublicData(displayGetter).identities, [expected]);
});

test('identity shares the bounded walk and 500-account budget, with later same-handle replacements preserved', () => {
  assert.deepEqual(readPublicData([candidate(), candidate('elonmusk', '123')]).identities, [{ handle: 'elonmusk', accountId: '123' }]);
  const many = Array.from({ length: PASSIVE_LIMITS.maxProfiles + 50 }, (_, i) => candidate(`renamed${i}`));
  assert.equal(readPublicData(many).identities?.length, PASSIVE_LIMITS.maxProfiles);
  const bios = Array.from({ length: PASSIVE_LIMITS.maxProfiles }, (_, i) => ({ ...candidate(`person${i}`, `${i}`), profile_bio: { description: 'Bio' } }));
  const atLimit = readPublicData([...bios.slice(0, -1), candidate()]);
  assert.equal(atLimit.profiles.length + (atLimit.identities?.length ?? 0), PASSIVE_LIMITS.maxProfiles);
  assert.equal(readPublicData([...bios, candidate()]).identities, undefined);
  assert.equal(readPublicData({ huge: 'x'.repeat(PASSIVE_LIMITS.maxResponseChars + 1), user: candidate() }).identities, undefined);
  const cyclic: Record<string, unknown> = { user: candidate() }; cyclic.self = cyclic;
  assert.deepEqual(readPublicData(cyclic).identities, [expected]);
});

function realm() {
  class FakeResponse {
    status = 200;
    url = 'https://x.com/i/api/graphql/abc/UserByScreenName';
    result: Promise<unknown>;
    constructor(body: unknown) { this.result = Promise.resolve(body); }
    json() { return this.result; }
  }
  class FakeXHR extends EventTarget {
    readyState = 4; status = 200; responseType = 'json';
    responseURL = 'https://x.com/i/api/graphql/abc/HomeTimeline';
    constructor(readonly body: unknown) { super(); }
    get response() { return this.body; }
  }
  const scope = Object.assign(new EventTarget(), { Response: FakeResponse, XMLHttpRequest: FakeXHR, CustomEvent });
  const batches: Partial<PublicData>[] = [], details: string[] = [];
  scope.addEventListener(PASSIVE_EVENTS.profiles, event => {
    const detail = (event as CustomEvent<string>).detail; details.push(detail); batches.push(JSON.parse(detail));
  });
  const enabled = (value: boolean) => scope.dispatchEvent(new CustomEvent(PASSIVE_EVENTS.enabled, { detail: JSON.stringify({ enabled: value }) }));
  const cleanup = installPassive(scope as unknown as Parameters<typeof installPassive>[0]);
  const send = async (body: unknown) => { new FakeResponse(body).json(); await Promise.resolve(); await Promise.resolve(); };
  return { scope, Response: FakeResponse, XHR: FakeXHR, enabled, send, cleanup, batches, details };
}

test('identity-only Response and XHR observations relay bounded pairs and omit other fields', async () => {
  const env = realm();
  try {
    env.enabled(true); await env.send(candidate());
    assert.deepEqual(env.batches, [{ profiles: [], identities: [expected] }]);
    const xhr = new env.XHR(candidate('elonmusk', '123'));
    assert.equal(xhr.response, xhr.body);
    assert.deepEqual(env.batches.at(-1), { profiles: [], identities: [{ handle: 'elonmusk', accountId: '123' }] });
    await env.send(candidate('Unrelated', '123')); assert.equal(env.batches.length, 2);
    assert.ok(env.details.every(detail => !detail.includes('rest_id') && !detail.includes('__typename')));
  } finally { env.cleanup(); }
});

test('changed numeric ID relays despite unchanged bio and avatar; repeated identity pairs deduplicate', async () => {
  const env = realm();
  try {
    env.enabled(true);
    const body = (id: string) => ({ ...candidate('elonmusk', id), profile_bio: { description: 'Unchanged bio' },
      avatar: { image_url: 'https://pbs.twimg.com/profile_images/123/photo.jpg' } });
    await env.send(body(TECHNOKING_ACCOUNT.accountId)); await env.send(body(TECHNOKING_ACCOUNT.accountId));
    assert.equal(env.batches.length, 1);
    await env.send(body('123'));
    assert.deepEqual(env.batches[1], { profiles: [], identities: [{ handle: 'elonmusk', accountId: '123' }] });
    await env.send(candidate('RenamedUser'));
    assert.deepEqual(env.batches[2], { profiles: [], identities: [{ handle: 'renameduser', accountId: '44196397' }] });
  } finally { env.cleanup(); }
});

test('Pause and Clear false/true fence pending identity reads and allow fresh identical reobservation', async () => {
  const env = realm();
  try {
    await env.send(candidate()); assert.equal(env.batches.length, 0);
    env.enabled(true); await env.send(candidate());
    let finish!: (value: unknown) => void;
    const response = new env.Response(null); response.result = new Promise(resolve => { finish = resolve; }); response.json();
    env.enabled(false); await env.send(candidate('elonmusk', '123')); env.enabled(true);
    finish(candidate('elonmusk', '123')); await Promise.resolve(); await Promise.resolve();
    assert.equal(env.batches.length, 1);
    await env.send(candidate()); assert.equal(env.batches.length, 2);
    assert.deepEqual(env.batches.at(-1), { profiles: [], identities: [expected] });
  } finally { env.cleanup(); }
});

test('all three lanes share 32-account and encoded-length relay limits; pause cancels later batches', async () => {
  const env = realm();
  try {
    const users = Array.from({ length: 80 }, (_, i) => ({ ...candidate(`org${i}`),
      profile_bio: { description: '\u0000'.repeat(PASSIVE_LIMITS.maxBioChars) }, verification: { verified_type: 'Business' },
      avatar: { image_url: 'https://pbs.twimg.com/profile_images/123/photo.jpg' } }));
    env.enabled(true); await env.send(users);
    assert.equal(env.batches.flatMap(batch => batch.identities ?? []).length, 80);
    for (let i = 0; i < env.batches.length; i++) {
      const batch = env.batches[i];
      assert.ok(new Set([...(batch.profiles ?? []), ...(batch.companies ?? []), ...(batch.identities ?? [])].map(item => item.handle)).size <= PASSIVE_LIMITS.maxBatchProfiles);
      assert.ok(env.details[i].length <= PASSIVE_LIMITS.maxRelayChars);
    }
    env.enabled(false); env.enabled(true); const prior = env.batches.length;
    env.scope.addEventListener(PASSIVE_EVENTS.profiles, () => env.enabled(false), { once: true });
    await env.send(users); assert.equal(env.batches.length, prior + 1);
  } finally { env.cleanup(); }
});


test('same-payload conflicting candidate identities deterministically beat exact pairs in either order', () => {
  for (const mismatch of [candidate('elonmusk', '123'), candidate('RenamedUser')]) {
    const projected = { handle: mismatch.core.screen_name.toString().toLowerCase(), accountId: mismatch.rest_id };
    for (const body of [[mismatch, candidate()], [candidate(), mismatch]]) {
      assert.deepEqual(readPublicData(body).identities, [projected]);
    }
  }
  const conflicts = [candidate('elonmusk', '456'), candidate('elonmusk', '123'), candidate()];
  assert.deepEqual(readPublicData(conflicts).identities, [{ handle: 'elonmusk', accountId: '123' }]);
  assert.deepEqual(readPublicData([...conflicts].reverse()).identities, [{ handle: 'elonmusk', accountId: '123' }]);
});

test('relay cannot collapse conflicting payload identities into an exact pair, in either order', async () => {
  for (const mismatch of [candidate('elonmusk', '123'), candidate('RenamedUser')]) {
    for (const body of [[mismatch, candidate()], [candidate(), mismatch]]) {
      const env = realm();
      try {
        env.enabled(true);
        await env.send(candidate());
        await env.send(body);
        const identity = { handle: mismatch.core.screen_name.toString().toLowerCase(), accountId: mismatch.rest_id };
        assert.deepEqual(env.batches.at(-1), { profiles: [], identities: [identity] });
        assert.equal(env.batches.length, 2);
        await env.send([...body].reverse());
        assert.equal(env.batches.length, 2, 'the equivalent conflicting response deduplicates in reverse order');
      } finally { env.cleanup(); }
    }
  }
});
