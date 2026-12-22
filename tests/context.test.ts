import test from 'node:test';
import assert from 'node:assert/strict';
import { ExtensionContext, isExtensionContextInvalidated } from '../src/shared/context';

const expired = () => new Error('Extension context invalidated.');
test('only the specific Chrome context-invalidated failure is recognized', () => {
    assert.equal(isExtensionContextInvalidated(expired()), true);
    assert.equal(isExtensionContextInvalidated(new Error('Extension context invalidated')), true);
    assert.equal(isExtensionContextInvalidated(new Error('Failed to read extension storage')), false);
    assert.equal(isExtensionContextInvalidated(new Error('DOM operation failed: Extension context invalidated.')), false);
    assert.equal(isExtensionContextInvalidated('Extension context invalidated.'), false);
});

test('synchronous invalidation shuts down once and prevents subsequent API calls', () => {
    let shutdowns = 0, calls = 0;
    const context = new ExtensionContext(() => shutdowns++);
    assert.equal(context.run(() => { calls++; throw expired(); }), undefined);
    assert.equal(context.active, false);
    context.run(() => calls++);
    context.cleanup(() => { throw expired(); });
    assert.equal(calls, 1); assert.equal(shutdowns, 1);
});

test('the async boundary catches synchronous throws and promise rejection without unhandled work', async () => {
    for (const mode of ['sync', 'promise']) {
        let shutdowns = 0, calls = 0;
        const context = new ExtensionContext(() => shutdowns++);
        assert.equal(await context.runAsync(() => { calls++; if (mode === 'sync') throw expired(); return Promise.reject(expired()); }), undefined);
        assert.equal(await context.runAsync(() => calls++), undefined);
        assert.equal(context.active, false); assert.equal(calls, 1); assert.equal(shutdowns, 1);
    }
});

test('unrelated sync, async, and cleanup failures remain visible unchanged', async () => {
    const context = new ExtensionContext(() => assert.fail('unrelated failure must not invalidate'));
    const failure = new TypeError('Synthetic unrelated API error');
    assert.throws(() => context.run(() => { throw failure; }), error => error === failure);
    await assert.rejects(context.runAsync(() => { throw failure; }), error => error === failure);
    await assert.rejects(context.runAsync(() => Promise.reject(failure)), error => error === failure);
    assert.throws(() => context.cleanup(() => { throw failure; }), error => error === failure);
    assert.equal(context.active, true);
});

test('an API result resolving after invalidation cannot resume stale work', async () => {
    let resolve!: (value: string) => void;
    const context = new ExtensionContext(() => {});
    const pending = context.runAsync(() => new Promise<string>(done => { resolve = done; }));
    context.run(() => { throw expired(); });
    resolve('stale result');
    assert.equal(await pending, undefined);
});

test('explicit disposal fences pending and future operations without reporting an invalidation', async () => {
    let resolve!: (value: string) => void;
    let calls = 0;
    const context = new ExtensionContext(() => assert.fail('explicit disposal is not a Chrome failure'));
    const pending = context.runAsync(() => new Promise<string>(done => { calls++; resolve = done; }));
    context.deactivate();
    resolve('stale result');
    assert.equal(await pending, undefined);
    context.run(() => calls++); await context.runAsync(() => calls++);
    assert.equal(calls, 1); assert.equal(context.active, false);
});
