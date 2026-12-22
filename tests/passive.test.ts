import assert from 'node:assert/strict';
import test from 'node:test';
import { installPassive, isGraphqlResponseUrl, PASSIVE_EVENTS, PASSIVE_LIMITS, readProfiles } from '../src/passive/relay';

const url = 'https://x.com/i/api/graphql/abc/HomeTimeline';
const publicUrl = 'https://api.x.com/graphql/demo-query_123/UserByScreenName';
const modern = (screen_name: string, description: unknown = 'Engineer at OpenAI') => ({
  __typename: 'User', core: { screen_name }, profile_bio: { description },
});

test('projects explicit modern and both legacy User shapes into only handle and full bio', () => {
  const profiles = readProfiles({ results: [
    { ...modern('Modern'), followers: 100, secret: 'omit', profile_bio: { description: 'Full\npublic bio' } },
    { __typename: 'User', legacy: { screen_name: 'Legacy', description: 'Designer at Figma' } },
    { __typename: 'User', screen_name: 'OldUser', description: '' },
  ] });
  assert.deepEqual(profiles.sort((a, b) => a.handle.localeCompare(b.handle)), [
    { handle: 'legacy', bio: 'Designer at Figma' },
    { handle: 'modern', bio: 'Full\npublic bio' },
    { handle: 'olduser', bio: '' },
  ]);
});

test('requires explicit User identity and a present string bio; empty is observed', () => {
  assert.deepEqual(readProfiles([
    { core: { screen_name: 'NoType' }, profile_bio: { description: 'Engineer at OpenAI' } },
    { __typename: 'Tweet', screen_name: 'Tweet', description: 'Engineer at OpenAI' },
    { __typename: 'User', core: { screen_name: 'Missing' } },
    modern('Null', null), modern('Number', 7), modern('Array', []),
    modern('bad-handle'), modern('way_too_long_handle'), modern(''),
  ]), []);
  assert.deepEqual(readProfiles(modern('Empty', '')), [{ handle: 'empty', bio: '' }]);
});

test('projects only explicit normalized public checkmark types; booleans and absent metadata never imply Business', () => {
  for (const [raw, expected] of [[' Business ', 'business'], ['GOVERNMENT', 'government'], ['Blue', 'blue']] as const) {
    assert.deepEqual(readProfiles({ ...modern('Actor'), is_blue_verified: true, verification: { verified: true, verified_type: raw } }),
      [{ handle: 'actor', bio: 'Engineer at OpenAI', verifiedType: expected }]);
  }
  for (const raw of [undefined, null, true, 42, {}, ['Business'], 'organization', 'person', 'x'.repeat(100_000)]) {
    const user = { ...modern('Actor'), is_blue_verified: true, verification: { verified: true, verified_type: raw }, legacy: { verified_type: 'Business' } };
    assert.deepEqual(readProfiles(user), [{ handle: 'actor', bio: 'Engineer at OpenAI' }]);
  }
  const accessor = { ...modern('Actor'), verification: {} };
  Object.defineProperty(accessor.verification, 'verified_type', { enumerable: true, get() { throw Error('must not invoke'); } });
  assert.deepEqual(readProfiles(accessor), [{ handle: 'actor', bio: 'Engineer at OpenAI' }]);
  assert.deepEqual(readProfiles({ __typename: 'User', core: { screen_name: 'Actor' }, verification: { verified_type: 'Business' } }), [], 'metadata-only Users remain outside the bio projection contract');
});

test('repeated supported User representations preserve observed classification while explicit replacements win', () => {
  const classified = { ...modern('Actor'), verification: { verified_type: 'Business' } };
  assert.deepEqual(readProfiles([classified, modern('Actor')]), [{ handle: 'actor', bio: 'Engineer at OpenAI', verifiedType: 'business' }]);
  assert.deepEqual(readProfiles([classified, { ...modern('Actor'), verification: { verified_type: 'Blue' } }]), [{ handle: 'actor', bio: 'Engineer at OpenAI', verifiedType: 'blue' }]);
  assert.deepEqual(readProfiles({ __typename: 'User', legacy: { screen_name: 'OldActor', description: 'OpenAI' }, verification: { verified_type: 'Business' } }), [{ handle: 'oldactor', bio: 'OpenAI', verifiedType: 'business' }]);
});

test('modern known empty takes priority, missing modern can use matching legacy, mismatched identity abstains', () => {
  assert.deepEqual(readProfiles({ ...modern('Same', ''), legacy: { screen_name: 'Same', description: 'Old bio' } }),
    [{ handle: 'same', bio: '' }]);
  assert.deepEqual(readProfiles({ __typename: 'User', core: { screen_name: 'Same' }, legacy: {
    screen_name: 'SAME', description: 'Known legacy bio',
  } }), [{ handle: 'same', bio: 'Known legacy bio' }]);
  assert.deepEqual(readProfiles({ __typename: 'User', core: { screen_name: 'PersonA' }, legacy: {
    screen_name: 'PersonB', description: 'Do not mix identities',
  } }), []);
  assert.deepEqual(readProfiles({ __typename: 'User', core: { screen_name: 'Transitional' }, legacy: {
    description: 'Engineer at OpenAI',
  } }), [{ handle: 'transitional', bio: 'Engineer at OpenAI' }]);
});

