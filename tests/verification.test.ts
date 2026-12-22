import test from 'node:test';
import assert from 'node:assert/strict';
import { BioCache, CACHE_TTL_MS, MAX_CACHE_ENTRIES } from '../src/core/cache';
import { parseBio } from '../src/core/parser';
import type { VerifiedType } from '../src/core/types';

test('only explicit Business classification suppresses affiliations, including company-only bios', () => {
  for (const bio of ['Engineer at @OpenAI', 'OpenAI']) {
    const cache = new BioCache();
    const business = cache.observe('org_actor', bio, 100, 'business');
    assert.deepEqual(business.affiliations, []);
    assert.deepEqual(business.verification, { type: 'business', observedAt: 100 });
    for (const type of ['blue', 'government'] as const) {
      const person = cache.observe('person_actor', bio, 100, type);
      assert.deepEqual(person.affiliations, parseBio(bio), type);
      assert.equal(person.verification?.type, type);
    }
    assert.deepEqual(cache.observe('unknown_actor', bio, 100).affiliations, parseBio(bio));
  }
});

test('missing and invalid classifications never imply a person or erase valid Business metadata', () => {
  const cache = new BioCache();
  cache.observe('actor', 'Engineer at @OpenAI', 100, 'business');
  for (const [index, value] of [undefined, null, false, 'Business', 'person', 'organization', {}, ['business']].entries()) {
    const observation = cache.observe('actor', 'Designer at @Figma', 200 + index, value as VerifiedType);
    assert.deepEqual(observation.verification, { type: 'business', observedAt: 100 });
    assert.deepEqual(observation.affiliations, []);
  }
  const unknown = cache.observe('other', 'OpenAI', 200, 'unknown' as VerifiedType);
  assert.equal(unknown.verification, undefined);
  assert.deepEqual(unknown.affiliations, parseBio('OpenAI'));
});

test('explicit blue or Government updates replace Business without suppressing current work', () => {
  for (const type of ['blue', 'government'] as const) {
    const cache = new BioCache();
    cache.observe('actor', 'OpenAI', 100, 'business');
    const observation = cache.observe('actor', 'OpenAI', 200, type);
    assert.deepEqual(observation.verification, { type, observedAt: 200 });
    assert.deepEqual(observation.affiliations, parseBio('OpenAI'));
  }
});

test('bio-only refreshes preserve metadata time and cannot extend its independent seven-day TTL', () => {
  const cache = new BioCache();
  cache.observe('actor', 'OpenAI', 100, 'business');
  const beforeExpiry = 100 + CACHE_TTL_MS - 1;
  assert.deepEqual(cache.observe('actor', 'Engineer at @OpenAI', beforeExpiry).verification, { type: 'business', observedAt: 100 });
  assert.deepEqual(cache.get('actor', beforeExpiry)?.affiliations, []);
  const expired = cache.get('actor', 100 + CACHE_TTL_MS)!;
  assert.equal(expired.verification, undefined);
  assert.equal(expired.observedAt, beforeExpiry, 'the bio has its own fresh timestamp');
  assert.deepEqual(expired.affiliations, parseBio(expired.bio));
  assert.equal(cache.observe('actor', 'OpenAI', 101 + CACHE_TTL_MS).verification, undefined);
});

test('restore preserves independently dated valid metadata and reparses every affiliation', () => {
  const cache = new BioCache();
  const snapshot = [{ handle: 'actor', bio: 'OpenAI', observedAt: 200, verification: { type: 'business', observedAt: 100 }, affiliations: [{ companyId: 'fake', role: 'Fake' }] }];
  cache.restore(snapshot, 300);
  assert.deepEqual(cache.get('actor', 300)?.verification, { type: 'business', observedAt: 100 });
  assert.deepEqual(cache.get('actor', 300)?.affiliations, []);
  cache.restore([{ ...snapshot[0], verification: { type: 'blue', observedAt: 100 } }], 300);
  assert.deepEqual(cache.get('actor', 300)?.affiliations, parseBio('OpenAI'));
});

test('restore drops expired, future, malformed and unsupported classification without dropping fresh bio', () => {
  const now = CACHE_TTL_MS + 500;
  for (const verification of [
    { type: 'business', observedAt: 500 }, // Exactly expired.
    { type: 'business', observedAt: now + 1 },
    { type: 'business', observedAt: -1 },
    { type: 'business', observedAt: Number.NaN },
    { type: 'business', observedAt: '500' },
    { type: 'Business', observedAt: now - 200 },
    { type: 'person', observedAt: now - 200 },
    true, null,
  ]) {
    const cache = new BioCache();
    cache.restore([{ handle: 'actor', bio: 'OpenAI', observedAt: now - 100, verification, affiliations: [] }], now);
    const observation = cache.get('actor', now)!;
    assert.equal(observation.verification, undefined);
    assert.deepEqual(observation.affiliations, parseBio('OpenAI'));
  }
});

