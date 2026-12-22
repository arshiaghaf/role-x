import test from 'node:test';
import assert from 'node:assert/strict';
import { EasterEggIdentityCache, EASTER_EGG_TTL_MS } from '../src/core/easter-egg';
import { TECHNOKING_ACCOUNT, TECHNOKING_PRESENTATION } from '../src/shared/easter-egg';

const exact = { ...TECHNOKING_ACCOUNT };
const wrongId = { handle: exact.handle, accountId: '123' };
const wrongHandle = { handle: 'another_owner', accountId: exact.accountId };

test('exact public handle and numeric ID enable only the matching row without needing a bio', () => {
    const cache = new EasterEggIdentityCache();
    assert.equal(cache.observe({ handle: exact.handle.toUpperCase(), accountId: exact.accountId }, 100), true);
    const result = cache.get(exact.handle.toUpperCase(), 101)!;
    assert.equal(result.easterEgg.kind, 'technoking');
    assert.equal(result.easterEgg.title, 'Technoking');
    assert.equal(result.observation.bio, '');
    assert.equal(result.observation.observedAt, 100);
    assert.deepEqual(result.observation.affiliations, TECHNOKING_PRESENTATION.associations.map(({ companyId }) => ({ companyId, role: 'Technoking', evidence: '' })));
    assert.equal(result.observation.affiliations.length, 6);
    assert.deepEqual(result.observation.affiliations.map(item => item.companyId), ['tesla', 'spacex', 'neuralink', 'starlink', 'x', 'boring-company']);
    assert.ok(!result.observation.affiliations.some(item => item.companyId === 'xsi'));
    for (const row of ['someone_else', '@' + exact.handle, 'Elon Musk', ' ' + exact.handle]) assert.equal(cache.get(row, 101), undefined);
});

test('missing IDs, display names, unrelated pairs and malformed metadata cannot establish identity', () => {
    const cache = new EasterEggIdentityCache();
    for (const value of [null, undefined, {}, { handle: exact.handle }, { accountId: exact.accountId },
        { name: 'Elon Musk', accountId: exact.accountId }, { handle: 'Elon Musk', accountId: exact.accountId },
        { handle: exact.handle, accountId: Number(exact.accountId) }, { handle: exact.handle, accountId: 'bad' },
        { handle: '@' + exact.handle, accountId: exact.accountId }, { handle: 'someone', accountId: '123' }]) {
        assert.equal(cache.observe(value, 100), false);
    }
    const inherited = Object.create(exact);
    assert.equal(cache.observe(inherited, 100), false);
    let invoked = false;
    const accessor = { accountId: exact.accountId };
    Object.defineProperty(accessor, 'handle', { get() { invoked = true; return exact.handle; } });
    assert.equal(cache.observe(accessor, 100), false); assert.equal(invoked, false);
    assert.deepEqual(cache.snapshot(), []);
});

test('either relevant mismatched identity becomes a one-record tombstone instead of an enabled view', () => {
    for (const mismatch of [wrongId, wrongHandle]) {
        const cache = new EasterEggIdentityCache();
        assert.equal(cache.observe(mismatch, 200), true);
        assert.equal(cache.get(exact.handle, 201), undefined);
        assert.equal(cache.get(mismatch.handle, 201), undefined);
        assert.deepEqual(cache.snapshot(), [{ ...mismatch, observedAt: 200 }]);
        assert.equal(cache.observe(exact, 199), false);
        assert.equal(cache.get(exact.handle, 201), undefined);
    }
});

test('newest observation wins while equal-time mismatches conservatively defeat the exact pair in either order', () => {
    for (const mismatch of [wrongId, wrongHandle]) {
        for (const order of [[exact, mismatch], [mismatch, exact]]) {
            const cache = new EasterEggIdentityCache();
            for (const value of order) cache.observe(value, 200);
            assert.equal(cache.get(exact.handle, 201), undefined);
            assert.equal(cache.snapshot().length, 1);
            assert.equal(cache.observe(exact, 199), false);
            assert.equal(cache.observe(exact, 201), true);
            assert.ok(cache.get(exact.handle, 201));
            assert.equal(cache.observe(mismatch, 200), false);
            assert.ok(cache.get(exact.handle, 201));
        }
    }
});