test('deduplicates repeated representations without missing bios overwriting known bios', () => {
  const known = modern('Repeated', 'Engineer at OpenAI');
  const missing = { __typename: 'User', core: { screen_name: 'Repeated' } };
  assert.deepEqual(readProfiles([known, missing, known]), [{ handle: 'repeated', bio: 'Engineer at OpenAI' }]);
  assert.deepEqual(readProfiles([missing, known]), [{ handle: 'repeated', bio: 'Engineer at OpenAI' }]);
});

test('never truncates oversized bios or falls back to stale legacy data', () => {
  const bio = 'a'.repeat(PASSIVE_LIMITS.maxBioChars) + ' former employee';
  assert.deepEqual(readProfiles({ ...modern('Oversize', bio), legacy: {
    screen_name: 'Oversize', description: 'Engineer at OpenAI',
  } }), []);
  const complete = 'a'.repeat(PASSIVE_LIMITS.maxBioChars);
  assert.equal(readProfiles(modern('AtLimit', complete))[0]?.bio, complete);
});

test('bounds width, depth, strings and profile count; cycles/accessors cannot explode the walk', () => {
  const root: Record<string, unknown> = { user: modern('Cyclic') };
  root.self = root;
  Object.defineProperty(root, 'hostGetter', { enumerable: true, get() { throw new Error('must not read'); } });
  assert.deepEqual(readProfiles(root), [{ handle: 'cyclic', bio: 'Engineer at OpenAI' }]);
  let nested: unknown = modern('TooDeep');
  for (let i = 0; i < PASSIVE_LIMITS.maxWalkEntries; i++) nested = { next: nested };
  assert.deepEqual(readProfiles(nested), []);
  const wide = Array.from({ length: PASSIVE_LIMITS.maxProfiles * 2 }, (_, i) => modern(`u${i}`));
  assert.equal(readProfiles(wide).length, PASSIVE_LIMITS.maxProfiles);
  assert.deepEqual(readProfiles({ huge: 'x'.repeat(PASSIVE_LIMITS.maxResponseChars + 1), user: modern('Beyond') }), []);
  assert.deepEqual(readProfiles(new Proxy({}, { ownKeys() { throw Error('hostile'); } })), []);
});

test('HomeTimeline author lanes survive broad media and quoted-tweet subtrees across cursor pages', () => {
  const page = (offset: number) => ({ data: { home: { home_timeline_urt: { instructions: [{
    type: 'TimelineAddEntries', entries: Array.from({ length: 40 }, (_, index) => ({
      entryId: `tweet-${offset + index}`, content: { itemContent: { tweet_results: { result: {
        __typename: 'Tweet', core: { user_results: { result: index % 2 ? modern(`author${offset + index}`) : {
          __typename: 'User', legacy: { screen_name: `author${offset + index}`, description: 'Engineer at OpenAI' },
        } } },
        legacy: { full_text: 'Already loaded public tweet', entities: {
          urls: Array.from({ length: 150 }, (_, n) => ({ expanded_url: `https://example.test/${n}`, indices: [0, 10] })),
        } },
      } } } },
    })) }, { type: 'TimelineTerminateTimeline', cursor: 'Bottom' }] } } } });
  for (const offset of [0, 40]) {
    const profiles = readProfiles(page(offset));
    assert.equal(profiles.length, 40);
    assert.equal(profiles.some(profile => profile.handle === `author${offset}`), true);
    assert.equal(profiles.some(profile => profile.handle === `author${offset + 39}`), true);
  }
});

test('explicit conflicting User handle lanes cannot attach another author’s bio or classification', () => {
  const biography = modern('CurrentAuthor', 'Engineer at OpenAI');
  assert.deepEqual(readProfiles({ ...biography, legacy: { screen_name: 'DifferentAuthor' } }), []);
  assert.deepEqual(readProfiles({ ...biography, screen_name: 'DifferentAuthor' }), []);
  assert.deepEqual(readProfiles({ ...biography, legacy: { screen_name: 'invalid-handle' } }), []);
  const currentLegacy = { ...biography, profile_bio: null, legacy: { screen_name: 'CURRENTAUTHOR', description: 'Designer at Figma' } };
  assert.deepEqual(readProfiles(currentLegacy), [{ handle: 'currentauthor', bio: 'Designer at Figma' }]);
  assert.deepEqual(readProfiles({ ...biography, legacy: { screen_name: 'CURRENTAUTHOR' } }),
    [{ handle: 'currentauthor', bio: 'Engineer at OpenAI' }]);
});

test('conflicting numeric identities for one handle cannot contribute mixed bio evidence from one payload', () => {
  const old = { ...modern('ReusedHandle', 'Engineer at OpenAI'), rest_id: '105', verification: { verified_type: 'Business' } };
  const alternate = { ...modern('ReusedHandle', 'Designer at Figma'), rest_id: '106' };
  const noId = modern('ReusedHandle', 'Founder of Arbor Works');
  const other = modern('Independent', 'Engineer at OpenAI');
  const common = [{ handle: 'independent', bio: 'Engineer at OpenAI' }];
  assert.deepEqual(readProfiles([old, alternate, noId, other]), common);
  assert.deepEqual(readProfiles([alternate, old, noId, other]), common);
  assert.deepEqual(readProfiles([old, noId, alternate, other]), common);
  assert.deepEqual(readProfiles([old, { ...alternate, rest_id: '105' }]), [
    { handle: 'reusedhandle', bio: 'Designer at Figma', verifiedType: 'business' },
  ]);
});

