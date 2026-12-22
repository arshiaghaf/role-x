import test from 'node:test';
import assert from 'node:assert/strict';
import { BioCache, CACHE_TTL_MS } from '../src/core/cache';

test('reviewed product account owners stay organizations while people retain contextual product affiliations', () => {
  const cache = new BioCache();
  assert.deepEqual(cache.observe('ChatGPT', 'Product @OpenAI', 100).affiliations, []);
  assert.deepEqual(cache.observe('SpaceXSI', 'Research @OpenAI', 100).affiliations, []);
  assert.deepEqual(cache.observe('X', 'Get better at X', 100).affiliations, []);
  assert.equal(cache.observe('ordinary_person', 'Product @ChatGPT', 100).affiliations[0]?.companyId, 'openai');
  assert.equal(cache.observe('ChatGPT_fan', 'Product @OpenAI', 100).affiliations[0]?.companyId, 'openai');
  const snapshot = cache.snapshot();
  cache.restore(snapshot.map(record => ({ ...record, affiliations: [{ companyId: 'openai', role: 'Invented', evidence: 'fake' }] })), 110);
  assert.deepEqual(cache.get('ChatGPT', 110)?.affiliations, []);
  assert.equal(cache.get('ordinary_person', 110)?.affiliations[0]?.companyId, 'openai');
});

test('upgrading a stale empty or text-only snapshot reparses unchanged bios without renewing observation time', () => {
  const records = [
    { handle: 'mode_person', bio: 'founder mode @OpenAI | ex @huggingface', expected: [['openai', undefined]] },
    { handle: 'product_person', bio: 'product @chatgpt, people-first', expected: [['openai', 'Product']] },
    { handle: 'area_person', bio: 'Plugins, MCP, Skills at @OpenAI. Previously @Google', expected: [['openai', 'Plugins, MCP, Skills']] },
    { handle: 'dx_person', bio: 'Head of dev ex @OpenAI', expected: [['openai', 'Head of Developer Experience']] },
  ];
  const cache = new BioCache();
  cache.restore(records.map(({ handle, bio }) => ({ handle, bio, bioHash: 'obsolete', observedAt: 100, affiliations: [] })), 200);
  for (const { handle, bio, expected } of records) {
    const record = cache.get(handle, 200)!;
    assert.deepEqual(record.affiliations.map(({ companyId, role }) => [companyId, role]), expected);
    assert.equal(record.bio, bio);
    assert.equal(record.observedAt, 100);
    const freshlyObserved = cache.observe(handle, bio, 300);
    assert.deepEqual(freshlyObserved.affiliations.map(({ companyId, role }) => [companyId, role]), expected);
    assert.equal(freshlyObserved.observedAt, 300);
  }
});

test('upgrade removes unsupported personal-role guesses and restores grounded functions without erasing evidence', () => {
  const cache = new BioCache();
  const cases = [
    ['personal_owner', 'Cat parent @OpenAI', []],
    ['product_hobby', 'Hobbyist at @ChatGPT', []],
    ['function_owner', 'Customer Support @OpenAI', [['openai', 'Customer Support']]],
    ['interest_owner', 'Engineer @OpenAI | I write satire', [['openai', 'Engineer']]],
  ] as const;
  cache.restore(cases.map(([handle, bio]) => ({ handle, bio, observedAt: 100, affiliations: [{ companyId: 'openai', role: 'Old guess', evidence: bio }] })), 200);
  for (const [handle, bio, expected] of cases) {
    const record = cache.get(handle, 200)!;
    assert.deepEqual(record.affiliations.map(({ companyId, role }) => [companyId, role]), expected);
    assert.equal(record.bio, bio);
    assert.equal(record.observedAt, 100);
  }
});

