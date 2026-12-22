import test from 'node:test';
import assert from 'node:assert/strict';
import { CompanyAvatarCache, COMPANY_AVATAR_TTL_MS, MAX_COMPANY_AVATARS } from '../src/core/company-avatars';
import { COMPANY_BY_ID } from '../src/core/companies';
import { isCompanyAvatarUrl } from '../src/shared/company-avatar';
import type { Company } from '../src/core/types';
const a = 'https://pbs.twimg.com/profile_images/123/company_normal.jpg';
const b = 'https://pbs.twimg.com/profile_images/456/new_company.png';
const openai = COMPANY_BY_ID.get('openai')!;
const unknown: Company = { id: 'handle:helio', name: 'helio', handles: ['helio'], aliases: [], initials: 'H' };

test('avatar URL validator accepts only public static HTTPS X profile-image paths', () => {
  assert.equal(isCompanyAvatarUrl(a), true);
  for (const url of ['http://pbs.twimg.com/profile_images/123/a.jpg','https://pbs.twimg.com.evil.test/profile_images/123/a.jpg','https://pbs.twimg.com@evil.test/profile_images/123/a.jpg','https://user:pass@pbs.twimg.com/profile_images/123/a.jpg','https://pbs.twimg.com:444/profile_images/123/a.jpg','https://pbs.twimg.com/media/a.jpg','https://pbs.twimg.com/profile_images/a/a.jpg','https://pbs.twimg.com/profile_images/123/a.svg','https://pbs.twimg.com/profile_images/123/a.jpg?redirect=evil','https://pbs.twimg.com/profile_images/123/a.jpg#x','data:image/png;base64,AAA','javascript:alert(1)',a+'?format=png',a.replace('company','%2e%2e')]) assert.equal(isCompanyAvatarUrl(url),false,url);
});
test('reviewed company identities match exactly; ordinary personal avatars are not cached', () => {
  const c = new CompanyAvatarCache();
  assert.ok(c.observe({handle:'OpenAI',avatarUrl:a,accountId:'1'},100));
  assert.equal(c.forCompany(openai,101),a);
  c.observe({handle:'OpenAICommunity',avatarUrl:b,verifiedType:'blue'},101);
  c.observe({handle:'employee',avatarUrl:b,verifiedType:'blue'},101);
  assert.equal(c.snapshot(101).filter(record=>record.avatarUrl).length,1);
  assert.equal(c.snapshot(101).find(record=>record.handle==='employee')?.avatarUrl,null);
  assert.equal(c.forCompany({...openai,handles:['employee']},101),undefined);
});
test('unknown exact companies require public Business metadata; blue alone never assigns an image', () => {
  const c = new CompanyAvatarCache();
  c.observe({handle:'helio',avatarUrl:a,verifiedType:'blue'},100);
  assert.equal(c.forCompany(unknown,100),undefined);
  assert.equal(c.observe({handle:'helio',avatarUrl:a},100),false);
  assert.ok(c.observe({handle:'helio',avatarUrl:a,verifiedType:'business'},100));
  assert.equal(c.forCompany(unknown,101),a);
  assert.ok(c.observe({handle:'helio',verifiedType:'blue'},102));
  assert.equal(c.forCompany(unknown,103),undefined);
  assert.equal(c.observe({handle:'helio',avatarUrl:b},104),false);
});
test('missing fields do not renew image evidence; null removes and blocks an older observation', () => {
  const c = new CompanyAvatarCache();c.observe({handle:'OpenAI',avatarUrl:a},100);
  assert.equal(c.observe({handle:'OpenAI'},150),false);assert.equal(c.snapshot(150)[0].observedAt,100);
  c.observe({handle:'OpenAI',avatarUrl:null},200);
  assert.equal(c.observe({handle:'OpenAI',avatarUrl:b},199),false);assert.equal(c.forCompany(openai,201),undefined);
  c.observe({handle:'OpenAI',avatarUrl:b},202);assert.equal(c.forCompany(openai,203),b);
});
test('invalid URLs and account identifiers cannot replace a previously observed company avatar', () => {
  const c = new CompanyAvatarCache();c.observe({handle:'OpenAI',avatarUrl:a,accountId:'1'},100);
  for(const input of [{handle:'OpenAI',avatarUrl:'https://evil.test/x.png'},{handle:'OpenAI',avatarUrl:b,accountId:'wrong'},{handle:'@OpenAI',avatarUrl:b}])assert.equal(c.observe(input,200),false);
  assert.equal(c.forCompany(openai,201),a);
});
test('restore validates metadata, preserves timestamps and clone isolation, and drops stale/future records', () => {
  const c = new CompanyAvatarCache();c.restore([{handle:'OpenAI',avatarUrl:a,observedAt:100,accountId:'1',other:'discard'},{handle:'Stripe',avatarUrl:b,observedAt:500},{handle:'X',avatarUrl:'https://evil.test/a.png',observedAt:100}],200);
  const snapshots=c.snapshot(200);assert.deepEqual(snapshots,[{handle:'openai',avatarUrl:a,observedAt:100,accountId:'1'}]);
  snapshots[0].avatarUrl=b;assert.equal(c.forCompany(openai,201),a);
  assert.equal(c.forCompany(openai,100+COMPANY_AVATAR_TTL_MS),undefined);
});
test('restored tombstones defeat stale merged snapshots and explicit reclassification survives restart', () => {
  const c = new CompanyAvatarCache();c.observe({handle:'helio',avatarUrl:a,verifiedType:'business'},100);const old=c.snapshot(100);
  c.observe({handle:'helio',verifiedType:'blue'},200);const current=c.snapshot(200);
  c.restore([...old,...current],201);assert.equal(c.forCompany(unknown,201),undefined);
  c.restore([...current,...old],201);assert.equal(c.forCompany(unknown,201),undefined);
});
test('bounded company metadata evicts in observation order and clear discards only its own images', () => {
  const c=new CompanyAvatarCache();
  for(let i=0;i<MAX_COMPANY_AVATARS+10;i++)c.observe({handle:'co'+i,avatarUrl:a,verifiedType:'business'},100+i);
  assert.equal(c.snapshot(500).length,MAX_COMPANY_AVATARS);assert.equal(c.snapshot(500)[0].handle,'co10');
  c.clear();assert.deepEqual(c.snapshot(500),[]);
});
test('MacRumors is a canonical company identity without a bundled image and accepts its own observed avatar', () => {
  const company=COMPANY_BY_ID.get('macrumors')!;assert.equal(company.name,'MacRumors');assert.equal(company.logo,undefined);
  const c=new CompanyAvatarCache();c.observe({handle:'MacRumors',avatarUrl:a},100);assert.equal(c.forCompany(company,101),a);
  assert.equal(c.forCompany({...company,handles:['MacRumors6']},101),undefined);
});