test('filters exact X GraphQL response origins and paths', () => {
  assert.equal(isGraphqlResponseUrl(url), true);
  assert.equal(isGraphqlResponseUrl('https://www.x.com/i/api/graphql/hash/UserByScreenName?variables={}'), true);
  for (const operation of ['HomeTimeline', 'HomeLatestTimeline', 'UserTweets', 'UserTweetsAndReplies', 'UserMedia', 'TweetDetail', 'SearchTimeline']) {
    assert.equal(isGraphqlResponseUrl(`https://x.com/i/api/graphql/fixture-id_1/${operation}`), true);
  }
  for (const path of [
    'abc', 'abc/HomeTimeline/extra', 'abc/hometimeline', '%2F/HomeTimeline',
    'abc/DirectMessagesInbox', 'abc/DmInboxQuery', 'abc/Bookmarks', 'abc/NotificationsTimeline',
    'abc/AccountSettings', 'abc/AboutAccountQuery', 'abc/CreateTweet',
  ]) assert.equal(isGraphqlResponseUrl(`https://x.com/i/api/graphql/${path}`), false);
  for (const name of ['UserByScreenName', 'UserByRestId', 'UserTweets', 'TweetResultByRestId']) {
    assert.equal(isGraphqlResponseUrl(`https://api.x.com/graphql/abc/${name}?variables={}`), true);
  }
  for (const invalid of [
    `${publicUrl}/extra`, `${publicUrl}#fragment`, publicUrl.replace('://', '://login@'),
    publicUrl.replace('api.x.com', 'api.x.com.example.test'), publicUrl.replace('api.x.com', 'api.x.com:444'),
    publicUrl.replace('https:', 'http:'), publicUrl.replace('/graphql/', '/i/api/graphql/'),
    'https://api.x.com/graphql/UserByScreenName', 'https://api.x.com/graphql/%2F/UserByScreenName',
    ...['HomeTimeline', 'AboutAccountQuery', 'SearchTimeline', 'DmInboxQuery', 'Bookmarks', 'CreateTweet', 'userbyscreenname']
      .map(name => `https://api.x.com/graphql/abc/${name}`),
    'https://x.com.evil.test/i/api/graphql/abc/HomeTimeline', 'https://other.test/i/api/graphql/a',
    'http://x.com/i/api/graphql/a', 'https://x.com/i/api/1.1/account/settings.json',
    'https://x.com/i/api/graphql/', '/i/api/graphql/a', null,
  ]) assert.equal(isGraphqlResponseUrl(invalid), false);
});

/** A fresh fake realm makes every hook test independent without global mutation. */
function realm() {
  const events = new EventTarget();
  class FakeResponse {
    status = 200;
    url = url;
    result: Promise<unknown>;
    nativeCalls = 0;
    nativeFailure?: Error;
    constructor(body: unknown) { this.result = Promise.resolve(body); }
    json() {
      this.nativeCalls++;
      if (this.nativeFailure) throw this.nativeFailure;
      return this.result;
    }
    text() {
      this.nativeCalls++;
      if (this.nativeFailure) throw this.nativeFailure;
      return this.result;
    }
  }
  class FakeXHR extends EventTarget {
    readyState = 4;
    status = 200;
    responseURL = url;
    responseType = '';
    value: unknown;
    nativeCalls = 0;
    nativeFailure?: Error;
    openFailure?: Error;
    sendFailure?: Error;
    openResult = { native: 'open' };
    sendResult = { native: 'send' };
    openArgs?: unknown[];
    sendArgs?: unknown[];
    syncFinish?: () => void;
    listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    constructor(body: unknown) { super(); this.value = body; }
    open(...args: unknown[]) {
      this.openArgs = args;
      if (this.openFailure) throw this.openFailure;
      this.readyState = 1;
      this.status = 0;
      this.responseURL = '';
      return this.openResult;
    }
    send(...args: unknown[]) {
      this.sendArgs = args;
      if (this.sendFailure) throw this.sendFailure;
      this.syncFinish?.();
      return this.sendResult;
    }
    addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
      super.addEventListener(type, listener, options);
      if (listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(listener);
      }
    }
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
      super.removeEventListener(type, listener, options);
      if (listener) this.listeners.get(type)?.delete(listener);
    }
    listenerCount() { return [...this.listeners.values()].reduce((sum, listeners) => sum + listeners.size, 0); }
    finish(body: unknown, responseType = '', responseURL = url, status = 200) {
      Object.assign(this, { value: body, responseType, responseURL, status, readyState: 4 });
      this.dispatchEvent(new Event('loadend'));
    }
    get response() {
      this.nativeCalls++;
      if (this.nativeFailure) throw this.nativeFailure;
      return this.value;
    }
    get responseText() {
      this.nativeCalls++;
      if (this.nativeFailure) throw this.nativeFailure;
      return this.value;
    }
  }
  const scope = Object.assign(events, { Response: FakeResponse, XMLHttpRequest: FakeXHR, CustomEvent });
  const relays: { profiles: { handle: string; bio: string }[] }[] = [];
  const details: string[] = [];
  scope.addEventListener(PASSIVE_EVENTS.profiles, event => {
    const detail = (event as CustomEvent<string>).detail;
    details.push(detail);
    relays.push(JSON.parse(detail));
  });
  const setEnabled = (enabled: boolean) => scope.dispatchEvent(new CustomEvent(PASSIVE_EVENTS.enabled, {
    detail: JSON.stringify({ enabled }),
  }));
  return { scope, Response: FakeResponse, XHR: FakeXHR, relays, details, setEnabled,
    install: () => installPassive(scope as unknown as Parameters<typeof installPassive>[0]) };
}