test('restored unchanged comma-separated interests retain work while explicit claim disclaimers remain excluded', () => {
  const cache = new BioCache();
  const cases = [
    ['satire_interest', 'Engineer @OpenAI, I write satire', 'Engineer'],
    ['review_interest', 'Engineer @OpenAI, fighting fake reviews', 'Engineer'],
    ['genre_interest', 'Engineer @OpenAI, satire writer', 'Engineer'],
    ['claim_fake', 'Engineer @OpenAI, fake role', null],
    ['account_fake', 'Engineer @OpenAI, parody account', null],
  ] as const;
  cache.restore(cases.map(([handle, bio]) => ({ handle, bio, observedAt: 100, affiliations: [] })), 200);
  for (const [handle, bio, expectedRole] of cases) {
    const record = cache.get(handle, 200)!;
    assert.deepEqual(record.affiliations.map(a => [a.companyId, a.role]), expectedRole ? [['openai', expectedRole]] : []);
    assert.equal(record.bio, bio);
    assert.equal(record.observedAt, 100);
  }
});

test('restoring an older borrowed role removes ambassador affiliations and recovers independent current work', () => {
  const cache = new BioCache();
  const bio = 'AI Architect at @QuartzFields, @SpaceXSI Ambassador, Claude Community Ambassador, Founder of Indigo Harbor. Often found hiking or drawing maps.';
  cache.restore([{ handle: 'ownership_case', bio, observedAt: 100, affiliations: [
    { companyId: 'handle:quartzfields', role: 'AI Architect', evidence: bio, company: { name: 'QuartzFields', handle: 'QuartzFields' } },
    { companyId: 'spacex', role: 'AI Architect', evidence: bio },
  ] }], 200);
  const record = cache.get('ownership_case', 200)!;
  assert.deepEqual(record.affiliations.map(({ companyId, role }) => [companyId, role]), [['handle:quartzfields', 'AI Architect'], ['name:indigo%20harbor', 'Founder']]);
  assert.equal(record.bio, bio);
  assert.equal(record.observedAt, 100);
  const revised = cache.observe('ownership_case', 'Community Ambassador @OpenAI', 300);
  assert.deepEqual(revised.affiliations, []);
});

test('restoring prior omitted structured work claims reparses the unchanged raw biography without renewing observation time', () => {
  const cases = [
    ['VP @ Meta','meta','VP'], ['VP@Meta','meta','VP'],
    ['Codex + ChatGPT Work\n@openai','openai','Codex + ChatGPT Work'],
    ['Codex DX\n@Openai','openai','Codex Developer Experience'],
    ['shipping at openai','openai',undefined],
    ['browsers & browser use for Codex & ChatGPT\n@openai','openai','Browser & Browser Use'],
    ['director | product design | tesla','tesla','Director, Product Design'],
    ['Post-training\n@OpenAI','openai','Post-training'],
    ['Leading Self-Driving @Tesla','tesla','Leading Self-Driving'],
    ['Leading AI @Tesla','tesla','Leading AI'],
    ['Manufacturing at Tesla','tesla','Manufacturing'],
    ['Ops @ Tesla, DJ @ night','tesla','Operations'],
    ['Vehicle Service @Tesla','tesla','Vehicle Service'],
    ['Software @ Tesla Optimus.','tesla','Software'],
  ] as const;
  const cache=new BioCache();
  cache.restore(cases.map(([bio],i)=>({handle:'structured_'+i,bio,observedAt:100,affiliations:[]})),200);
  for(const [i,[bio,companyId,role]] of cases.entries()){
    const record=cache.get('structured_'+i,200)!;
    assert.deepEqual(record.affiliations.map(a=>[a.companyId,a.role]),[[companyId,role]],bio);
    assert.equal(record.bio,bio);assert.equal(record.observedAt,100);
    assert.ok(record.affiliations.every(a=>bio.includes(a.evidence)));
  }
});

