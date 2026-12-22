import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPANIES, COMPANY_BY_ID } from '../src/core/companies';
import { parseBio } from '../src/core/parser';

test('reviewed X and SpaceX identities remain separate exact registry entries', () => {
  const x = COMPANY_BY_ID.get('x')!;
  const spacex = COMPANY_BY_ID.get('spacex')!;
  assert.equal(x.name, 'X');
  assert.deepEqual(x.handles, ['X']);
  assert.deepEqual(x.aliases, ['X']);
  assert.deepEqual(spacex.handles, ['SpaceX']);
  const xsi = COMPANY_BY_ID.get('xsi')!;
  assert.equal(xsi.name, 'xSI');
  assert.deepEqual(xsi.handles, ['SpaceXSI']);
  for (const alias of ['@SpaceXSI', 'xSI', 'xAI', '@xAI']) assert.equal(parseBio(`Research at ${alias}`)[0]?.companyId, 'xsi', alias);
  assert.ok(!xsi.handles.includes('xAI'), 'legacy claim alias is not an avatar identity');
  assert.equal(parseBio('Engineer @SpaceX')[0]?.companyId, 'spacex');
  assert.deepEqual(spacex.aliases, ['SpaceX']);
  assert.notEqual(x.id, spacex.id);
  assert.ok(!x.handles.some(handle => spacex.handles.includes(handle)));
  assert.equal(COMPANIES.filter(company => company.handles.includes('SpaceXSI')).length, 1);
  assert.ok(!COMPANIES.some(company => company.handles.includes('SpaceXUnreviewed')));
});

test('ChatGPT has context-required product metadata outside ordinary OpenAI aliases', () => {
  const openai = COMPANY_BY_ID.get('openai')!;
  assert.deepEqual(openai.productHandles, ['ChatGPT']);
  assert.deepEqual(openai.productNames, ['ChatGPT']);
  assert.deepEqual(openai.handles, ['OpenAI']);
  assert.deepEqual(openai.aliases, ['OpenAI']);
  assert.ok(!COMPANIES.some(company => company.id === 'chatgpt'));
});

test('MacRumors exact identity normalizes named/handle current claims without capturing unrelated prefixes', () => {
  const company=COMPANIES.find(item=>item.id==='macrumors')!;
  assert.equal(company.name,'MacRumors');assert.deepEqual(company.handles,['MacRumors']);assert.equal(company.logo,undefined);
  for(const bio of ['Editor at @MacRumors','Editor at MacRumors','editor @macrumors'])assert.equal(parseBio(bio)[0]?.companyId,'macrumors',bio);
  for(const bio of ['Editor @MacRumors6','Editor @MacRumorsFan','Previously Editor at MacRumors','MacRumors fan'])assert.ok(!parseBio(bio).some(item=>item.companyId==='macrumors'),bio);
});