const drain = async () => { await Promise.resolve(); await Promise.resolve(); };

test('rebuilt X relays only supported GraphQL data envelopes from page-invoked readers', async () => {
  const env = realm();
  const cleanup = env.install();
  try {
    env.setEnabled(true);
    const body = { data: { user: modern('PublicUser') }, extensions: { user: modern('Metadata') } };
    const json = new env.Response(body);
    json.url = publicUrl;
    Object.defineProperty(json, 'headers', { get() { throw Error('must not inspect headers'); } });
    assert.equal(env.relays.length, 0);
    const original = json.json();
    assert.equal(original, json.result);
    assert.equal(await original, body);
    const textBody = JSON.stringify({ data: { user: modern('TextUser') } });
    const text = new env.Response(textBody);
    text.url = publicUrl.replace('UserByScreenName', 'UserTweets');
    assert.equal(await text.text(), textBody);
    await drain();
    assert.deepEqual(env.relays.map(batch => batch.profiles[0].handle), ['publicuser', 'textuser']);
    for (const [responseURL, status, invalidBody] of [
      [publicUrl, 403, body],
      [publicUrl, 200, modern('NoEnvelope')],
      [publicUrl, 200, { data: { user: { __typename: 'User', core: { screen_name: 'UnknownShape' }, biography: 'Engineer at OpenAI' } } }],
      [publicUrl.replace('UserByScreenName', 'DmInboxQuery'), 200, { data: modern('Private') }],
    ] as const) {
      const ignored = new env.Response(invalidBody);
      Object.assign(ignored, { url: responseURL, status });
      assert.equal(await ignored.json(), invalidBody);
    }
    await drain();
    assert.equal(env.relays.length, 2);
    assert.equal(json.nativeCalls, 1);
    assert.equal(text.nativeCalls, 1);
  } finally { cleanup(); }
});

test('rebuilt X XHR completion does not read cross-origin bodies the host did not read', () => {
  const env = realm();
  const cleanup = env.install();
  try {
    env.setEnabled(true);
    const xhr = new env.XHR(undefined);
    xhr.send();
    const body = { data: { user: modern('PublicXhr') } };
    xhr.finish(body, 'json', publicUrl);
    assert.equal(xhr.nativeCalls, 0);
    assert.equal(env.relays.length, 0);
    assert.equal(xhr.response, body);
    assert.equal(xhr.nativeCalls, 1);
    assert.deepEqual(env.relays, [{ profiles: [{ handle: 'publicxhr', bio: 'Engineer at OpenAI' }] }]);
  } finally { cleanup(); }
});

test('ready handshake starts disabled, preserves native Response promise/data and does no extra reads', async () => {
  const env = realm();
  let ready = 0;
  env.scope.addEventListener(PASSIVE_EVENTS.ready, () => { ready++; });
  const cleanup = env.install();
  assert.equal(ready, 1);
  const body = modern('Alice');
  const response = new env.Response(body);
  assert.equal(response.json(), response.result);
  await drain();
  assert.equal(env.relays.length, 0);
  env.setEnabled(true);
  assert.equal(response.json(), response.result);
  assert.equal(await response.result, body);
  await drain();
  assert.deepEqual(env.relays, [{ profiles: [{ handle: 'alice', bio: 'Engineer at OpenAI' }] }]);
  assert.equal(response.nativeCalls, 2);
  cleanup();
});

test('initial pending Response readers capture only completion after the first enabled preference', async () => {
  for (const reader of ['json', 'text'] as const) {
    const env = realm();
    const cleanup = env.install();
    try {
      let finish!: (value: unknown) => void;
      const response = new env.Response(undefined);
      response.result = new Promise(resolve => { finish = resolve; });
      assert.equal(response[reader](), response.result, 'the host keeps the exact native promise');
      env.setEnabled(true);
      const body = modern('InitialFetch');
      finish(reader === 'json' ? body : JSON.stringify(body));
      await drain();
      assert.deepEqual(env.relays, [{ profiles: [{ handle: 'initialfetch', bio: 'Engineer at OpenAI' }] }]);
      assert.equal(response.nativeCalls, 1, 'no clone or extra native body read');
    } finally { cleanup(); }
  }
});

test('completed unknown Response bodies are discarded rather than replayed after preferences', async () => {
  for (const reader of ['json', 'text'] as const) {
    const env = realm();
    const cleanup = env.install();
    try {
      const body = modern('BeforePreference');
      const response = new env.Response(reader === 'json' ? body : JSON.stringify(body));
      assert.equal(response[reader](), response.result);
      await drain();
      assert.equal(env.relays.length, 0);
      env.setEnabled(true);
      await drain();
      assert.equal(env.relays.length, 0);
      assert.equal(response.nativeCalls, 1);
    } finally { cleanup(); }
  }
});