test('seven-day expiry is exact and reads, duplicate timestamps and missing metadata do not renew it', () => {
    const cache = new EasterEggIdentityCache(); cache.observe(exact, 100);
    assert.equal(cache.observe(exact, 100), false);
    assert.equal(cache.observe({ handle: exact.handle }, 200), false);
    assert.ok(cache.get(exact.handle, 100 + EASTER_EGG_TTL_MS - 1));
    assert.equal(cache.snapshot()[0].observedAt, 100);
    assert.equal(cache.get(exact.handle, 100 + EASTER_EGG_TTL_MS), undefined);
    assert.deepEqual(cache.snapshot(), []);
});

test('restore rejects invalid, expired, future and unrelated records without trusting claimed presentation fields', () => {
    const cache = new EasterEggIdentityCache();
    const record = { ...exact, observedAt: 100, bio: 'Invented bio', affiliations: [{ companyId: 'fake' }], easterEgg: { title: 'Forged' } };
    cache.restore([record, { ...wrongId, observedAt: 301 }, { ...exact, observedAt: NaN },
        { ...exact, observedAt: -1 }, { ...exact, observedAt: '200' }, { handle: exact.handle, observedAt: 200 },
        { handle: 'someone', accountId: '123', observedAt: 200 }], 300);
    assert.deepEqual(cache.snapshot(), [{ ...exact, observedAt: 100 }]);
    assert.equal(cache.get(exact.handle, 300)!.observation.bio, '');
    cache.restore([{ ...exact, observedAt: 100 }], 100 + EASTER_EGG_TTL_MS);
    assert.deepEqual(cache.snapshot(), []);
    cache.observe(exact, 100); cache.restore({}, 200); assert.deepEqual(cache.snapshot(), []);
    cache.observe(exact, 100); cache.restore([record], Infinity); assert.deepEqual(cache.snapshot(), []);
});

test('restored newer and equal-time tombstones survive snapshot order, restart and late exact snapshots', () => {
    for (const mismatch of [wrongId, wrongHandle]) {
        for (const time of [100, 200]) {
            const old = { ...exact, observedAt: 100 }, tombstone = { ...mismatch, observedAt: time };
            for (const order of [[old, tombstone], [tombstone, old]]) {
                const cache = new EasterEggIdentityCache(); cache.restore(order, 300);
                assert.equal(cache.get(exact.handle, 300), undefined);
                const saved = cache.snapshot(); cache.restore([...saved, old], 300);
                assert.equal(cache.get(exact.handle, 300), undefined);
                assert.deepEqual(cache.snapshot(), saved);
            }
        }
    }
});

test('snapshots and generated views are isolated copies and clear removes only the isolated record', () => {
    const cache = new EasterEggIdentityCache(); cache.observe(exact, 100);
    cache.snapshot()[0].accountId = '123';
    const view = cache.get(exact.handle, 101)!;
    view.observation.affiliations[0].companyId = 'fake'; view.observation.bio = 'fake';
    (view.easterEgg.associations[0] as { description: string }).description = 'fake';
    const fresh = cache.get(exact.handle, 101)!;
    assert.equal(fresh.observation.affiliations[0].companyId, 'tesla');
    assert.equal(fresh.observation.bio, '');
    assert.equal(fresh.easterEgg.associations[0].description, 'Electric vehicles, energy, robotics');
    assert.deepEqual(Object.keys(cache.snapshot()[0]).sort(), ['accountId', 'handle', 'observedAt']);
    cache.clear(); assert.deepEqual(cache.snapshot(), []); assert.equal(cache.get(exact.handle, 101), undefined);
});

test('invalid clocks do not replace a record and an out-of-order read does not discard newer identity evidence', () => {
    const cache = new EasterEggIdentityCache(); cache.observe(exact, 100);
    for (const now of [NaN, Infinity, -1]) {
        assert.equal(cache.observe(wrongId, now), false); assert.equal(cache.get(exact.handle, now), undefined);
    }
    assert.equal(cache.get(exact.handle, 99), undefined);
    assert.ok(cache.get(exact.handle, 101));
    assert.equal(cache.snapshot()[0].observedAt, 100);
});

test('two equal-time mismatch records converge without enabling the curated view', () => {
    const first = new EasterEggIdentityCache(), second = new EasterEggIdentityCache();
    first.observe(wrongHandle, 100);
    second.observe(wrongId, 100);
    for (let round = 0; round < 4; round++) {
        const a = first.snapshot(), b = second.snapshot();
        first.restore([...b, ...a], 101);
        second.restore([...a, ...b], 101);
        assert.deepEqual(first.snapshot(), second.snapshot());
        assert.deepEqual(first.snapshot(), [{ ...wrongHandle, observedAt: 100 }]);
        assert.equal(first.get(exact.handle, 101), undefined);
        assert.equal(second.get(exact.handle, 101), undefined);
    }
});
