import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeProfilePayload } from '../src/passive/payload';
import { PASSIVE_LIMITS, readPublicData } from '../src/passive/profiles';
import { installPassive } from '../src/passive/relay';

const decode = (value: unknown) => decodeProfilePayload(JSON.stringify(value));
const profile = (handle = 'ada') => ({ handle, bio: 'Engineer at @OpenAI' });

test('relay decoder preserves projected public evidence, including empty bios and independent metadata lanes', () => {
  const projected = readPublicData([
    { __typename: 'User', core: { screen_name: 'ADA' }, profile_bio: { description: '' }, verification: { verified_type: 'Blue' } },
    { __typename: 'User', core: { screen_name: 'OpenAI' }, rest_id: '123', avatar: { image_url: 'https://pbs.twimg.com/profile_images/123/avatar.jpg' } },
    { __typename: 'User', core: { screen_name: 'elonmusk' }, rest_id: '44196397' },
  ]);
  assert.deepEqual(decode(projected), { ...projected, identities: projected.identities ?? [] });
  assert.deepEqual(decode({ identities: [{ handle: 'ELONMUSK', accountId: '44196397' }] }), {
    profiles: [], companies: [], identities: [{ handle: 'elonmusk', accountId: '44196397' }],
  });
});

test('relay decoder rejects noncanonical fields and malformed evidence atomically', () => {
  const invalid = [
    { profiles: [profile()], observedAt: Date.now() },
    { profiles: [{ ...profile(), affiliations: [{ companyId: 'openai' }] }] },
    { profiles: [{ ...profile(), observedAt: Date.now() }] },
    { profiles: [{ ...profile(), verifiedType: 'verified' }] },
    { profiles: [{ ...profile(), handle: '@ada' }] },
    { profiles: [{ ...profile(), bio: null }] },
    { profiles: [profile(), profile('ADA')] },
    { profiles: [profile()], companies: [{ handle: 'openai', avatarUrl: 'https://evil.invalid/avatar.png' }] },
    { profiles: [profile()], companies: [{ handle: 'openai', accountId: 123 }] },
    { profiles: [profile()], companies: [{ handle: 'openai' }] },
    { profiles: [profile()], identities: [{ handle: 'unrelated', accountId: '123' }] },
    { profiles: [profile()], identities: [{ handle: 'elonmusk', accountId: '44196397', bio: '' }] },
    { profiles: [profile()], identities: false },
    [], null, {}, { profiles: {} }, { profiles: [null] },
  ];
  for (const input of invalid) assert.equal(decode(input), undefined, JSON.stringify(input));
  for (const input of [null, {}, '{', 'null']) assert.equal(decodeProfilePayload(input), undefined);
});

test('relay consumer enforces the producer encoded-length, biography, per-lane and combined account budgets', () => {
  const full = Array.from({ length: PASSIVE_LIMITS.maxBatchProfiles }, (_, i) => profile(`a${i}`));
  assert.equal(decode({ profiles: full })?.profiles.length, 32);
  assert.equal(decode({ profiles: [...full, profile('extra')] }), undefined);
  assert.equal(decode({ profiles: full, companies: [{ handle: 'extra', accountId: '1' }] }), undefined);
  assert.ok(decode({ profiles: full, companies: [{ handle: 'a0', accountId: '1' }] }));
  assert.ok(decode({ profiles: [{ handle: 'a', bio: 'a'.repeat(PASSIVE_LIMITS.maxBioChars) }] }));
  assert.equal(decode({ profiles: [{ handle: 'a', bio: 'a'.repeat(PASSIVE_LIMITS.maxBioChars + 1) }] }), undefined);
  const large = JSON.stringify({ profiles: full.map(item => ({ ...item, bio: '\u0000'.repeat(4096) })) });
  assert.ok(large.length > PASSIVE_LIMITS.maxRelayChars);
  assert.equal(decodeProfilePayload(large), undefined);
});

test('well-formed page claims remain untrusted rather than falsely authenticated', () => {
  assert.deepEqual(decode({ profiles: [profile('invented')] })?.profiles, [profile('invented')]);
});

test('actual passive batching remains accepted at the consumer with escaped bios and all metadata lanes', async () => {
  const users = Array.from({ length: 100 }, (_, i) => ({ __typename: 'User',
    core: { screen_name: `author${i}` }, profile_bio: { description: '\u0000'.repeat(PASSIVE_LIMITS.maxBioChars) } }));
  const data = [...users,
    { __typename: 'User', core: { screen_name: 'OpenAI' }, rest_id: '123', avatar: { image_url: 'https://pbs.twimg.com/profile_images/123/avatar.jpg' } },
    { __typename: 'User', core: { screen_name: 'elonmusk' }, rest_id: '44196397' },
  ];
  class FakeResponse {
    status = 200; url = 'https://x.com/i/api/graphql/fixture/HomeTimeline';
    json() { return Promise.resolve(data); }
    text() { return Promise.resolve(JSON.stringify(data)); }
  }
  class FakeXHR extends EventTarget {}
  const scope = Object.assign(new EventTarget(), { Response: FakeResponse, XMLHttpRequest: FakeXHR, CustomEvent });
  const messages: unknown[] = [];
  scope.addEventListener('x-role:profiles', event => messages.push((event as CustomEvent).detail));
  const cleanup = installPassive(scope as unknown as Parameters<typeof installPassive>[0]);
  try {
    scope.dispatchEvent(new CustomEvent('x-role:enabled', { detail: '{"enabled":true}' }));
    await new FakeResponse().json(); await Promise.resolve();
    assert.ok(messages.length > 1);
    const decoded = messages.map(message => decodeProfilePayload(message));
    assert.ok(decoded.every(Boolean), 'every producer batch must be accepted without relaxing consumer bounds');
    assert.equal(decoded.flatMap(message => message!.profiles).length, 100);
    assert.equal(decoded.flatMap(message => message!.companies).length, 1);
    assert.equal(decoded.flatMap(message => message!.identities).length, 1);
  } finally { cleanup(); }
});