test('initial false, pause/resume, known paused invocation and cleanup fence pending Response readers', async () => {
  for (const reader of ['json', 'text'] as const) {
    for (const scenario of ['initial-false', 'enabled-then-paused', 'paused-invocation', 'cleanup'] as const) {
      const env = realm();
      const cleanup = env.install();
      try {
        if (scenario === 'paused-invocation') env.setEnabled(false);
        let finish!: (value: unknown) => void;
        const response = new env.Response(undefined);
        response.result = new Promise(resolve => { finish = resolve; });
        assert.equal(response[reader](), response.result);
        if (scenario === 'initial-false') { env.setEnabled(false); env.setEnabled(true); }
        if (scenario === 'enabled-then-paused') { env.setEnabled(true); env.setEnabled(false); env.setEnabled(true); }
        if (scenario === 'paused-invocation') env.setEnabled(true);
        if (scenario === 'cleanup') { env.setEnabled(true); cleanup(); }
        const body = modern('FencedFetch');
        finish(reader === 'json' ? body : JSON.stringify(body));
        await drain();
        assert.equal(env.relays.length, 0, `${reader}: ${scenario}`);
        assert.equal(response.nativeCalls, 1);
      } finally { cleanup(); }
    }
  }
});

test('native Response synchronous throws/rejections and XHR getters remain unchanged', async () => {
  const env = realm();
  const cleanup = env.install();
  env.setEnabled(true);
  const failure = new TypeError('native failure');
  const response = new env.Response(null);
  response.nativeFailure = failure;
  assert.throws(() => response.json(), error => error === failure);
  response.nativeFailure = undefined;
  response.result = Promise.reject(failure);
  assert.equal(response.json(), response.result);
  await assert.rejects(response.result, error => error === failure);
  const xhr = new env.XHR(null);
  xhr.nativeFailure = failure;
  assert.throws(() => xhr.responseText, error => error === failure);
  assert.throws(() => xhr.response, error => error === failure);
  await drain();
  assert.equal(env.relays.length, 0);
  cleanup();
});

test('real Response keeps native body consumption and ignores headers/clone', async () => {
  const env = realm();
  const scope = Object.assign(new EventTarget(), {
    Response: globalThis.Response, XMLHttpRequest: env.XHR, CustomEvent,
  });
  const relays: unknown[] = [];
  scope.addEventListener(PASSIVE_EVENTS.profiles, event => relays.push(JSON.parse((event as CustomEvent<string>).detail)));
  const cleanup = installPassive(scope as unknown as Parameters<typeof installPassive>[0]);
  try {
    scope.dispatchEvent(new CustomEvent(PASSIVE_EVENTS.enabled, { detail: '{"enabled":true}' }));
    const body = modern('Native');
    const response = new Response(JSON.stringify(body));
    Object.defineProperty(response, 'url', { value: url });
    Object.defineProperty(response, 'headers', { get() { throw Error('must not inspect headers'); } });
    response.clone = () => { throw Error('must not clone'); };
    assert.equal(response.bodyUsed, false);
    assert.deepEqual(await response.json(), body);
    assert.equal(response.bodyUsed, true);
    await drain();
    assert.deepEqual(relays, [{ profiles: [{ handle: 'native', bio: 'Engineer at OpenAI' }] }]);
    await assert.rejects(response.json(), TypeError);
    assert.equal(relays.length, 1);
  } finally {
    cleanup();
  }
});

test('XHR taps only host reads of successful completed responses and deduplicates repeated getters', () => {
  const env = realm();
  const cleanup = env.install();
  env.setEnabled(true);
  const body = modern('Alice');
  const xhr = new env.XHR(body);
  assert.equal(env.relays.length, 0);
  assert.equal(xhr.response, body);
  assert.equal(xhr.response, body);
  assert.equal(env.relays.length, 1);
  assert.equal(xhr.nativeCalls, 2);
  const text = JSON.stringify(modern('Text'));
  const textXhr = new env.XHR(text);
  assert.equal(textXhr.responseText, text);
  assert.equal(textXhr.response, text);
  assert.equal(env.relays.length, 2);
  for (const [status, readyState, responseURL] of [
    [401, 4, url], [200, 3, url], [200, 4, 'https://other.test/i/api/graphql/a'],
  ] as const) {
    const ignored = new env.XHR(modern('Ignored'));
    Object.assign(ignored, { status, readyState, responseURL });
    void ignored.response;
  }
  assert.equal(env.relays.length, 2);
  cleanup();
});

test('XHR completion observes cold feed and cursor bodies despite cached/instance-shadowed getters', () => {
  const env = realm();
  const cachedText = Object.getOwnPropertyDescriptor(env.XHR.prototype, 'responseText')!.get!;
  const cleanup = env.install();
  env.setEnabled(true);
  const xhr = new env.XHR(undefined);
  xhr.open('GET', url);
  xhr.send();
  const first = JSON.stringify(modern('ColdFeed'));
  Object.assign(xhr, { value: first, readyState: 4, status: 200, responseURL: url });
  assert.equal(Reflect.apply(cachedText, xhr, []), first);
  assert.equal(env.relays.length, 0, 'host cached native read bypasses prototype interception');
  xhr.dispatchEvent(new Event('loadend'));
  assert.deepEqual(env.relays, [{ profiles: [{ handle: 'coldfeed', bio: 'Engineer at OpenAI' }] }]);
  assert.equal(xhr.listenerCount(), 0);
  Object.defineProperty(xhr, 'responseText', { configurable: true, get: () => 'host transformed body' });
  xhr.open('GET', `${url}?cursor=next`);
  xhr.send();
  xhr.finish(JSON.stringify({ __typename: 'User', legacy: { screen_name: 'CursorPage', description: 'Engineer at OpenAI' } }));
  assert.equal(xhr.responseText, 'host transformed body');
  assert.equal(env.relays.at(-1)!.profiles[0].handle, 'cursorpage');
  assert.equal(xhr.listenerCount(), 0);
  cleanup();
});