test('verification-only changes hide and restore an existing bio without creating or extending it', () => {
  const cache = new BioCache();
  assert.equal(cache.observeVerification('unseen', 'business', 110), false);
  const bio = 'Engineer at @OpenAI';
  const original = cache.observe('cached_author', bio, 100, 'blue');
  assert.equal(original.affiliations.length, 1);
  assert.equal(cache.observeVerification('cached_author', 'business', 110), true);
  assert.equal(cache.observeVerification('cached_author', 'blue', 109), false);
  const changed = cache.get('cached_author', 115)!;
  assert.equal(changed.bio, original.bio);
  assert.equal(changed.bioHash, original.bioHash);
  assert.equal(changed.observedAt, 100);
  assert.deepEqual(changed.affiliations, []);
  assert.deepEqual(changed.verification, { type: 'business', observedAt: 110 });

  const fresh = new BioCache();
  const newerBio = { ...original, observedAt: 120 };
  fresh.restore([changed, newerBio], 125);
  assert.deepEqual(fresh.get('cached_author', 125)?.affiliations, []);
  assert.deepEqual(fresh.get('cached_author', 125)?.verification, { type: 'business', observedAt: 110 });
  assert.equal(fresh.get('cached_author', 125)?.observedAt, 120);

  fresh.restore([changed], 115);
  assert.deepEqual(fresh.get('cached_author', 115)?.affiliations, []);
  assert.equal(fresh.observeVerification('cached_author', 'government', 125), true);
  assert.equal(fresh.get('cached_author', 130)?.affiliations[0]?.companyId, 'openai');
  assert.equal(fresh.get('cached_author', 100 + CACHE_TTL_MS), undefined);
  assert.equal(fresh.observeVerification('cached_author', 'business', 100 + CACHE_TTL_MS), false);
  assert.deepEqual(fresh.snapshot(), []);
});

test('two tabs converge when exchanging opposite same-millisecond bio insertion orders', () => {
  const a = new BioCache(), b = new BioCache();
  const authors = ['zulu', 'a_1', 'able'];
  for (const handle of authors) a.observe(handle, 'Engineer at @OpenAI', 100);
  for (const handle of [...authors].reverse()) b.observe(handle, 'Engineer at @OpenAI', 100);
  const first = a.snapshot(), second = b.snapshot();
  assert.deepEqual(first.map(record => record.handle), ['a_1', 'able', 'zulu']);
  assert.equal(JSON.stringify(first), JSON.stringify(second));

  // Old snapshots can still be received in any order on the first update.
  for (let round = 0; round < 4; round++) {
    a.restore([...[...second].reverse(), ...a.snapshot()], 200);
    b.restore([...first, ...b.snapshot().reverse()], 200);
    assert.equal(JSON.stringify(a.snapshot()), JSON.stringify(b.snapshot()));
    assert.equal(JSON.stringify(a.snapshot()), JSON.stringify(first));
  }
});

test('same-handle same-time bio and classification disagreements converge without reviving vetoed roles', () => {
  const a = new BioCache(), b = new BioCache();
  a.observe('a_person', 'Designer at @Figma', 100);
  b.observe('a_person', 'Engineer at @OpenAI', 100);
  a.observe('cleared', '', 100);
  b.observe('cleared', 'Designer at @Figma', 100);
  a.observe('reclassified', 'Engineer at @OpenAI', 100, 'blue');
  b.observe('reclassified', 'Engineer at @OpenAI', 100, 'business');
  for (let round = 0; round < 4; round++) {
    const left = a.snapshot(), right = b.snapshot();
    a.restore([...right, ...left], 101);
    b.restore([...left, ...right], 101);
    assert.equal(JSON.stringify(a.snapshot()), JSON.stringify(b.snapshot()));
    assert.equal(a.get('a_person', 101)?.bio, 'Designer at @Figma');
    assert.deepEqual(a.get('cleared', 101)?.affiliations, []);
    assert.deepEqual(a.get('reclassified', 101)?.affiliations, []);
  }
  a.observe('cleared', 'Designer at @Figma', 102);
  assert.equal(a.get('cleared', 102)?.affiliations.length, 1);
});