test('a newly observed exact account ID fences an earlier owner image even with an omitted avatar', () => {
  const c=new CompanyAvatarCache();c.observe({handle:'OpenAI',avatarUrl:a,accountId:'123'},100);
  const old=c.snapshot(100);assert.ok(c.observe({handle:'OpenAI',accountId:'456'},101));
  assert.equal(c.forCompany(openai,102),undefined);assert.equal(c.snapshot(102)[0].accountId,'456');
  const current=c.snapshot(102);c.restore([...current,...old],103);assert.equal(c.forCompany(openai,103),undefined);
  assert.equal(c.snapshot(103)[0].accountId,'456');
  c.observe({handle:'OpenAI',avatarUrl:b,accountId:'456'},104);assert.equal(c.forCompany(openai,105),b);
  const unknownCache=new CompanyAvatarCache();unknownCache.observe({handle:'helio',avatarUrl:a,accountId:'1',verifiedType:'business'},100);
  unknownCache.observe({handle:'helio',accountId:'2',verifiedType:'blue'},101);const tombstone=unknownCache.snapshot(101);
  unknownCache.restore(tombstone,102);assert.equal(unknownCache.snapshot(102)[0].accountId,'2');assert.equal(unknownCache.forCompany(unknown,102),undefined);
});

test('observed ineligibility precedes optional hydration and changed identity rejects an unsafe new image without keeping the old owner', () => {
  for(const verifiedType of ['blue','government'] as const){
    const c=new CompanyAvatarCache();assert.ok(c.observe({handle:'helio',accountId:'123',verifiedType},200));
    c.restore([{handle:'helio',avatarUrl:a,accountId:'123',verifiedType:'business',observedAt:100},...c.snapshot(200)],201);
    assert.equal(c.forCompany(unknown,201),undefined);
  }
  const c=new CompanyAvatarCache();c.observe({handle:'OpenAI',avatarUrl:a,accountId:'123'},100);
  assert.ok(c.observe({handle:'OpenAI',avatarUrl:'https://evil.test/x.png',accountId:'456'},101));
  assert.equal(c.forCompany(openai,102),undefined);assert.equal(c.snapshot(102)[0].accountId,'456');
});