test('XHR completion reuses parsed JSON and gates response type, status and exact origin before reading body', () => {
  const env = realm();
  const cleanup = env.install();
  env.setEnabled(true);
  const json = new env.XHR(undefined);
  json.send();
  const parsed = modern('Parsed');
  json.finish(parsed, 'json');
  assert.equal(json.nativeCalls, 1);
  assert.equal(env.relays[0].profiles[0].handle, 'parsed');
  for (const [type, responseURL, status] of [
    ['blob', url, 200], ['', url, 403], ['', 'https://x.com.evil.test/i/api/graphql/a', 200],
    ['', 'https://x.com/i/api/1.1/account/settings.json', 200],
  ] as const) {
    const ignored = new env.XHR(undefined);
    ignored.send();
    ignored.finish(JSON.stringify(modern('Ignored')), type, responseURL, status);
    assert.equal(ignored.nativeCalls, 0);
    assert.equal(ignored.listenerCount(), 0);
  }
  const huge = new env.XHR(undefined);
  huge.send();
  huge.finish(' '.repeat(PASSIVE_LIMITS.maxResponseChars + 1));
  assert.equal(env.relays.length, 1);
  cleanup();
});

test('unsupported classic GraphQL operations cannot trigger a relay or an eager native XHR body read', async () => {
  const env = realm();
  const cleanup = env.install();
  try {
    env.setEnabled(true);
    const data = { data: { user: modern('UnrelatedUser') } };
    for (const operation of ['DirectMessagesInbox', 'Bookmarks', 'AccountSettings', 'CreateTweet']) {
      const responseURL = `https://x.com/i/api/graphql/fixture/${operation}`;
      const xhr = new env.XHR(undefined);
      xhr.send();
      xhr.finish(data, 'json', responseURL);
      assert.equal(xhr.nativeCalls, 0, operation);
      assert.equal(xhr.response, data, operation);
      const response = new env.Response(data);
      response.url = responseURL;
      assert.equal(await response.json(), data, operation);
    }
    await drain();
    assert.deepEqual(env.relays, []);
  } finally { cleanup(); }
});

test('XHR completion avoids a second native body read when the getter tap already observed this request', () => {
  const env = realm();
  const cleanup = env.install();
  env.setEnabled(true);
  const xhr = new env.XHR(undefined);
  xhr.send();
  const body = modern('HostRead');
  Object.assign(xhr, { value: body, responseType: 'json', readyState: 4, status: 200, responseURL: url });
  assert.equal(xhr.response, body);
  assert.equal(xhr.nativeCalls, 1);
  xhr.dispatchEvent(new Event('loadend'));
  assert.equal(xhr.nativeCalls, 1);
  assert.equal(env.relays.length, 1);
  assert.equal(xhr.listenerCount(), 0);
  cleanup();
});

test('XHR first preference accepts initial in-flight completion, pause fences older and paused requests', () => {
  const env = realm();
  const cleanup = env.install();
  const initial = new env.XHR(undefined);
  initial.send();
  assert.equal(initial.nativeCalls, 0);
  env.setEnabled(true);
  initial.finish(JSON.stringify(modern('Initial')));
  assert.equal(env.relays.length, 1);
  const old = new env.XHR(undefined);
  old.send();
  env.setEnabled(false);
  assert.equal(old.listenerCount(), 0);
  const paused = new env.XHR(undefined);
  paused.send();
  assert.equal(paused.listenerCount(), 0);
  paused.finish(JSON.stringify(modern('Paused')));
  assert.equal(paused.nativeCalls, 0);
  env.setEnabled(true);
  old.finish(JSON.stringify(modern('OldGeneration')));
  void old.responseText;
  void paused.responseText;
  assert.equal(env.relays.length, 1);
  const fresh = new env.XHR(undefined);
  fresh.send();
  fresh.finish(JSON.stringify(modern('Fresh')));
  assert.equal(env.relays.at(-1)!.profiles[0].handle, 'fresh');
  cleanup();
});

test('XHR abort/error/timeout cleanup, object reuse and repeat body values do not replay old requests', () => {
  const env = realm();
  const cleanup = env.install();
  env.setEnabled(true);
  for (const failureEvent of ['abort', 'error', 'timeout']) {
    const aborted = new env.XHR(undefined);
    aborted.send();
    aborted.dispatchEvent(new Event(failureEvent));
    assert.equal(aborted.listenerCount(), 0);
    aborted.finish(JSON.stringify(modern('Aborted')));
    void aborted.responseText;
  }
  assert.equal(env.relays.length, 0);
  const xhr = new env.XHR(undefined);
  xhr.open('GET', url);
  xhr.send();
  assert.equal(xhr.listenerCount(), 4);
  xhr.open('GET', url);
  assert.equal(xhr.listenerCount(), 0);
  xhr.send();
  xhr.finish(JSON.stringify(modern('Reused')));
  assert.equal(env.relays.length, 1);
  const nativeNow = Date.now;
  try {
    Date.now = () => nativeNow() + PASSIVE_LIMITS.dedupMs + 1;
    xhr.open('GET', url);
    xhr.send();
    xhr.finish(JSON.stringify(modern('Reused')));
    assert.equal(env.relays.length, 2, 'a later request with identical text can refresh the observation');
  } finally {
    Date.now = nativeNow;
    cleanup();
  }
});