test('restore merges newer bios without erasing or refreshing newer independent classifications', () => {
  const cache = new BioCache();
  cache.restore([
    { handle: 'actor', bio: 'OpenAI', observedAt: 100, verification: { type: 'business', observedAt: 100 } },
    { handle: 'actor', bio: 'Figma', observedAt: 200 },
    { handle: 'actor', bio: 'Apple', observedAt: 300, verification: { type: 'blue', observedAt: 50 } },
  ], 400);
  assert.equal(cache.get('actor', 400)?.bio, 'Apple');
  assert.deepEqual(cache.get('actor', 400)?.verification, { type: 'business', observedAt: 100 });
  assert.deepEqual(cache.get('actor', 400)?.affiliations, []);
});

test('classification clones, out-of-order observations, independent handles, bounds and clear remain isolated', () => {
  const cache = new BioCache();
  const first = cache.observe('actor', 'OpenAI', 200, 'business');
  first.verification!.type = 'blue';
  cache.snapshot()[0].verification!.observedAt = 0;
  assert.deepEqual(cache.get('actor', 200)?.verification, { type: 'business', observedAt: 200 });
  assert.equal(cache.observe('actor', 'Figma', 100, 'blue').bio, 'OpenAI');
  cache.observe('other', 'Figma', 100, 'blue');
  assert.deepEqual(cache.get('actor', 200)?.verification, { type: 'business', observedAt: 200 });
  for (let index = 0; index < MAX_CACHE_ENTRIES; index++) cache.observe(`actor${index}`, 'OpenAI', 300 + index, 'business');
  assert.equal(cache.snapshot().length, MAX_CACHE_ENTRIES);
  assert.equal(cache.get('actor', 1000), undefined);
  cache.clear();
  assert.deepEqual(cache.snapshot(), []);
  assert.equal(cache.observe('actor', 'OpenAI', 1000).verification, undefined);
});

test('reviewed official owner handles are excluded exactly, independently of blue or Government metadata', () => {
  for (const type of [undefined, 'blue', 'government', 'business'] as const) {
    const cache = new BioCache();
    for (const handle of ['TeslaEnergy', 'tEsLaEnErGy', '@OpenAI'])
      assert.deepEqual(cache.observe(handle, 'Founder at @OpenAI', 100, type).affiliations, [], `${handle}: ${type}`);
    for (const handle of ['TeslaEnergyLabs', 'Facebook', 'ordinary_person'])
      assert.deepEqual(cache.observe(handle, 'Founder at @OpenAI', 100, type === 'business' ? 'blue' : type).affiliations, parseBio('Founder at @OpenAI'), handle);
  }
  const person = new BioCache().observe('ordinary_person', '@TeslaEnergy', 100, 'blue');
  assert.deepEqual(person.affiliations, [{ companyId: 'tesla', evidence: '@TeslaEnergy' }]);
  assert.deepEqual(new BioCache().observe('ordinary_person', 'OpenAI', 100).affiliations, parseBio('OpenAI'));
});

test('official owner exclusion survives bio-only updates, restore, classification expiry and cache clear', () => {
  const cache = new BioCache();
  cache.observe('TeslaEnergy', 'OpenAI', 100, 'business');
  const beforeExpiry = 100 + CACHE_TTL_MS - 1;
  cache.observe('TeslaEnergy', 'Founder at @OpenAI', beforeExpiry);
  const expired = cache.get('TeslaEnergy', 100 + CACHE_TTL_MS)!;
  assert.equal(expired.verification, undefined);
  assert.deepEqual(expired.affiliations, [], 'expiry must not reparse an official owner into a person badge');
  cache.restore([{ handle: 'TeslaEnergy', bio: 'OpenAI', observedAt: beforeExpiry, verification: { type: 'business', observedAt: 100 }, affiliations: parseBio('OpenAI') }], 100 + CACHE_TTL_MS);
  assert.equal(cache.get('TeslaEnergy', 100 + CACHE_TTL_MS)?.verification, undefined);
  assert.deepEqual(cache.get('TeslaEnergy', 100 + CACHE_TTL_MS)?.affiliations, []);
  cache.restore([{ handle: 'TeslaEnergy', bio: 'OpenAI', observedAt: beforeExpiry, verification: { type: 'blue', observedAt: beforeExpiry }, affiliations: parseBio('OpenAI') }], 100 + CACHE_TTL_MS);
  assert.deepEqual(cache.get('TeslaEnergy', 100 + CACHE_TTL_MS)?.affiliations, []);
  cache.clear();
  assert.deepEqual(cache.observe('TeslaEnergy', 'OpenAI', 101 + CACHE_TTL_MS).affiliations, []);
});