test('uncatalogued Business replacement uses ephemeral numeric evidence and a restart-safe ID-less tombstone', () => {
  const c = new CompanyAvatarCache();
  c.observe({ handle: 'helio', avatarUrl: a, accountId: '1', verifiedType: 'business' }, 100);
  c.observe({ handle: 'OpenAI', avatarUrl: b, accountId: '3' }, 100);
  c.observe({ handle: 'unsignedorg', avatarUrl: b, verifiedType: 'business' }, 100);
  const old = c.snapshot(100);
  assert.deepEqual(c.identityCandidates(100), ['helio']);
  assert.equal(c.observe({ handle: 'other', accountId: '111' }, 101), false);
  assert.equal(c.observe({ handle: 'unsignedorg', accountId: '211' }, 101), false);
  assert.equal(c.observe({ handle: 'helio', accountId: '1' }, 101), false);
  assert.deepEqual(c.snapshot(101), old);
  assert.equal(c.observe({ handle: 'helio', accountId: '2', avatarUrl: b }, 102), true);
  const tombstone = { handle: 'helio', avatarUrl: null, observedAt: 102, identityInvalidated: true };
  assert.deepEqual(c.identityCandidates(102), []);
  assert.equal(c.forCompany(unknown, 102), undefined);
  assert.deepEqual(c.snapshot(102).at(-1), tombstone);
  assert.equal(c.observe({ handle: 'helio', accountId: '2' }, 103), false);
  const sameTimeOld = { ...old[0], observedAt: 102 };
  for (const records of [[tombstone], [tombstone, old[0]], [old[0], tombstone], [tombstone, sameTimeOld], [sameTimeOld, tombstone]]) {
    const fresh = new CompanyAvatarCache();
    fresh.restore(records, 103);
    assert.deepEqual(fresh.snapshot(103), [tombstone]);
    assert.equal(fresh.forCompany(unknown, 103), undefined);
    assert.ok(fresh.observe({ handle: 'helio', avatarUrl: b, accountId: '2', verifiedType: 'business' }, 104));
    assert.equal(fresh.forCompany(unknown, 104), b);
  }
});

test('avatar snapshots converge across opposite same-millisecond insertion order and legacy casing', () => {
  const first = new CompanyAvatarCache(), second = new CompanyAvatarCache();
  for (const handle of ['zulu', 'a_1', 'able']) first.observe({ handle, avatarUrl: a, verifiedType: 'business' }, 100);
  for (const handle of ['ABLE', 'A_1', 'ZULU']) second.observe({ handle, avatarUrl: a, verifiedType: 'business' }, 100);
  const expected = first.snapshot(101);
  assert.deepEqual(expected.map(record => record.handle), ['a_1', 'able', 'zulu']);
  assert.equal(JSON.stringify(expected), JSON.stringify(second.snapshot(101)));
  const legacy = expected.map(record => ({ ...record, handle: record.handle.toUpperCase() })).reverse();
  for (let round = 0; round < 4; round++) {
    first.restore([...legacy, ...first.snapshot(101)], 101);
    second.restore([...expected, ...second.snapshot(101).reverse()], 101);
    assert.equal(JSON.stringify(first.snapshot(101)), JSON.stringify(second.snapshot(101)));
    assert.equal(JSON.stringify(first.snapshot(101)), JSON.stringify(expected));
  }
});

test('same-company same-time conflicting snapshots converge without restoring an invalidated logo', () => {
  const first = new CompanyAvatarCache(), second = new CompanyAvatarCache();
  first.observe({ handle: 'OpenAI', avatarUrl: a, accountId: '1' }, 100);
  second.observe({ handle: 'OpenAI', avatarUrl: null, accountId: '1' }, 100);
  first.observe({ handle: 'helio', avatarUrl: a, accountId: '1', verifiedType: 'business' }, 100);
  second.observe({ handle: 'helio', verifiedType: 'blue', accountId: '2' }, 100);
  first.observe({ handle: 'Figma', avatarUrl: a, accountId: '1' }, 100);
  second.observe({ handle: 'Figma', avatarUrl: b, accountId: '2' }, 100);
  for (let round = 0; round < 4; round++) {
    const left = first.snapshot(101), right = second.snapshot(101);
    first.restore([...right, ...left], 101);
    second.restore([...left, ...right], 101);
    assert.equal(JSON.stringify(first.snapshot(101)), JSON.stringify(second.snapshot(101)));
    assert.equal(first.forCompany(openai, 101), undefined);
    assert.equal(first.forCompany(unknown, 101), undefined);
    assert.equal(first.forCompany(COMPANY_BY_ID.get('figma')!, 101), a);
  }
  first.observe({ handle: 'helio', avatarUrl: b, accountId: '2', verifiedType: 'business' }, 102);
  assert.equal(first.forCompany(unknown, 102), b);
});