test('XHR hooks preserve native open/send args, return values and throws, including synchronous completion', () => {
  const env = realm();
  const originalSend = env.XHR.prototype.send;
  const originalOpen = env.XHR.prototype.open;
  const cleanup = env.install();
  env.setEnabled(true);
  const xhr = new env.XHR(undefined);
  const opaque = new Proxy({}, { get() { throw Error('must not inspect request arguments'); } });
  assert.equal(xhr.open(opaque, opaque, opaque), xhr.openResult);
  assert.deepEqual(xhr.openArgs, [opaque, opaque, opaque]);
  xhr.syncFinish = () => xhr.finish(JSON.stringify(modern('Synchronous')));
  assert.equal(xhr.send(opaque), xhr.sendResult);
  assert.deepEqual(xhr.sendArgs, [opaque]);
  assert.equal(env.relays.length, 1);
  assert.equal(xhr.listenerCount(), 0);
  const failure = Error('native validation error');
  const bad = new env.XHR(undefined);
  bad.openFailure = failure;
  assert.throws(() => bad.open(opaque), error => error === failure);
  bad.sendFailure = failure;
  assert.throws(() => bad.send(opaque), error => error === failure);
  assert.equal(bad.listenerCount(), 0);
  cleanup();
  assert.equal(env.XHR.prototype.send, originalSend);
  assert.equal(env.XHR.prototype.open, originalOpen);
});

test('pending XHR completion listeners are bounded and removed on cleanup', () => {
  const env = realm();
  const cleanup = env.install();
  const pending = Array.from({ length: PASSIVE_LIMITS.maxPendingXhr + 20 }, () => new env.XHR(undefined));
  for (const xhr of pending) xhr.send();
  assert.equal(pending.reduce((sum, xhr) => sum + xhr.listenerCount(), 0), PASSIVE_LIMITS.maxPendingXhr * 4);
  assert.equal(pending[0].listenerCount(), 0);
  cleanup();
  assert.equal(pending.reduce((sum, xhr) => sum + xhr.listenerCount(), 0), 0);
  assert.equal(pending.reduce((sum, xhr) => sum + xhr.nativeCalls, 0), 0);
});

test('Response text compatibility path is bounded and ignores malformed/non-X/failed responses', async () => {
  const env = realm();
  const cleanup = env.install();
  env.setEnabled(true);
  const text = JSON.stringify(modern('Text'));
  const response = new env.Response(text);
  assert.equal(response.text(), response.result);
  assert.equal(await response.result, text);
  const malformed = new env.Response('{ invalid');
  malformed.text();
  const huge = new env.Response(' '.repeat(PASSIVE_LIMITS.maxResponseChars + 1));
  huge.text();
  const failed = new env.Response(modern('Failed'));
  failed.status = 500;
  failed.json();
  const nonX = new env.Response(modern('Other'));
  nonX.url = 'https://other.test/i/api/graphql/a';
  nonX.json();
  await drain();
  assert.deepEqual(env.relays, [{ profiles: [{ handle: 'text', bio: 'Engineer at OpenAI' }] }]);
  cleanup();
});

test('disable clears dedup, ignores pending old reads and accepts known empty updates', async () => {
  const env = realm();
  const cleanup = env.install();
  env.setEnabled(true);
  const first = new env.Response(modern('Alice'));
  first.json();
  await drain();
  first.json();
  await drain();
  assert.equal(env.relays.length, 1);
  let resolve!: (value: unknown) => void;
  const pending = new env.Response(null);
  pending.result = new Promise(done => { resolve = done; });
  pending.json();
  env.setEnabled(false);
  env.setEnabled(true);
  resolve(modern('Stale'));
  first.json();
  await drain();
  assert.equal(env.relays.length, 2);
  assert.equal(env.relays.flatMap(batch => batch.profiles).some(profile => profile.handle === 'stale'), false);
  new env.Response(modern('Alice', '')).json();
  await drain();
  assert.deepEqual(env.relays.at(-1), { profiles: [{ handle: 'alice', bio: '' }] });
  env.scope.dispatchEvent(new CustomEvent(PASSIVE_EVENTS.enabled, { detail: '{ bad' }));
  new env.Response(modern('Disabled')).json();
  await drain();
  assert.equal(env.relays.length, 3);
  cleanup();
});

test('relay batches are bounded in count and escaped JSON length; disable stops remaining batches', async () => {
  const env = realm();
  const cleanup = env.install();
  env.setEnabled(true);
  const users = Array.from({ length: 80 }, (_, i) => modern(`u${i}`, '\u0000'.repeat(PASSIVE_LIMITS.maxBioChars)));
  new env.Response(users).json();
  await drain();
  assert.equal(env.relays.flatMap(batch => batch.profiles).length, 80);
  for (let i = 0; i < env.relays.length; i++) {
    assert.ok(env.relays[i].profiles.length <= PASSIVE_LIMITS.maxBatchProfiles);
    assert.ok(env.details[i].length <= PASSIVE_LIMITS.maxRelayChars);
  }
  env.setEnabled(false);
  env.setEnabled(true);
  const prior = env.relays.length;
  env.scope.addEventListener(PASSIVE_EVENTS.profiles, () => env.setEnabled(false), { once: true });
  new env.Response(users).json();
  await drain();
  assert.equal(env.relays.length, prior + 1);
  cleanup();
});

test('same-bio public checkmark changes relay immediately, repeat types deduplicate and pauses fence metadata', async () => {
  const env = realm();
  const cleanup = env.install();
  try {
    env.setEnabled(true);
    const classified = (type: string) => ({ ...modern('Actor'), is_blue_verified: true, verification: { verified_type: type } });
    new env.Response(modern('Actor')).json(); await drain();
    new env.Response(classified('Business')).json(); await drain();
    new env.Response(classified('Business')).json(); await drain();
    new env.Response(classified('Blue')).json(); await drain();
    assert.deepEqual(env.relays.flatMap(batch => batch.profiles).map(profile => profile.verifiedType), [undefined, 'business', 'blue']);
    env.setEnabled(false);
    new env.Response(classified('Business')).json(); await drain();
    assert.equal(env.relays.length, 3);
    env.setEnabled(true);
    new env.Response(classified('Business')).json(); await drain();
    assert.equal(env.relays.at(-1)?.profiles[0].verifiedType, 'business');
  } finally { cleanup(); }
});

test('passive readers coexist with another Response/open/send wrapper in either installation order', async () => {
  for (const order of ['before', 'after'] as const) {
    const env = realm();
    const hostBodies: unknown[] = [];
    const cachedText = Object.getOwnPropertyDescriptor(env.XHR.prototype, 'responseText')!.get!;
    const wrapHost = () => {
      // Response tap and XHR completion-reader shapes used by other extensions;
      // deliberately omit their request/header/credential capture behavior.
      const json = env.Response.prototype.json;
      env.Response.prototype.json = function () {
        const result = Reflect.apply(json, this, []);
        void result.then(body => { hostBodies.push(body); }).catch(() => {});
        return result;
      };
      const open = env.XHR.prototype.open;
      env.XHR.prototype.open = function (...args: unknown[]) { return Reflect.apply(open, this, args); };
      const send = env.XHR.prototype.send;
      env.XHR.prototype.send = function (...args: unknown[]) {
        this.addEventListener('readystatechange', () => {
          if (this.readyState === 4) hostBodies.push(JSON.parse(Reflect.apply(cachedText, this, [])));
        }, { once: true });
        return Reflect.apply(send, this, args);
      };
    };
    if (order === 'before') wrapHost();
    const cleanup = env.install();
    if (order === 'after') wrapHost();
    try {
      env.setEnabled(true);
      const body = modern('OtherWrapper');
      const response = new env.Response(body);
      assert.equal(response.json(), response.result);
      await drain();
      assert.equal(response.nativeCalls, 1);
      assert.equal(hostBodies[0], body);
      const xhr = new env.XHR(undefined);
      assert.equal(xhr.open('GET', url), xhr.openResult);
      assert.equal(xhr.send('opaque host body'), xhr.sendResult);
      const xhrBody = modern('WrappedXhr');
      Object.assign(xhr, { value: JSON.stringify(xhrBody), readyState: 4, status: 200, responseURL: url });
      xhr.dispatchEvent(new Event('readystatechange'));
      xhr.dispatchEvent(new Event('loadend'));
      assert.deepEqual(hostBodies[1], xhrBody);
      assert.deepEqual(xhr.openArgs, ['GET', url]);
      assert.deepEqual(xhr.sendArgs, ['opaque host body']);
      assert.deepEqual(env.relays.flatMap(batch => batch.profiles).map(profile => profile.handle), ['otherwrapper', 'wrappedxhr']);
      const currentJson = env.Response.prototype.json;
      const currentOpen = env.XHR.prototype.open;
      const currentSend = env.XHR.prototype.send;
      cleanup();
      if (order === 'after') {
        assert.equal(env.Response.prototype.json, currentJson, 'cleanup preserves the later extension wrapper');
        assert.equal(env.XHR.prototype.open, currentOpen);
        assert.equal(env.XHR.prototype.send, currentSend);
      }
      const nativeAfterCleanup = new env.Response(body);
      assert.equal(nativeAfterCleanup.json(), nativeAfterCleanup.result);
      await drain();
      assert.equal(hostBodies.length, 3, 'the other extension remains active after cleanup');
      assert.equal(env.relays.length, 2, 'the disposed observer cannot relay through a later wrapper');
    } finally { cleanup(); }
  }
});

test('installation is idempotent, cleanup restores owned descriptors, frozen prototypes fail safely', () => {
  const env = realm();
  const original = env.Response.prototype.json;
  const cleanup = env.install();
  assert.equal(env.install(), cleanup);
  assert.notEqual(env.Response.prototype.json, original);
  cleanup();
  assert.equal(env.Response.prototype.json, original);
  const frozen = realm();
  Object.freeze(frozen.Response.prototype);
  Object.freeze(frozen.XHR.prototype);
  assert.doesNotThrow(() => frozen.install()());
});
