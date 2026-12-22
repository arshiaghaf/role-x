import test from 'node:test';
import assert from 'node:assert/strict';
import { BioCache, CACHE_TTL_MS, COMPANIES, MAX_CACHE_ENTRIES, hashBio, parseBio, resolveCompany } from '../src/core/index';
import { formatRoleLabel } from '../src/shared/role-label';

const ids = (bio: string) => parseBio(bio).map(item => item.companyId);

test('professional bindings accept horizontal handle spacing and adjoining role handles without changing evidence', () => {
  for (const role of ['VP', 'CEO', 'Engineer', 'Creator Product']) {
    for (const join of ['@', ' @', ' @ ', '\t@\t', ' @\u00a0']) {
      const bio = `${role}${join}Meta`;
      assert.deepEqual(parseBio(bio), [{ companyId: 'meta', role, evidence: bio }], bio);
    }
  }
  for (const bio of ['VP at Meta', 'VP Meta']) assert.deepEqual(parseBio(bio), [{ companyId: 'meta', role: 'VP', evidence: bio }]);
  for (const bio of ['Engineer@northstarworks', 'Engineer @ northstarworks']) {
    const result = parseBio(bio);
    assert.deepEqual(result, [{ companyId: 'handle:northstarworks', role: 'Engineer', evidence: bio, company: { name: 'northstarworks', handle: 'northstarworks' } }]);
    assert.equal(resolveCompany(result[0])?.name, 'northstarworks');
  }
  for (const bio of ['Product@ChatGPT', 'Product @ ChatGPT']) assert.deepEqual(parseBio(bio), [{ companyId: 'openai', role: 'Product', evidence: bio }]);
  assert.deepEqual(parseBio('VP@Meta & @ OpenAI').map(item => [item.companyId, item.role]), [['meta', 'VP'], ['openai', 'VP']]);
  assert.deepEqual(parseBio('VP @ Meta, Engineer@OpenAI').map(item => [item.companyId, item.role]), [['meta', 'VP'], ['openai', 'Engineer']]);
  assert.deepEqual(parseBio('Incoming VP@Meta, Engineer @ OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
  assert.deepEqual(parseBio('@ Meta'), [{ companyId: 'meta', evidence: '@ Meta' }]);
});

test('handle spelling flexibility preserves exclusions, exact identity and email URL boundaries', () => {
  for (const join of ['@', ' @ ']) {
    for (const role of ['Former VP', 'ex-VP', 'prev. VP', 'Incoming VP', 'Ambassador', 'VP fan', 'Using VP', 'I love VP', 'My VP']) assert.deepEqual(parseBio(`${role}${join}Meta`), [], `${role}${join}Meta`);
    for (const suffix of [' (former)', ' (future)', ' (fan)', ' (Ambassador)', ' (2019–2022)']) assert.deepEqual(parseBio(`VP${join}Meta${suffix}`), [], `VP${join}Meta${suffix}`);
  }
  for (const bio of ['VP', 'Engineer@Meta.com', 'VP@Meta.example', 'mailto:VP@Meta', 'contact VP@Meta', 'https://example.com/VP@Meta', 'www.example.com/VP@Meta', 'X@Meta', 'Meta@Google', 'VP@@Meta', 'VP @ @Meta', 'VP@Meta_abcdefghijkl', 'VP@Meta\u00e9']) assert.deepEqual(parseBio(bio), [], bio);
  for (const bio of ['VP@MetaCommunity', 'VP @ MetaCommunity']) assert.deepEqual(ids(bio), ['handle:metacommunity']);
  for (const bio of ['VP @\nMeta', 'VP@\r\nMeta', 'VP @\u2028Meta']) assert.ok(parseBio(bio).every(item => item.role !== 'VP'), bio);
  assert.deepEqual(parseBio('VP @ Meta, formerly Engineer@OpenAI').map(item => [item.companyId, item.role]), [['meta', 'VP']]);
  assert.deepEqual(parseBio('VP @ Meta, @OpenAI Creator Product').map(item => [item.companyId, item.role]), [['meta', 'VP']]);
  assert.deepEqual(parseBio('VP@Meta@OpenAI').map(item => [item.companyId, item.role]), [['meta', 'VP']]);
});

test('owned products qualify functions and joined work labels on the same line or an adjacent company line', () => {
  for (const [phrase, role] of [
    ['Codex + ChatGPT Work', 'Codex + ChatGPT Work'],
    ['codex + chatgpt work', 'Codex + ChatGPT Work'],
    ['Codex DX', 'Codex Developer Experience'], ['Codex devex', 'Codex Developer Experience'],
    ['Codex dev ex', 'Codex Developer Experience'], ['Codex Developer Experience', 'Codex Developer Experience'],
    ['Senior Codex DX', 'Senior Codex Developer Experience'],
  ]) {
    for (const separator of [' ', '\n', '\r\n', ' \n\t']) {
      const bio = `${phrase}${separator}@openai`;
      assert.deepEqual(parseBio(bio), [{ companyId: 'openai', role, evidence: bio }], bio);
    }
  }
  assert.deepEqual(parseBio('Claude + Claude Code Work @AnthropicAI').map(item => [item.companyId, item.role]), [['anthropic', 'Claude + Claude Code Work']]);
  const bio = 'Engineer @Meta | Codex DX\n@OpenAI | Designer @Figma';
  assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['meta', 'Engineer'], ['openai', 'Codex Developer Experience'], ['figma', 'Designer']]);
  assert.equal(parseBio(bio)[1].evidence, 'Codex DX\n@OpenAI');
});

test('newlines associate only complete positive companyless labels and preserve independent company scopes', () => {
  for (const phrase of ['Former Codex DX', 'ex-Codex DX', 'Previously Codex DX']) assert.deepEqual(parseBio(`${phrase}\n@OpenAI`), [], phrase);
  for (const phrase of ['Incoming Codex DX', 'Codex fan', 'Using Codex DX', 'Codex DX Ambassador', 'I love Codex DX', 'Codex great experience', 'Codex DX tutorials', 'Weekend warrior']) {
    const bio = `${phrase}\n@OpenAI`;
    assert.ok(parseBio(bio).every(item => !item.role), bio);
    assert.deepEqual(parseBio(`${phrase} @OpenAI`), [], phrase);
  }
  for (const bio of ['Codex DX @AnthropicAI', 'Codex + ChatGPT Work @AnthropicAI', 'Codex + unknown Work @OpenAI', 'Codex arbitrary experience @OpenAI', 'Codex DX', 'Codex + ChatGPT Work']) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(parseBio('Engineer @Meta\n@OpenAI').map(item => [item.companyId, item.role]), [['meta', 'Engineer'], ['openai', undefined]]);
  assert.deepEqual(parseBio('Codex DX\nHiking\n@OpenAI').map(item => [item.companyId, item.role]), [['openai', undefined]]);
  assert.deepEqual(parseBio('Codex DX | @OpenAI').map(item => [item.companyId, item.role]), [['openai', undefined]]);
  assert.deepEqual(parseBio('Codex DX\n@OpenAI, @Meta').map(item => [item.companyId, item.role]), [['openai', undefined], ['meta', undefined]]);
});

test('qualified structured labels retain ownership of their adjacent company instead of escaping as company-only', () => {
  for (const qualifier of ['Future', 'Incoming', 'Former', 'ex-', 'Previously', 'fan of', 'customer of', 'investor in', 'using', 'not']) {
    for (const label of ['Codex DX', 'Post-training', 'browsers & browser use for Codex & ChatGPT']) {
      const bio = `${qualifier}${qualifier.endsWith('-') ? '' : ' '}${label}\n@OpenAI`;
      assert.deepEqual(parseBio(bio), [], bio);
      assert.deepEqual(parseBio(`Engineer @Meta | ${bio}`).map(item => [item.companyId, item.role]), [['meta', 'Engineer']], bio);
    }
    const bio = `${qualifier}${qualifier.endsWith('-') ? '' : ' '}director | product design | tesla`;
    assert.deepEqual(parseBio(bio), [], bio);
    assert.deepEqual(parseBio(`Engineer @Meta | ${bio}`).map(item => [item.companyId, item.role]), [['meta', 'Engineer']], bio);
  }
  for (const label of ['Codex DX Ambassador', 'Codex DX (future)', 'Post-training (incoming)']) assert.deepEqual(parseBio(`${label}\n@OpenAI`), [], label);
  assert.deepEqual(parseBio('browsers & browser use for Codex & ChatGPT\n@Meta'), []);
  assert.deepEqual(parseBio('Engineer @Tesla | browsers & browser use for Codex & ChatGPT\n@Meta').map(item => [item.companyId, item.role]), [['tesla', 'Engineer']]);
  assert.deepEqual(parseBio('Weekend warrior\n@OpenAI'), [{ companyId: 'openai', evidence: '@OpenAI' }]);
  assert.deepEqual(parseBio('Future hiking\n@OpenAI'), [{ companyId: 'openai', evidence: '@OpenAI' }]);
  assert.deepEqual(parseBio('director | hiking | product design | tesla'), [{ companyId: 'tesla', evidence: 'tesla' }]);
  assert.deepEqual(parseBio('director | product design | hiking | tesla'), [{ companyId: 'tesla', evidence: 'tesla' }]);
  assert.deepEqual(parseBio('director | product design | Tesla & Meta').map(item => [item.companyId, item.role]), [['tesla', undefined], ['meta', undefined]]);
});

test('current activity at a company supplies affiliation without inventing an activity role', () => {
  for (const bio of ['shipping at openai', 'Shipping at @ OpenAI', 'Building at OpenAI', 'Currently shipping at @OpenAI', 'I work at OpenAI']) assert.deepEqual(parseBio(bio), [{ companyId: 'openai', evidence: bio }]);
  for (const bio of ['shipped at OpenAI', 'Former shipping at OpenAI', 'prev. shipping at OpenAI', 'Incoming shipping at OpenAI', 'shipping at OpenAI (former)', 'shipping with @OpenAI', 'shipping using @OpenAI', 'shipping @OpenAI', 'fan of OpenAI', 'customer at OpenAI', 'investor at OpenAI', 'ambassador at OpenAI', 'Weekend warrior at OpenAI']) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(parseBio('shipping at OpenAI, Engineer @Meta').map(item => [item.companyId, item.role]), [['openai', undefined], ['meta', 'Engineer']]);
  assert.deepEqual(parseBio('Engineer @Meta | shipping at OpenAI').map(item => [item.companyId, item.role]), [['meta', 'Engineer'], ['openai', undefined]]);
});

test('trailing owned product context preserves only the complete leading work area', () => {
  for (const [phrase, role] of [
    ['browsers & browser use for Codex & ChatGPT', 'Browser & Browser Use'],
    ['API Platform for Codex & ChatGPT', 'API Platform'],
    ['Browser Use for ChatGPT', 'Browser Use'],
  ]) {
    for (const separator of [' ', '\n']) {
      const bio = `${phrase}${separator}@openai`;
      assert.deepEqual(parseBio(bio), [{ companyId: 'openai', role, evidence: bio }], bio);
    }
  }
  for (const bio of [
    'browsers & browser use for Codex & ChatGPT @AnthropicAI',
    'browsers & browser use for Codex & Unknown @OpenAI',
    'browsers & browser use for @Google @OpenAI',
    'Using browsers for Codex & ChatGPT @OpenAI',
    'Former browsers & browser use for Codex & ChatGPT @OpenAI',
    'Incoming browsers & browser use for Codex & ChatGPT @OpenAI',
    'Browser Use Ambassador for Codex & ChatGPT @OpenAI',
    'Product use for Codex @OpenAI', 'Browser Use fan @OpenAI',
    'browsers & browser use for Codex & ChatGPT',
  ]) assert.deepEqual(parseBio(bio), [], bio);
});

test('adjacent pipe title function and known company form a bounded structured claim', () => {
  for (const [bio, companyId, role] of [
    ['director | product design | tesla', 'tesla', 'Director, Product Design'],
    ['VP | Engineering | Meta', 'meta', 'VP, Engineering'],
    ['Senior Director | Developer Experience | @OpenAI', 'openai', 'Senior Director, Developer Experience'],
  ]) assert.deepEqual(parseBio(bio), [{ companyId, role, evidence: bio }]);
  for (const bio of [
    'Former Director | Product Design | Tesla', 'Future Director | Product Design | Tesla',
    'Ambassador | Product Design | Tesla', 'Dad | Product Design | Tesla',
    'Director | Weekend warrior | Tesla', 'Director | Using Product Design | Tesla',
    'Director | Product Design | Unknown Company',
  ]) assert.ok(parseBio(bio).every(item => !item.role), bio);
  assert.deepEqual(parseBio('Engineer @Meta | Director | Product Design | Tesla').map(item => [item.companyId, item.role]), [['meta', 'Engineer'], ['tesla', 'Director, Product Design']]);
  assert.deepEqual(parseBio('Director @Meta | Product Design | Tesla').map(item => [item.companyId, item.role]), [['meta', 'Director'], ['tesla', undefined]]);
  assert.deepEqual(parseBio('Director | Product Design | Tesla & OpenAI').map(item => [item.companyId, item.role]), [['tesla', undefined], ['openai', undefined]]);
  assert.deepEqual(parseBio('Director | Hiking | Product Design | Tesla').map(item => [item.companyId, item.role]), [['tesla', undefined]]);
});

test('technical work areas and Leading descriptions preserve their stated compound labels', () => {
  for (const [phrase, role] of [['Post-training', 'Post-training'], ['post training', 'Post-training'], ['Leading Self-Driving', 'Leading Self-Driving'], ['leading self driving', 'Leading Self-Driving'], ['Leading AI', 'Leading AI']]) {
    for (const separator of [' ', '\n']) {
      const bio = `${phrase}${separator}@Tesla`;
      assert.deepEqual(parseBio(bio), [{ companyId: 'tesla', role, evidence: bio }], bio);
    }
  }
  assert.deepEqual(parseBio('Post-training\n@OpenAI'), [{ companyId: 'openai', role: 'Post-training', evidence: 'Post-training\n@OpenAI' }]);
  for (const bio of ['Former Post-training @OpenAI', 'ex-Post-training @OpenAI', 'Incoming Post-training @OpenAI', 'Taking post-training course @OpenAI', 'Leading hobbies @Tesla', 'Leading AI Ambassador @Tesla', 'Former Leading AI @Tesla', 'Leading Self-Driving fan @Tesla', 'Leading AI', 'Post-training']) assert.deepEqual(parseBio(bio), [], bio);
});

test('restoring unchanged bios upgrades structured and spaced claims while preserving observation evidence and time', () => {
  const cache = new BioCache();
  const bios = ['VP @ Meta', 'Codex DX\n@OpenAI', 'shipping at openai', 'director | product design | tesla', 'Post-training\n@OpenAI'];
  cache.restore(bios.map((bio, index) => ({ handle: `structured${index}`, bio, bioHash: hashBio(bio), observedAt: 100, affiliations: [] })), 200);
  for (const [index, bio] of bios.entries()) {
    const observation = cache.get(`structured${index}`, 200)!;
    assert.equal(observation.bio, bio);
    assert.equal(observation.bioHash, hashBio(bio));
    assert.equal(observation.observedAt, 100);
    assert.deepEqual(observation.affiliations, parseBio(bio));
    assert.equal(observation.affiliations.length, 1);
  }
});

test('explicit industrial functions normalize Ops while owned postfix products remain context', () => {
  for (const [bio, role] of [
    ['Manufacturing at Tesla', 'Manufacturing'],
    ['Ops @ Tesla, DJ @ night', 'Operations'],
    ['Vehicle Service @Tesla', 'Vehicle Service'],
    ['Software @ Tesla Optimus.', 'Software'],
    ['Software at Tesla Optimus', 'Software'],
    ['Software @Tesla Optimus. Interested in robotics', 'Software'],
  ]) assert.deepEqual(parseBio(bio), [{ companyId: 'tesla', role, evidence: bio }], bio);
  assert.deepEqual(parseBio('Manufacturing at Tesla | Triangle').map(item => [item.companyId, item.role]), [['tesla', 'Manufacturing']]);
  assert.deepEqual(parseBio('Manufacturing at Helio Dynamics').map(item => [item.companyId, item.role]), [['name:helio%20dynamics', 'Manufacturing']]);
  for (const bio of [
    'Ops', 'Former Ops @Tesla', 'Incoming Manufacturing at Tesla', 'Vehicle Service fan @Tesla',
    'Software @Tesla Optimus (former)', 'Software @Tesla Optimus (fan)',
    'Software @Tesla Optimus (Ambassador)', 'Software @Tesla Optimus API tools',
    'Software @Tesla Optimus Engineer',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(parseBio('Software @Tesla Optimus, Engineer @OpenAI').map(item => [item.companyId, item.role]), [['tesla', 'Software'], ['openai', 'Engineer']]);
  assert.deepEqual(parseBio('Software @Tesla Optimus, @OpenAI CEO').map(item => [item.companyId, item.role]), [['tesla', 'Software'], ['openai', 'CEO']]);
});

test('Tesla Semi uses the existing owned work-area grammar and preserves its exclusions', () => {
  for (const bio of ['Semi @ Tesla', 'Semi@Tesla', 'semi @Tesla', 'Semi at Tesla', 'Semi\n@Tesla']) assert.deepEqual(parseBio(bio), [{ companyId: 'tesla', role: 'Semi', evidence: bio }], bio);
  for (const bio of [
    'Former Semi @ Tesla', 'ex-Semi @Tesla', 'Previously Semi @Tesla',
    'Future Semi @Tesla', 'Incoming Semi @Tesla', 'Semi @Tesla (former)',
    'Semi @Tesla (2019–2022)', 'Semi Ambassador @Tesla', 'Semi @Tesla (Ambassador)',
    'Semi fan @Tesla', 'Using Semi @Tesla', 'Customer of Semi @Tesla',
    'Semi @Tesla tools', 'Semi @OpenAI', 'Semi @Meta', 'Semi',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  for (const bio of ['Future Semi\n@Tesla', 'Semi Ambassador\n@Tesla', 'fan of Semi\n@Tesla']) assert.deepEqual(parseBio(bio), [], bio);
  for (const bio of ['Software @Tesla Semi', 'Software at Tesla Semi']) assert.deepEqual(parseBio(bio), [{ companyId: 'tesla', role: 'Software', evidence: bio }], bio);
  assert.deepEqual(parseBio('Semi + Optimus Work @Tesla').map(item => [item.companyId, item.role]), [['tesla', 'Semi + Optimus Work']]);
  assert.deepEqual(parseBio('Software for Semi @Tesla').map(item => [item.companyId, item.role]), [['tesla', 'Software']]);
  assert.deepEqual(parseBio('Software for Semi @OpenAI'), []);
  assert.deepEqual(parseBio('Semi @Tesla | Engineer @OpenAI').map(item => [item.companyId, item.role]), [['tesla', 'Semi'], ['openai', 'Engineer']]);
  assert.deepEqual(parseBio('Semi @Tesla (former), Engineer @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
  assert.equal(parseBio('Optimus @Tesla')[0]?.role, 'Optimus');
});

test('Dots and MTS remain literal stated labels with explicit current company bindings', () => {
  for (const [phrase, role] of [['Dots', 'Dots'], ['dots', 'Dots'], ['DOTS', 'Dots'], ['MTS', 'MTS'], ['mts', 'MTS'], ['MtS', 'MTS']]) {
    for (const [binding, companyId] of [[' @ Meta', 'meta'], ['@OpenAI', 'openai'], [' at Tesla', 'tesla'], ['\n@OpenAI', 'openai']]) {
      const bio = `${phrase}${binding}`;
      const result = parseBio(bio);
      assert.deepEqual(result, [{ companyId, role, evidence: bio }], bio);
      assert.equal(formatRoleLabel(result[0].role!), role, bio);
    }
  }
  assert.deepEqual(parseBio('MTS @OpenAI | Dots @Meta').map(item => [item.companyId, item.role]), [['openai', 'MTS'], ['meta', 'Dots']]);
  for (const label of ['Dots', 'MTS']) {
    for (const prefix of ['Former', 'ex-', 'Previously', 'Future', 'Incoming', 'fan of', 'customer of', 'investor in', 'using', 'My', 'Reading about']) {
      const phrase = `${prefix}${prefix.endsWith('-') ? '' : ' '}${label}`;
      assert.deepEqual(parseBio(`${phrase} @OpenAI`), [], phrase);
    }
    for (const suffix of [' (former)', ' (future)', ' (Ambassador)', ' tools', ' fan']) assert.deepEqual(parseBio(`${label} @OpenAI${suffix}`), [], `${label}${suffix}`);
    for (const phrase of [`Future ${label}`, `fan of ${label}`, `${label} Ambassador`]) assert.deepEqual(parseBio(`${phrase}\n@OpenAI`), [], phrase);
    assert.deepEqual(parseBio(label), [], label);
  }
  for (const bio of ['Connect the Dots @Meta', 'Playing Dots @Meta', 'MTS for fun @OpenAI', 'Interested in MTS @OpenAI', 'Dots using @OpenAI', 'MTS at home']) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(parseBio('Connect the Dots | Engineer @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
  assert.deepEqual(parseBio('MTS @OpenAI (former), Engineer @Meta').map(item => [item.companyId, item.role]), [['meta', 'Engineer']]);
});

test('complete positive professional phrases admit productive heads and domains, not arbitrary personal labels', () => {
  for (const [phrase, role] of [
    ['Technical Writer', 'Technical Writer'], ['Program Manager', 'Program Manager'],
    ['QA Analyst', 'QA Analyst'], ['Support Operations', 'Support Operations'],
    ['Account Executive', 'Account Executive'], ['Trust & Safety', 'Trust & Safety'],
    ['Staff Platform Engineer', 'Staff Platform Engineer'], ['Avionics', 'Avionics'],
  ]) {
    assert.equal(parseBio(`${phrase} @OpenAI`)[0]?.role, role, phrase);
    assert.equal(parseBio(`${phrase} at Helio Dynamics`)[0]?.role, role, phrase);
  }
  for (const phrase of ['Weekend warrior', 'Dad of two', 'Interested in AI', 'Night owl', 'Cat parent', 'Book club member', 'Casual tinkerer', 'Avid reader', 'Gadget collector', 'Subscriber', 'Hobbyist', 'Interested in AI Engineer', 'Reading about Engineer', 'I love Product Manager', 'My Product Manager', 'Love Product Manager', 'Great experience', 'Excellent support', 'Wonderful services', 'Developer great experience', 'Great design', 'Great AI']) {
    for (const binding of ['@OpenAI', 'at @ChatGPT', 'at Helio Dynamics']) assert.deepEqual(parseBio(`${phrase} ${binding}`), [], `${phrase} ${binding}`);
  }
  assert.deepEqual(parseBio('Currently at @OpenAI | Weekend warrior').map(item => [item.companyId, item.role]), [['openai', undefined]]);
  assert.deepEqual(parseBio('Hobbyist at @ChatGPT'), []);
});

test('customer client and investor nouns modify professional function heads but not consumer relationships', () => {
  for (const role of ['Customer Support', 'Customer Experience', 'Client Services', 'Client Support', 'Investor Relations', 'Customer Support Engineer', 'Senior Client Services Manager', 'Client Journey Designer', 'Customer Loyalty Manager', 'Technical Support', 'User Experience']) {
    assert.equal(parseBio(`${role} @OpenAI`)[0]?.role, role, role);
    assert.equal(parseBio(`${role} at Helio Dynamics`)[0]?.role, role, role);
  }
  for (const phrase of ['Customer of', 'Client of', 'Investor in', 'Customer', 'Subscriber to', 'Client interested in', 'Investor looking at']) assert.deepEqual(parseBio(`${phrase} @OpenAI`), [], phrase);
  assert.deepEqual(parseBio('Customer Support @OpenAI, formerly Client Services @Google').map(item => [item.companyId, item.role]), [['openai', 'Customer Support']]);
});

test('Creator modifies complete professional functions across explicit company bindings', () => {
  for (const [phrase, role] of [
    ['creator product', 'Creator Product'], ['Creator Operations', 'Creator Operations'],
    ['creator experience', 'Creator Experience'], ['Senior Creator Product', 'Senior Creator Product'],
    ['Head of Creator Product', 'Head of Creator Product'],
  ]) {
    for (const [binding, companyId] of [['@X', 'x'], ['at X', 'x'], ['@OpenAI', 'openai'], ['at Helio Dynamics', 'name:helio%20dynamics']]) {
      const bio = `${phrase} ${binding}`;
      assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role, item.evidence]), [[companyId, role, bio]], bio);
    }
  }
  const affiliation = parseBio('creator product @X')[0]!;
  assert.equal(resolveCompany(affiliation)?.logo, undefined);
  assert.deepEqual(parseBio('Creator Product @X & @OpenAI').map(item => [item.companyId, item.role]), [['x', 'Creator Product'], ['openai', 'Creator Product']]);
  assert.deepEqual(parseBio('@X'), [{ companyId: 'x', evidence: '@X' }]);
});

test('Creator alone, personal brands, slogans and consumer contexts do not imply a company job', () => {
  for (const phrase of [
    'Creator', 'Content Creator', 'Digital Creator', 'Creator economy enthusiast',
    'Creator fan', 'Creator Product fan', 'Creator great experience', 'Great Creator Product',
    'Creator personal brand', 'Creator of products', 'Creator using Product',
    'I use Creator Product', 'Building with Creator Product', 'Love Creator Product',
    'Get Creator Product',
  ]) {
    for (const binding of ['@X', 'at X', '@OpenAI', 'at Helio Dynamics']) {
      const bio = `${phrase} ${binding}`;
      assert.deepEqual(parseBio(bio), [], bio);
    }
  }
  for (const bio of ['Creator Product with @X', 'Creator Product using @X', 'Creator Product @X tools', 'Creator Product @X API wrappers', 'Creator Product @X (fan)', 'Creator Product X']) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(parseBio('Creator | @X'), [{ companyId: 'x', evidence: '@X' }]);
  assert.deepEqual(parseBio('Digital Creator | Engineer @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
  assert.deepEqual(parseBio('Creator, Product @X'), []);
  assert.deepEqual(parseBio('Creator, Product at X').map(item => [item.companyId, item.role]), [['x', 'Product']]);
});

test('Creator work functions retain history future and ambassador exclusions', () => {
  for (const bio of [
    'Former Creator Product @X', 'ex-Creator Product @X', 'Previously Creator Product @X',
    'Future Creator Product @X', 'Incoming Creator Product @X',
    'Creator Product @X (former)', 'Creator Product @X (ex)', 'Creator Product @X (previously)',
    'Creator Product @X (future)', 'Creator Product @X (2019–2022)',
    'Creator Product @X. (former)', 'Creator Product @X. (incoming)',
    'Creator Product Ambassador @X', 'Creator Product @X Community Ambassador',
    'Creator Product @X, Community Ambassador', 'Creator Product @X (Ambassador)',
    'Creator Product @X & @OpenAI (former)',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(parseBio('Former Creator Product @X, now Engineer @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
});

test('Creator functions own their company claim without borrowing or erasing independent roles', () => {
  for (const separator of [', ', ' and ', '; ', ' | ']) {
    for (const [left, right, expected] of [
      ['Creator Product @X', 'Engineer @OpenAI', [['x', 'Creator Product'], ['openai', 'Engineer']]],
      ['Engineer @OpenAI', 'Creator Product @X', [['openai', 'Engineer'], ['x', 'Creator Product']]],
      ['Engineer @OpenAI', '@X Creator Product', [['openai', 'Engineer']]],
      ['Engineer @OpenAI', 'Creator fan @X', [['openai', 'Engineer']]],
      ['Creator Product @X (former)', 'Engineer @OpenAI', [['openai', 'Engineer']]],
      ['Creator Product @X (future)', 'Engineer @OpenAI', [['openai', 'Engineer']]],
      ['Creator Product @X', 'Community Ambassador @Google', [['x', 'Creator Product']]],
      ['Community Ambassador @Google', 'Creator Product @X', [['x', 'Creator Product']]],
    ] as const) {
      const bio = `${left}${separator}${right}`;
      assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), expected, bio);
    }
  }
  assert.deepEqual(parseBio('Creator Product @X | Content Creator | Research @Meta').map(item => [item.companyId, item.role]), [['x', 'Creator Product'], ['meta', 'Research']]);
  assert.deepEqual(parseBio('Creator Product @X, formerly Engineer @Google').map(item => [item.companyId, item.role]), [['x', 'Creator Product']]);
  assert.deepEqual(parseBio('Creator Product @X, I create parody videos').map(item => [item.companyId, item.role]), [['x', 'Creator Product']]);
});

test('Partner remains a professional job head with company bindings, not a personal partner-of statement', () => {
  assert.equal(parseBio('Partner @a16z')[0]?.role, 'Partner');
  assert.deepEqual(parseBio('Partner at Northstar Labs').map(item => [item.companyId, item.role]), [['name:northstar%20labs', 'Partner']]);
  assert.equal(parseBio('Senior Partner @a16z')[0]?.role, 'Senior Partner');
  for (const bio of ['partner of @person', 'my partner @person', 'Former Partner @a16z', 'Incoming Partner at Northstar Labs']) assert.deepEqual(parseBio(bio), [], bio);
});

test('ambiguous Partner and Owner titles require formal business modifiers across all bindings', () => {
  for (const role of ['Partner', 'Senior Partner', 'Managing Partner', 'General Partner', 'Operating Partner', 'Venture Partner', 'Equity Partner', 'Founding Partner', 'Owner', 'Product Owner', 'Business Owner', 'Senior Product Owner']) {
    assert.equal(parseBio(`${role} @a16z`)[0]?.role, role, role);
    assert.equal(parseBio(`${role} at @ChatGPT`)[0]?.companyId, 'openai', role);
  }
  for (const role of ['Life Partner', 'Romantic Partner', 'Account Owner']) {
    for (const binding of ['@OpenAI', 'at @ChatGPT', 'at Northstar Labs']) assert.deepEqual(parseBio(`${role} ${binding}`), [], `${role} ${binding}`);
  }
  for (const bio of ['Former Product Owner @OpenAI', 'Incoming Managing Partner at @ChatGPT', 'my partner @person', 'partner of @person']) assert.deepEqual(parseBio(bio), [], bio);
});

test('account disclaimers are explicit while unrelated writing and review interests do not erase work', () => {
  for (const interest of ['I write satire', 'I read science fiction', 'fighting fake reviews', 'fighting fake news', 'I create parody videos', 'reading fictional stories', 'I investigate whether this account is fake', 'Research on whether my account is fictional', 'I write satire about a fake account']) {
    const bio = `Engineer @OpenAI | ${interest}`;
    assert.deepEqual(parseBio(bio), [{ companyId: 'openai', role: 'Engineer', evidence: 'Engineer @OpenAI' }], interest);
  }
  for (const disclaimer of ['parody account', 'satire profile', 'my account is fictional', "I'm a parody account", 'fake account', 'parody']) assert.deepEqual(parseBio(`Engineer @OpenAI | ${disclaimer}`), [], disclaimer);
  for (const qualifier of ['fake', 'parody', 'fictional', 'just kidding']) {
    assert.deepEqual(parseBio(`Engineer @OpenAI (${qualifier})`), [], qualifier);
    assert.deepEqual(parseBio(`Engineer @OpenAI (${qualifier}), Research @Meta`).map(item => item.companyId), ['meta'], qualifier);
  }
});

test('incidental disclaimer vocabulary has equivalent comma, clause, and sentence suffix semantics', () => {
  const separators = [', ', ' | ', '; ', '\n', '. ', ' • '];
  const interests = ['I write satire', 'fighting fake reviews', 'satire writer', 'I create parody videos', 'I read science fiction', 'satirical stories', 'I investigate whether this account is fake', 'Customer Support', 'I do not write satire', 'I am not interested in satire', "I'm not a parody fan"];
  for (const separator of separators) {
    for (const interest of interests) {
      const bio = `Engineer @OpenAI${separator}${interest}`;
      assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['openai', 'Engineer']], bio);
    }
    for (const qualifier of ['fake', 'parody account', 'fake role', 'fake affiliation', 'not really Engineer', 'satirical account', 'this affiliation is fake', 'I am not affiliated', 'I am not really an engineer', 'I am a fake engineer']) {
      const bio = `Engineer @OpenAI${separator}${qualifier}`;
      assert.deepEqual(parseBio(bio), [], bio);
    }
  }
  for (const claim of ['Engineer @prismworks', 'Product @ChatGPT']) {
    const before = parseBio(claim);
    for (const interest of interests) assert.deepEqual(parseBio(`${claim}, ${interest}`).map(item => [item.companyId, item.role]), before.map(item => [item.companyId, item.role]), `${claim}, ${interest}`);
  }
  assert.deepEqual(parseBio('Engineer @OpenAI, I write satire | Research @Meta').map(item => [item.companyId, item.role]), [['openai', 'Engineer'], ['meta', 'Research']]);
  assert.deepEqual(parseBio('Engineer @OpenAI, Research @Meta').map(item => [item.companyId, item.role]), [['openai', 'Engineer'], ['meta', 'Research']]);
  assert.deepEqual(parseBio('Engineer @OpenAI | Research @Meta | this affiliation is fake').map(item => item.companyId), ['openai']);
  assert.deepEqual(parseBio('Engineer @OpenAI (fake role), Research @Meta').map(item => item.companyId), ['meta']);
  assert.deepEqual(parseBio('Engineer @OpenAI, formerly Research @Meta').map(item => item.companyId), ['openai']);
});

test('explicit company denials revoke contradictory affiliations in either clause order', () => {
  const separators = [' | ', '; ', '\n', '\r\n', ' • ', '. ', ', '];
  const denials = ['not affiliated with OpenAI', 'I am not affiliated with @OpenAI', 'no longer at OpenAI', 'not at @OpenAI anymore', 'not employed by OpenAI', 'I do not work at OpenAI', "I don't work for @OpenAI", 'unaffiliated with OpenAI'];
  for (const separator of separators) {
    for (const denial of denials) {
      for (const bio of [`Engineer at OpenAI${separator}${denial}`, `${denial}${separator}Engineer at OpenAI`]) {
        assert.deepEqual(parseBio(bio), [], bio);
      }
    }
  }
  for (const claim of ['OpenAI', 'Engineer @prismworks', 'Engineer at Nebula Works']) {
    const company = claim === 'OpenAI' ? 'OpenAI' : claim.replace(/^Engineer (?:at )?/, '');
    assert.deepEqual(parseBio(`${claim} | no longer at ${company}`), [], claim);
  }
  const cache = new BioCache();
  cache.restore([{ handle: 'denial_fixture', bio: 'Engineer at OpenAI | not affiliated with OpenAI', observedAt: 1_000 }], 1_000);
  assert.deepEqual(cache.get('denial_fixture', 1_000)?.affiliations, []);
});

test('company denials stay local and do not reinterpret former titles, third parties or locations', () => {
  assert.deepEqual(ids('Engineer at OpenAI | Designer at Figma | not affiliated with OpenAI'), ['figma']);
  assert.deepEqual(ids('Engineer at OpenAI | not affiliated with OpenAI and Designer at Figma'), ['figma']);
  assert.deepEqual(ids('Engineer at OpenAI | not affiliated with Stripe'), ['openai']);
  assert.deepEqual(ids('Engineer at OpenAI | Engineer at Stripe | not affiliated with OpenAI and Stripe'), []);
  for (const aside of ['formerly Researcher at OpenAI', 'my friend is not affiliated with OpenAI', 'not at OpenAI conference', 'not at OpenAI headquarters', 'I write about people not affiliated with OpenAI', 'https://example.com/not-at-OpenAI']) {
    const bio = `Engineer at OpenAI | ${aside}`;
    assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['openai', 'Engineer']], bio);
  }
});

test('recruitment requests are not claims about the bio owner', () => {
  for (const bio of [
    'Looking for a Software Engineer at OpenAI',
    'Hiring Software Engineer at OpenAI',
    'Currently hiring a Software Engineer at OpenAI',
    'Seeking a Software Engineer at @OpenAI',
    'Recruiting for an engineer at @OpenAI',
    'Hiring engineers at OpenAI and Apple',
  ]) assert.deepEqual(ids(bio), [], bio);
  assert.deepEqual(ids('Hiring Software Engineer at OpenAI, Designer at Figma'), ['figma']);
  assert.deepEqual(ids('Engineer at OpenAI, hiring a Designer at Figma'), ['openai']);
  assert.deepEqual(parseBio('Recruiter at OpenAI').map(item => item.role), ['Recruiter']);
  assert.deepEqual(parseBio('Hiring Manager at OpenAI').map(item => item.role), ['Hiring Manager']);
  assert.deepEqual(parseBio('Technical Recruiting Lead at OpenAI').map(item => item.role), ['Technical Recruiting Lead']);
});

test('short explicit former-work asides qualify only the claim they follow', () => {
  for (const aside of ['(not anymore)', '[NOT ANY MORE!]', '(not any longer.)']) {
    const claim = `Engineer at OpenAI ${aside}`;
    assert.deepEqual(parseBio(claim), [], claim);
    assert.deepEqual(ids(`Designer at Figma, ${claim}`), ['figma'], claim);
    assert.deepEqual(ids(`${claim}, Designer at Figma`), ['figma'], claim);
  }
  assert.deepEqual(ids('Engineer at OpenAI, not anymore, Designer at Figma'), ['figma']);
  for (const aside of ['(not annoyed anymore)', '(not anymore my favourite hobby)', 'I do not travel anymore']) {
    const bio = `Engineer at OpenAI, ${aside}`;
    assert.deepEqual(ids(bio), ['openai'], bio);
  }
  const cache = new BioCache();
  const bio = 'Engineer at OpenAI (not anymore)';
  cache.restore([{ handle: 'former_worker', bio, bioHash: hashBio(bio), observedAt: 100,
    affiliations: [{ companyId: 'openai', role: 'Engineer', evidence: bio }] }], 200);
  assert.deepEqual(cache.get('former_worker', 200)?.affiliations, []);
});

test('inflected account-disclaimer adjectives share scoped assertion and own-claim behavior', () => {
  for (const adjective of ['satire', 'satirical', 'parody', 'parodic']) {
    assert.deepEqual(parseBio(`${adjective} account | Engineer at @OpenAI`), [], adjective);
    assert.deepEqual(parseBio(`My account is ${adjective} | Engineer @OpenAI`), [], adjective);
    assert.deepEqual(parseBio(`Engineer @OpenAI (${adjective})`), [], adjective);
    assert.deepEqual(parseBio(`Engineer @OpenAI, (${adjective}), Research @Meta`).map(item => item.companyId), ['meta'], adjective);
  }
  for (const interest of ['I write satirical stories', 'I create parodic sketches', 'Satirical stories', 'I investigate whether this account is satirical']) {
    assert.deepEqual(parseBio(`Engineer @OpenAI | ${interest}`).map(item => item.companyId), ['openai'], interest);
  }
});

test('shared semantic aliases bind whole functions and preserve seniority and evidence', () => {
  for (const alias of ['DX', 'DevEx', 'dev ex', 'developer experience']) {
    const bio = `${alias}, SDKs, Tools @OpenAI`;
    assert.deepEqual(parseBio(bio), [{ companyId: 'openai', role: 'Developer Experience', evidence: bio }]);
    assert.equal(parseBio(`${alias} at Helio Dynamics`)[0]?.role, 'Developer Experience');
  }
  for (const [phrase, role] of [
    ['Sr. SWE', 'Senior Software Engineer'], ['Staff DevEx', 'Staff Developer Experience'],
    ['Principal dev ex', 'Principal Developer Experience'], ['Lead product mgr', 'Lead Product Manager'],
    ['Founding research scientist', 'Founding Research Scientist'], ['Head of dev ex', 'Head of Developer Experience'],
  ]) assert.equal(parseBio(`${phrase} @OpenAI`)[0]?.role, role, phrase);
  for (const acronym of ['PM', 'SE', 'DS', 'PD']) assert.equal(parseBio(`${acronym.toLowerCase()} @OpenAI`)[0]?.role, acronym);
  for (const bio of ['DX', 'Former DX @OpenAI', 'Future DevEx @OpenAI', 'DX fan @OpenAI', 'Using dev ex @OpenAI']) assert.deepEqual(parseBio(bio), [], bio);
  const cache = new BioCache();
  const bio = 'sr. swe @OpenAI';
  const observation = cache.observe('alias_person', bio, 100);
  assert.equal(observation.bio, bio);
  assert.equal(observation.bioHash, hashBio(bio));
  assert.equal(observation.affiliations[0].evidence, bio);
  assert.equal(observation.affiliations[0].role, 'Senior Software Engineer');
});

test('explicit current-work bindings survive without inventing a role', () => {
  for (const bio of ['Currently at @OpenAI', 'I work at @OpenAI', 'Working at OpenAI']) assert.deepEqual(parseBio(bio), [{ companyId: 'openai', evidence: bio }]);
  const dynamic = parseBio('Currently at Helio Dynamics')[0];
  assert.equal(dynamic.companyId, 'name:helio%20dynamics');
  assert.equal(dynamic.role, undefined);
  for (const bio of ['Working as @OpenAI', 'Good vibes only @OpenAI', 'World traveler @OpenAI', 'Not working at OpenAI']) assert.deepEqual(parseBio(bio), [], bio);
});

test('bound comma work-area lists stay useful without promoting consumer prose', () => {
  for (const [bio, role] of [
    ['Plugins, MCP, Skills at @OpenAI.', 'Plugins, MCP, Skills'],
    ['Safety, Alignment, Evals at @OpenAI', 'Safety, Alignment, Evals'],
    ['hardware, audio at @northstarworks', 'hardware, Audio'],
  ]) assert.equal(parseBio(bio)[0]?.role, role, bio);
  const bio = 'Plugins, MCP, Skills at @OpenAI.\n\nPrev Director of Engineering @Shopify, co-founder and CEO @Stellate (acq. by Shopify), co-creator of styled-components.';
  assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['openai', 'Plugins, MCP, Skills']]);
  assert.equal(parseBio('DX, SDKs, Tools at @OpenAI')[0]?.role, 'Developer Experience');
  for (const text of ['fan of, Codex at @OpenAI', 'using, API at @OpenAI', 'Former Safety, Evals at @OpenAI', 'Safety, client of at @OpenAI']) assert.deepEqual(parseBio(text), [], text);
});

test('professional relationship words and compound titles retain meaning while actual consumers abstain', () => {
  for (const role of ['Customer Engineer', 'Customer Success', 'Investor Relations']) assert.equal(parseBio(`${role} @OpenAI`)[0]?.role, role);
  assert.equal(parseBio('Founder & CEO @northstarworks')[0]?.role, 'Founder & CEO');
  assert.deepEqual(parseBio('Engineer at Apple & Google').map(item => [item.companyId, item.role]), [['apple', 'Engineer'], ['google', 'Engineer']]);
  assert.deepEqual(ids('Engineer at Cedar & Stone'), ['name:cedar%20%26%20stone']);
  assert.deepEqual(parseBio('Engineer @OpenAI | Science fiction writer').map(item => item.companyId), ['openai']);
  for (const bio of ['Customer of @OpenAI', 'Investor in @OpenAI', 'Customer Engineer fan @OpenAI', 'Engineer @OpenAI | parody account']) assert.deepEqual(parseBio(bio), [], bio);
});

test('professional function plus title preserves the complete claim and its qualifiers', () => {
  for (const [bio, role] of [
    ['Customer Success Engineer at @OpenAI', 'Customer Success Engineer'],
    ['Customer Success Manager at @prismworks', 'Customer Success Manager'],
    ['Investor Relations Manager at @Stripe', 'Investor Relations Manager'],
    ['Senior Customer Success Manager @OpenAI', 'Senior Customer Success Manager'],
    ['Staff Investor Relations Director at Helio Dynamics', 'Staff Investor Relations Director'],
    ['Sr. Customer Success Engineer @prismworks', 'Senior Customer Success Engineer'],
    ['customer success manager @OpenAI', 'Customer Success Manager'],
  ]) assert.equal(parseBio(bio)[0]?.role, role, bio);
  for (const bio of [
    'Customer of @OpenAI', 'Investor in @Stripe', 'Using Customer Success Manager @OpenAI',
    'Customer Success Manager fan @OpenAI', 'Investor Relations Manager client of @Stripe',
    'Former Customer Success Engineer @OpenAI', 'Incoming Investor Relations Manager @Stripe',
  ]) assert.deepEqual(parseBio(bio), [], bio);
});

test('mixed registered and unknown ampersand employers stay separate without splitting real organization names', () => {
  for (const bio of ['Engineer at OpenAI & Helio Dynamics', 'Engineer at Helio Dynamics & OpenAI']) {
    const parsed = parseBio(bio);
    const expected = bio.startsWith('Engineer at OpenAI') ? ['openai', 'name:helio%20dynamics'] : ['name:helio%20dynamics', 'openai'];
    assert.deepEqual(parsed.map(item => item.companyId), expected);
    assert.deepEqual(parsed.map(item => item.role), ['Engineer', 'Engineer']);
    const dynamic = parsed.find(item => item.companyId.startsWith('name:'))!;
    assert.equal(resolveCompany(dynamic)?.name, 'Helio Dynamics');
    assert.equal(resolveCompany(dynamic)?.logo, undefined);
    assert.equal(dynamic.evidence, bio);
  }
  assert.deepEqual(ids('Engineer at Smith & Jones'), ['name:smith%20%26%20jones']);
  assert.deepEqual(ids('Engineer at Apple Tree Labs'), ['name:apple%20tree%20labs']);
  assert.deepEqual(ids('Engineer at OpenAI Labs & Helio Dynamics'), ['name:openai%20labs%20%26%20helio%20dynamics']);
  assert.equal(resolveCompany({ companyId: 'name:helio%20dynamics', role: 'Engineer', evidence: 'I admire Helio Dynamics', company: { name: 'Helio Dynamics' } }), undefined);
  assert.equal(resolveCompany({ companyId: 'name:helio', role: 'Engineer', evidence: 'Engineer at Helio Dynamics', company: { name: 'Helio' } }), undefined);
  for (const bio of ['Engineer at OpenAI & Smith & Jones', 'Engineer at Smith & Jones & OpenAI']) {
    const parsed = parseBio(bio);
    assert.equal(parsed.length, 2);
    assert.deepEqual(new Set(parsed.map(item => item.companyId)), new Set(['openai', 'name:smith%20%26%20jones']));
    const dynamic = parsed.find(item => item.companyId.startsWith('name:'))!;
    assert.equal(resolveCompany(dynamic)?.name, 'Smith & Jones');
    assert.equal(resolveCompany(dynamic)?.logo, undefined);
  }
  for (const bio of ['Product at ChatGPT & OpenAI', 'Product at OpenAI & ChatGPT']) {
    const parsed = parseBio(bio);
    assert.deepEqual(parsed, [{ companyId: 'openai', role: 'Product', evidence: bio }]);
    assert.equal(resolveCompany(parsed[0])?.name, 'OpenAI');
  }
  assert.deepEqual(parseBio('Product user at ChatGPT & OpenAI'), []);
});

test('context-required product identities resolve to their parent only for explicit current work claims', () => {
  const bio = 'product @chatgpt, people-first';
  assert.deepEqual(parseBio(bio), [{ companyId: 'openai', role: 'Product', evidence: bio }]);
  assert.equal(parseBio('Engineering at ChatGPT')[0]?.companyId, 'openai');
  assert.equal(parseBio('Product at ChatGPT')[0]?.role, 'Product');
  assert.equal(parseBio('ChatGPT @OpenAI')[0]?.role, 'ChatGPT');
  assert.deepEqual(parseBio('Plugins, MCP, Skills at @ChatGPT').map(item => [item.companyId, item.role]), [['openai', 'Plugins, MCP, Skills']]);
  assert.deepEqual(parseBio('head of design @x & @spacexsi').map(item => [item.companyId, item.role]), [['x', 'Head of Design'], ['xsi', 'Head of Design']]);
  assert.deepEqual(parseBio('Engineer @SpaceX').map(item => [item.companyId, item.role]), [['spacex', 'Engineer']]);
  for (const text of ['@ChatGPT', 'ChatGPT', 'using @ChatGPT', 'fan of @ChatGPT', 'Product user @ChatGPT', 'Former Product @ChatGPT', 'Future Product at ChatGPT']) assert.deepEqual(parseBio(text), [], text);
});

test('explicit affiliations admit unseen organizations and work areas without a registry entry', () => {
  for (const [bio, companyId, role, name, handle] of [
    ['Principal Engineer at Helio Dynamics', 'name:helio%20dynamics', 'Principal Engineer', 'Helio Dynamics', undefined],
    ['Robotics @northstarworks', 'handle:northstarworks', 'Robotics', 'northstarworks', 'northstarworks'],
    ['Hardware Systems at Meridian Labs', 'name:meridian%20labs', 'Hardware Systems', 'Meridian Labs', undefined],
    ['Head of Growth at Bright Harbor', 'name:bright%20harbor', 'Head of Growth', 'Bright Harbor', undefined],
    ['Réseaux Engineer at Élan Labs', 'name:%C3%A9lan%20labs', 'Réseaux Engineer', 'Élan Labs', undefined],
  ]) assert.deepEqual(parseBio(bio!), [{ companyId, role, evidence: bio, company: { name, ...(handle ? { handle } : {}) } }]);
  assert.deepEqual(parseBio('Trust & Safety @OpenAI'), [{ companyId: 'openai', role: 'Trust & Safety', evidence: 'Trust & Safety @OpenAI' }]);
  assert.deepEqual(parseBio('audio tools @OpenAI').map(item => item.role), ['Audio tools']);
  assert.deepEqual(parseBio('API @Stripe').map(item => item.role), ['API']);
  assert.deepEqual(ids('Robotics @NORTHSTARWORKS'), ['handle:northstarworks']);
  assert.deepEqual(parseBio('Engineer at Bright Harbor • Advisor at Valley Robotics').map(item => [item.companyId, item.role]), [['name:bright%20harbor', 'Engineer'], ['name:valley%20robotics', 'Advisor']]);
  assert.deepEqual(parseBio('Former Robotics @northstarworks, now Hardware at Helio Dynamics').map(item => [item.companyId, item.role]), [['name:helio%20dynamics', 'Hardware']]);
  assert.deepEqual(parseBio('Robotics @northstarworks (former), Safety @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Safety']]);
  assert.deepEqual(ids('Engineer at OpenAI Labs'), ['name:openai%20labs']);
  assert.equal(resolveCompany(parseBio('Engineer at OpenAI Labs')[0])?.logo, undefined);
  assert.deepEqual(parseBio('Engineer at OpenAI API wrappers'), []);
});

test('generic organization admission does not promote bare names, places, relationships, tools or URLs', () => {
  for (const bio of [
    '@northstarworks', 'northstarworks', 'Helio Dynamics', 'at Helio Dynamics', 'Robotics',
    'Engineer at home', 'Engineer at Home', 'Engineer at School', 'Engineer at Sea',
    'Using @northstarworks', 'I use Robotics @northstarworks', 'fan of @northstarworks',
    'Robotics fan @northstarworks', 'investor in @northstarworks', 'client of @northstarworks',
    'Robotics with @northstarworks', 'Robotics about @northstarworks', 'Love @northstarworks',
    'Building @northstarworks', 'Not Robotics @northstarworks', 'Incoming Robotics @northstarworks',
    'Former Robotics at Helio Dynamics', 'Robotics @northstarworks (2019–2022)',
    'Robotics @northstarworks. (fan)', 'Robotics @northstarworks. (parody)',
    'https://example.com/Robotics @northstarworks', 'Research @Meta, using, Robotics @northstarworks',
    'Robotics at https://HelioDynamics.com', 'Robotics at <Helio>',
  ]) {
    const parsed = parseBio(bio);
    assert.ok(!parsed.some(item => item.companyId !== 'meta'), bio);
  }
  assert.deepEqual(parseBio('Research @Meta, Robotics @northstarworks').map(item => [item.companyId, item.role]), [['meta', 'Research'], ['handle:northstarworks', 'Robotics']]);
  assert.deepEqual(parseBio('Robotics @northstarworks, formerly Safety @neworg').map(item => item.companyId), ['handle:northstarworks']);
});

test('slogans and imperatives cannot become work labels while real ownership remains explicit', () => {
  for (const bio of [
    'Get better at X', 'Get better at Founder Mode', 'Get better at OpenAI',
    'Help Engineer @OpenAI', 'Make developer tools @northstarworks',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  assert.equal(parseBio('Founder @northstarworks')[0]?.role, 'Founder');
  assert.equal(parseBio('Co-founder of Helio Dynamics')[0]?.role, 'Co-founder');
  assert.deepEqual(parseBio('OpenAI'), [{ companyId: 'openai', evidence: 'OpenAI' }]);
  assert.deepEqual(parseBio('OpenAI | Get better at Founder Mode'), [{ companyId: 'openai', evidence: 'OpenAI' }]);
  assert.deepEqual(parseBio('Voice Mode @OpenAI'), []);
  assert.deepEqual(parseBio('Human Interface @northstarworks').map(item => item.role), ['Human Interface']);
});

test('neutral mode wording drops the role independently of its current company binding', () => {
  const bio = 'founder mode @OpenAI | ex @huggingface | F1 fan | *opinions my own';
  assert.deepEqual(parseBio(bio), [{ companyId: 'openai', evidence: 'founder mode @OpenAI' }]);
  for (const [claim, id] of [
    ['Founder Mode at OpenAI', 'openai'], ['CEO mode @northstarworks', 'handle:northstarworks'],
    ['Founder Mode at Helio Dynamics', 'name:helio%20dynamics'],
  ]) {
    const result = parseBio(claim!);
    assert.equal(result.length, 1, claim); assert.equal(result[0].companyId, id); assert.equal(result[0].role, undefined);
    assert.ok(resolveCompany(result[0]), claim);
  }
  assert.deepEqual(parseBio('Research @Meta, founder mode @OpenAI').map(a => [a.companyId, a.role]), [['meta', 'Research'], ['openai', undefined]]);
  assert.deepEqual(parseBio('founder mode @OpenAI and @AnthropicAI').map(a => [a.companyId, a.role]), [['openai', undefined], ['anthropic', undefined]]);
  for (const claim of [
    'founder mode', 'founder mode OpenAI', 'Former founder mode @OpenAI', 'Incoming CEO mode @OpenAI',
    'founder mode @OpenAI (former)', 'founder mode @OpenAI (2019–2022)', 'Not founder mode @OpenAI',
    'founder mode fan @OpenAI', 'Using founder mode @OpenAI', 'Investor in founder mode @OpenAI',
    'founder mode with OpenAI', 'founder mode about @OpenAI', 'Get better at OpenAI',
    'Building with OpenAI', 'https://example.com/founder-mode @OpenAI',
  ]) assert.deepEqual(parseBio(claim), [], claim);
  assert.deepEqual(parseBio('OpenAI and @unknown_person'), []);
});

test('cache reparse restores company-only claims from previously rejected mode bios without changing observation time', () => {
  const bio = 'founder mode @OpenAI | ex @huggingface';
  const cache = new BioCache();
  cache.restore([{ handle: 'mode_owner', bio, bioHash: hashBio(bio), observedAt: 1000, affiliations: [] }], 1100);
  assert.deepEqual(cache.get('mode_owner', 1100)?.affiliations, [{ companyId: 'openai', evidence: 'founder mode @OpenAI' }]);
  assert.equal(cache.get('mode_owner', 1100)?.observedAt, 1000);
  cache.clear(); assert.equal(cache.get('mode_owner', 1100), undefined);
  assert.equal(cache.observe('mode_owner', bio, 1200).affiliations[0].role, undefined);
});

test('Unicode work-clause separators preserve explicit areas, flags and former-list scope', () => {
  const bio = 'Building joyfully⋅ Codex App @OpenAI 🇵🇷';
  assert.deepEqual(parseBio(bio), [{ companyId: 'openai', role: 'Codex App', evidence: 'Codex App @OpenAI 🇵🇷' }]);
  for (const separator of ['•', '·', '⋅', '∙', '‧', '‣', '⁃']) {
    assert.deepEqual(parseBio(`Building joyfully${separator}Codex App @OpenAI 🇵🇷`).map(item => [item.companyId, item.role]), [['openai', 'Codex App']]);
    assert.deepEqual(parseBio(`Former Research @Google${separator}@OpenAI`), []);
    assert.deepEqual(parseBio(`Research @Meta${separator}formerly Engineer @OpenAI`).map(item => item.companyId), ['meta']);
    assert.deepEqual(parseBio(`https://example.com/${separator}Codex @OpenAI`), []);
    assert.deepEqual(parseBio(`Research @Meta, https://example.com/${separator}API @OpenAI`).map(item => item.companyId), ['meta']);
  }
  assert.deepEqual(parseBio('Building with OpenAI'), []);
  assert.deepEqual(parseBio('Building with @OpenAI 🇵🇷'), []);
});

test('verified team handles normalize to their parent and deduplicate an identical work area', () => {
  const bio = 'Human Interface @TeslaEnergy @TeslaCharging | The things that make you strange are the things that make you powerful 🏳️‍🌈 | chaotic good';
  assert.deepEqual(parseBio(bio), [{ companyId: 'tesla', role: 'Human Interface', evidence: 'Human Interface @TeslaEnergy @TeslaCharging' }]);
  assert.equal(resolveCompany(parseBio(bio)[0])?.logo, undefined);
  for (const text of ['Tesla', '@Tesla', '@TeslaEnergy', '@TeslaCharging']) {
    assert.deepEqual(parseBio(text), [{ companyId: 'tesla', evidence: text }]);
  }
  assert.deepEqual(parseBio('Founder @TeslaEnergy').map(item => [item.companyId, item.role]), [['tesla', 'Founder']]);
  assert.deepEqual(parseBio('Human Interface @TeslaCharging | Design @Apple').map(item => [item.companyId, item.role]), [['tesla', 'Human Interface'], ['apple', 'Design']]);
  assert.deepEqual(parseBio('Former Human Interface @TeslaEnergy | Research @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Research']]);
  assert.deepEqual(parseBio('Human Interface @TeslaCharging, formerly Design @Apple').map(item => [item.companyId, item.role]), [['tesla', 'Human Interface']]);
  for (const text of ['Human Interface @TeslaEnergyLabs', 'Human Interface @TeslaChargingX']) {
    const affiliation = parseBio(text)[0];
    assert.ok(affiliation);
    assert.notEqual(affiliation.companyId, 'tesla');
    assert.equal(resolveCompany(affiliation)?.logo, undefined);
  }
});

test('organization fallback is evidence-derived text without bundled image paths', () => {
  const affiliation = parseBio('Robotics @northstarworks')[0];
  const company = resolveCompany(affiliation)!;
  assert.equal(company.id, 'handle:northstarworks');
  assert.equal(company.name, 'northstarworks');
  assert.deepEqual(company.handles, ['northstarworks']);
  assert.equal(company.logo, undefined);
  const named = resolveCompany(parseBio('Hardware at Élan Labs')[0])!;
  assert.equal(named.name, 'Élan Labs');
  assert.equal(named.logo, undefined);
  assert.equal(resolveCompany(parseBio('OpenAI')[0])?.logo, undefined);
  assert.equal(resolveCompany({ companyId: 'handle:northstarworks', role: 'CEO', evidence: '@northstarworks', company: { name: 'northstarworks', handle: 'northstarworks' } }), undefined);
  assert.equal(resolveCompany({ ...affiliation, companyId: 'handle:other' }), undefined);
  const restoredText = resolveCompany({ ...affiliation, company: { name: '<script>', handle: 'northstarworks' } });
  assert.equal(restoredText?.name, 'northstarworks');
  assert.equal(restoredText?.logo, undefined);
});

test('unknown affiliations have deterministic candidate, output, phrase and input bounds', () => {
  const bio = Array.from({ length: 40 }, (_, index) => `Robotics @holdout_${index}`).join(' | ');
  const parsed = parseBio(bio);
  assert.equal(parsed.length, 16);
  assert.equal(parsed[0].companyId, 'handle:holdout_0');
  assert.equal(parsed.at(-1)?.companyId, 'handle:holdout_15');
  assert.deepEqual(parseBio(`${'Word '.repeat(20)}@holdout`), []);
  assert.deepEqual(parseBio(`Robotics @holdout ${'x'.repeat(10_000)}`), []);
});

test('executive ownership of an unseen named organization has parity with a registered organization', () => {
  for (const role of ['Founder', 'Co-founder', 'CEO', 'CTO', 'COO', 'President']) {
    const bio = `${role} of Helio Dynamics`;
    assert.deepEqual(parseBio(bio), [{ companyId: 'name:helio%20dynamics', role, evidence: bio, company: { name: 'Helio Dynamics' } }]);
    assert.equal(resolveCompany(parseBio(bio)[0])?.name, 'Helio Dynamics');
    assert.equal(resolveCompany(parseBio(bio)[0])?.logo, undefined);
    assert.equal(parseBio(`${role} of OpenAI`)[0]?.companyId, 'openai');
  }
  assert.deepEqual(parseBio('Founder of Helio Dynamics, CTO at Meridian Labs').map(item => [item.companyId, item.role]), [['name:helio%20dynamics', 'Founder'], ['name:meridian%20labs', 'CTO']]);
  assert.deepEqual(parseBio('Former Founder of Helio Dynamics, now CEO of Meridian Labs').map(item => [item.companyId, item.role]), [['name:meridian%20labs', 'CEO']]);
  assert.equal(parseBio('Co-founder & CEO of Helio Dynamics')[0]?.companyId, 'name:helio%20dynamics');
  for (const bio of [
    'Former Founder of Helio Dynamics', 'Incoming CEO of Helio Dynamics',
    'Future President of Helio Dynamics', 'fan of Helio Dynamics',
    'author of Helio Dynamics', 'reader of Helio Dynamics', 'user of Helio Dynamics',
    'investor of Helio Dynamics', 'client of Helio Dynamics', 'CEO fan of Helio Dynamics',
    'Not CEO of Helio Dynamics', 'Founder of Home', 'Founder of Helio Dynamics (former)',
    'Founder of Helio Dynamics. (parody)',
  ]) assert.deepEqual(parseBio(bio), [], bio);
});

test('cache upgrade reparses unknown affiliations and isolates nested organization metadata', () => {
  const cache = new BioCache();
  const bio = 'Robotics @northstarworks';
  cache.restore([{ handle: 'person', bio, bioHash: hashBio(bio), observedAt: 100, affiliations: [{ companyId: 'fake', role: 'CEO', company: { name: 'Fake' } }] }], 200);
  const observation = cache.get('person', 200)!;
  assert.deepEqual(observation.affiliations, parseBio(bio));
  assert.equal(observation.observedAt, 100);
  observation.affiliations[0].company!.name = 'poisoned';
  assert.equal(cache.get('person', 200)?.affiliations[0].company?.name, 'northstarworks');
  cache.restore([{ handle: 'person', bio: '@northstarworks', bioHash: 'wrong', observedAt: 100, affiliations: observation.affiliations }], 200);
  assert.deepEqual(cache.get('person', 200)?.affiliations, []);
});

test('explicit current roles, case-insensitive aliases and handles', () => {
  assert.deepEqual(parseBio('Software Engineer at Apple'), [{ companyId: 'apple', role: 'Software Engineer', evidence: 'Software Engineer at Apple' }]);
  assert.equal(parseBio('Engineer @OpenAI')[0]?.role, 'Engineer');
  assert.equal(parseBio('CEO, OpenAI')[0]?.role, 'CEO');
  assert.deepEqual(ids('research scientist at Google DeepMind'), ['deepmind']);
  assert.deepEqual(ids('senior engineer @aNtHrOpIcAi'), ['anthropic']);
  assert.deepEqual(ids('Co-founder of Stripe'), ['stripe']);
});

test('company-first executive claims are narrow and scope comma-separated hobbies locally', () => {
  for (const [bio, companyId, role] of [
    ['@vercel CEO', 'vercel', 'CEO'], ['Apple COO', 'apple', 'COO'],
    ['@Stripe Co-Founder', 'stripe', 'Co-Founder'], ['OpenAI President', 'openai', 'President'],
    ['Shopify CEO by day, gardener in the evening, hobby coder at night.', 'shopify', 'CEO'],
  ]) assert.deepEqual(parseBio(bio), [{ companyId, role, evidence: bio }]);
  assert.deepEqual(parseBio('@Vercel CEO, @OpenAI CTO').map(item => [item.companyId, item.role]), [['vercel', 'CEO'], ['openai', 'CTO']]);
  assert.deepEqual(parseBio('@Vercel CEO and @OpenAI CTO').map(item => [item.companyId, item.role]), [['vercel', 'CEO'], ['openai', 'CTO']]);
  assert.deepEqual(parseBio('Incoming @Vercel CEO, @OpenAI CTO').map(item => [item.companyId, item.role]), [['openai', 'CTO']]);
  assert.deepEqual(parseBio('Former @Vercel CEO, now @OpenAI CTO').map(item => [item.companyId, item.role]), [['openai', 'CTO']]);
  assert.deepEqual(parseBio('Incoming @Vercel CEO, Engineer @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
  assert.deepEqual(parseBio('Incoming @Vercel CEO & @OpenAI CTO').map(item => [item.companyId, item.role]), [['openai', 'CTO']]);
  assert.deepEqual(ids('@Vercel CEO, formerly @OpenAI CTO'), ['vercel']);
  assert.deepEqual(ids('@Vercel CEO, investor in OpenAI'), ['vercel']);
  assert.deepEqual(ids('@Vercel CEO | Former OpenAI CEO'), ['vercel']);
  for (const bio of [
    'OpenAI developer', 'OpenAI engineer',
    'Former @vercel CEO', 'Incoming OpenAI CEO', 'OpenAI future CEO',
    'OpenAI CEO fan', 'OpenAI CEO (former)', 'OpenAI CEO, formerly',
    'OpenAI CEO, aspiring', 'OpenAI CEO, just kidding', 'OpenAI CEO (jk)',
    'OpenAI CEO, investor', 'OpenAI CEO API wrappers', 'OpenAI CEO, API wrappers',
    'OpenAI CEO, Dad, just kidding', 'Shopify CEO by day, Dad, parody',
    'OpenAI CEO, Dad, fictional', 'OpenAI CEO, Dad, fake',
    'OpenAI CEO | Dad | just kidding',
    'Former @Vercel CEO, @OpenAI CTO', 'OpenAI CEO, Dad, not CEO',
    'OpenAI CEO, Dad, never CEO', 'OpenAI CEO, Dad, not the CEO',
    'OpenAI CEO, Dad, aspiring CEO',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(parseBio('OpenAI'), [{ companyId: 'openai', evidence: 'OpenAI' }]);
  assert.deepEqual(ids('@VercelCommunity CEO'), ['handle:vercelcommunity']);
});

test('verified Arc Institute registry entry supports locally bound Stripe and Arc roles', () => {
  const bio = '@Stripe CEO, @ArcInstitute cofounder.';
  assert.deepEqual(parseBio(bio), [
    { companyId: 'stripe', role: 'CEO', evidence: bio },
    { companyId: 'arc-institute', role: 'cofounder', evidence: bio },
  ]);
  const arc = COMPANIES.find(company => company.id === 'arc-institute');
  assert.deepEqual(arc, { id: 'arc-institute', name: 'Arc Institute', handles: ['ArcInstitute'], aliases: ['Arc Institute'], initials: 'Arc' });
  assert.deepEqual(parseBio('@Stripe @ArcInstitute').map(item => [item.companyId, item.role]), [['stripe', undefined], ['arc-institute', undefined]]);
  assert.deepEqual(parseBio('Stripe, Arc Institute').map(item => [item.companyId, item.role]), [['stripe', undefined], ['arc-institute', undefined]]);
  assert.deepEqual(parseBio('Former @Stripe CEO, now @ArcInstitute cofounder.').map(item => [item.companyId, item.role]), [['arc-institute', 'cofounder']]);
  assert.deepEqual(parseBio('@Stripe CEO, formerly @ArcInstitute cofounder.').map(item => [item.companyId, item.role]), [['stripe', 'CEO']]);
  assert.deepEqual(ids('@Stripe CEO, investor in @ArcInstitute'), ['stripe']);
  assert.deepEqual(ids('@Stripe CEO, incoming @ArcInstitute cofounder'), ['stripe']);
  for (const text of [
    'Investor in @Stripe and @ArcInstitute', 'Arc Institute investor',
    'Incoming @Stripe CEO, incoming @ArcInstitute cofounder',
    'Future Arc Institute cofounder', 'Former @Stripe CEO, @ArcInstitute cofounder',
  ]) assert.deepEqual(parseBio(text), [], text);
});

test('ambassador status contributes neither a role nor a company affiliation', () => {
  for (const bio of [
    'Ambassador @OpenAI', 'Community Ambassador at OpenAI',
    'OpenAI Ambassador', '@OpenAI Community Ambassador',
    '@OpenAI, Ambassador', '@OpenAI, Community Ambassador',
    '@OpenAI (Community Ambassador)', 'Engineer @OpenAI (Ambassador)',
    'Engineer at OpenAI Community Ambassador',
    'Engineer at Helio Dynamics Community Ambassador',
    'Ambassador at @ChatGPT', 'Community Ambassador at ChatGPT',
    'Former Ambassador @OpenAI', 'Incoming @OpenAI Ambassador',
    'Ambassador @OpenAI & @AnthropicAI', '@OpenAI Ambassador and @AnthropicAI',
    'Engineer @OpenAI. Community Ambassador. Hiking.',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  // A company name that happens to contain the word is still a stated
  // organization, distinct from an ambassador relationship claim.
  assert.deepEqual(parseBio('Founder of Ambassador Labs').map(item => [item.companyId, item.role]), [['name:ambassador%20labs', 'Founder']]);
});

test('ambassador claims remain local across comma, conjunction and clause boundaries', () => {
  for (const separator of [', ', ' and ', '; ']) {
    for (const [left, right, role] of [
      ['Engineer @OpenAI', 'Ambassador at @Google', 'Engineer'],
      ['Engineer @OpenAI', '@Google Community Ambassador', 'Engineer'],
      ['Ambassador @Google', 'Engineer @OpenAI', 'Engineer'],
      ['@Google Community Ambassador', 'Engineer @OpenAI', 'Engineer'],
      ['@OpenAI CEO', '@Google Ambassador', 'CEO'],
      ['Engineer @OpenAI', 'Claude Community Ambassador', 'Engineer'],
      ['Claude Community Ambassador', 'Engineer @OpenAI', 'Engineer'],
    ]) {
      const bio = `${left}${separator}${right}`;
      assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['openai', role]], bio);
    }
  }
  assert.deepEqual(parseBio('Engineer @OpenAI, @Google, Community Ambassador').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
  assert.deepEqual(parseBio('Engineer @OpenAI and @Google Ambassador (former)').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
  assert.deepEqual(parseBio('Claude Community Ambassador, Engineer at @ChatGPT').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
  assert.deepEqual(parseBio('Claude Community Ambassador, Engineer at ChatGPT').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
});

test('historical ambassador status cannot become an employment history scope', () => {
  for (const bio of [
    'Former Ambassador @Google, Engineer @OpenAI',
    'Previously @Google Community Ambassador and Engineer @OpenAI',
    'Former @Google Ambassador, Founder of Helio Dynamics, Engineer @OpenAI',
    'Previously Claude Community Ambassador, Engineer @OpenAI',
    'Incoming Claude Community Ambassador, Engineer @OpenAI',
  ]) {
    const expected = bio.includes('Helio') ? [['name:helio%20dynamics', 'Founder'], ['openai', 'Engineer']] : [['openai', 'Engineer']];
    assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), expected, bio);
  }
  for (const bio of [
    'Former Engineer @Google, Ambassador @AnthropicAI, Engineer @OpenAI',
    'Former Engineer @Google and Ambassador @AnthropicAI, Engineer @OpenAI',
    'Former @Google CEO, Claude Community Ambassador, Engineer @OpenAI',
    'Former Ambassador @Google, former Engineer @OpenAI',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(ids('Former Ambassador @Google | @OpenAI'), ['openai']);
  assert.deepEqual(ids('Former Claude Community Ambassador | @OpenAI'), ['openai']);
});

test('Developer is an ambassador modifier only inside a complete ambassador status phrase', () => {
  for (const bio of [
    'Former Developer Ambassador @Stripe, Engineer @OpenAI',
    'Former @Stripe Developer Ambassador, Engineer @OpenAI',
    'Former @Stripe Developer Community Ambassador, Engineer @OpenAI',
    'Former Developer Community Ambassador @Stripe and Engineer @OpenAI',
  ]) assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['openai', 'Engineer']], bio);
  for (const bio of [
    'Former Developer @Stripe, Engineer @OpenAI',
    'Former Developer @Stripe, Ambassador @Google, Engineer @OpenAI',
    'Former Developer @Stripe Ambassador, Engineer @OpenAI',
    'Former Engineer Developer Ambassador @Stripe, Engineer @OpenAI',
  ]) assert.deepEqual(parseBio(bio), [], bio);
});

test('explicit postfix titles own their company instead of borrowing an earlier role', () => {
  for (const separator of [', ', ' and ', ' & ', '; ']) {
    for (const title of ['Designer', 'Senior Designer', 'Head of Design', 'Designer by day']) {
      const bio = `Engineer @OpenAI${separator}@Google ${title}`;
      assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['openai', 'Engineer']], bio);
    }
    for (const title of ['CEO', 'CTO', 'Founder']) {
      const bio = `Engineer @OpenAI${separator}@Google ${title}`;
      assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['openai', 'Engineer'], ['google', title]], bio);
    }
    const roleFirst = `Engineer @OpenAI${separator}Designer @Google`;
    assert.deepEqual(parseBio(roleFirst).map(item => [item.companyId, item.role]), [['openai', 'Engineer'], ['google', 'Designer']], roleFirst);
  }
  assert.deepEqual(parseBio('Engineer @OpenAI and @Google Designer (former)').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
  assert.deepEqual(parseBio('Engineer @OpenAI, @Google Designer, Founder @AnthropicAI').map(item => [item.companyId, item.role]), [['openai', 'Engineer'], ['anthropic', 'Founder']]);
  assert.deepEqual(parseBio('Engineer @OpenAI, @Google Designer, @AnthropicAI').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
  for (const separator of [', ', ' and ', ' & ']) {
    const bio = `Engineer @OpenAI${separator}@Google${separator}@AnthropicAI`;
    assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['openai', 'Engineer'], ['google', 'Engineer'], ['anthropic', 'Engineer']], bio);
  }
});

test('role inheritance requires a bare company list member or supported neutral qualifier', () => {
  for (const separator of [', ', ' and ', ' & ']) {
    for (const description of ['Hobbyist', 'weekend warrior', 'curious human', 'photographer', 'Builder', '(Hobbyist)', 'by day hobbyist', 'by daydreaming']) {
      const bio = `Engineer @OpenAI${separator}@Stripe ${description}`;
      assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['openai', 'Engineer']], bio);
    }
    for (const ending of ['', ' by day', ' by day.', ', Hiking']) {
      const bio = `Engineer @OpenAI${separator}@Stripe${ending}`;
      assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['openai', 'Engineer'], ['stripe', 'Engineer']], bio);
    }
  }
  assert.deepEqual(parseBio('Engineer @OpenAI, @Stripe Hobbyist, @Google').map(item => [item.companyId, item.role]), [['openai', 'Engineer']]);
  assert.deepEqual(parseBio('Engineer @OpenAI, @Stripe Hobbyist, Designer @Google').map(item => [item.companyId, item.role]), [['openai', 'Engineer'], ['google', 'Designer']]);
  assert.deepEqual(parseBio('Engineer @OpenAI & @Stripe by day & @Google').map(item => [item.companyId, item.role]), [['openai', 'Engineer'], ['stripe', 'Engineer'], ['google', 'Engineer']]);
});

test('independent complete work claims survive unbound topics without laundering relationships', () => {
  for (const bio of [
    'Hiking, Founder of Helio Dynamics',
    'Hiking and Founder of Helio Dynamics',
    'Engineer @OpenAI, hiking, Founder of Helio Dynamics',
    'Engineer @OpenAI, Claude Community Ambassador, Founder of Helio Dynamics',
    'Engineer @OpenAI, @Google Ambassador, Claude Community Ambassador, Founder of Helio Dynamics',
  ]) {
    const expected = bio.startsWith('Engineer') ? [['openai', 'Engineer'], ['name:helio%20dynamics', 'Founder']] : [['name:helio%20dynamics', 'Founder']];
    assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), expected, bio);
  }
  assert.deepEqual(parseBio('Hiking, Engineer at Helio Dynamics').map(item => [item.companyId, item.role]), [['name:helio%20dynamics', 'Engineer']]);
  for (const context of [
    'fan of', 'investor in', 'customer of', 'using', 'I use Claude',
    'building with', 'I want to be', 'Former Engineer',
    'incoming Engineer', 'Engineer at', 'https://example.com/Founder',
  ]) {
    const bio = `Engineer @OpenAI, ${context}, Founder of Helio Dynamics`;
    assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['openai', 'Engineer']], bio);
  }
  assert.deepEqual(parseBio('Engineer @OpenAI, not really, Founder of Helio Dynamics').map(item => [item.companyId, item.role]), [['name:helio%20dynamics', 'Founder']]);
});

test('mixed architect ambassador and founder evidence reparses without inherited false employers', () => {
  const bio = 'AI Architect at @QuartzFields, @SpaceXSI Ambassador, Claude Community Ambassador, Founder of Indigo Harbor. Often found hiking or drawing maps.';
  const expected = [
    { companyId: 'handle:quartzfields', role: 'AI Architect', evidence: bio, company: { name: 'QuartzFields', handle: 'QuartzFields' } },
    { companyId: 'name:indigo%20harbor', role: 'Founder', evidence: bio, company: { name: 'Indigo Harbor' } },
  ];
  assert.deepEqual(parseBio(bio), expected);
  const cache = new BioCache();
  cache.restore([{ handle: 'syntharchitect', bio, observedAt: 100, affiliations: [{ companyId: 'spacex', role: 'AI Architect', evidence: bio }] }], 200);
  assert.deepEqual(cache.get('syntharchitect', 200)?.affiliations, expected);
  assert.equal(cache.get('syntharchitect', 200)?.observedAt, 100);
});

test('synthetic bios admit explicit current organizations and exclude past companies', () => {
  for (const bio of [
    'Entrepreneur & Investor',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  const discovery = parseBio('Co-founder & CEO of Amber Circuit. Former Chief Scientist, Google. Worked on cloud tooling and research.');
  assert.deepEqual(discovery.map(item => [item.companyId, item.role]), [['name:amber%20circuit', 'Co-founder & CEO']]);
  const expanded = parseBio('CEO @fixturemoonlab\nBoD @Cisco @FixtureOrbit\nLTC @USArmyReserve\nEx CPO+Science @OpenAI, @Planet @Instagram @Twitter\n❤️ hiking, cats and chess');
  assert.deepEqual(expanded.map(item => [item.companyId, item.role]), [['handle:fixturemoonlab', 'CEO'], ['handle:cisco', 'BoD'], ['handle:fixtureorbit', 'BoD'], ['handle:usarmyreserve', 'LTC']]);
});

test('professional-function and bounded work-area bios retain only current evidence', () => {
  const designBio = 'Design at @meta. Founded Prism Trail (acq @reddit). Ex @apple, @google, @discord.';
  assert.deepEqual(parseBio(designBio), [{ companyId: 'meta', role: 'Design', evidence: designBio }]);
  assert.deepEqual(parseBio('voice @openai'), [{ companyId: 'openai', role: 'Voice', evidence: 'voice @openai' }]);
  assert.deepEqual(parseBio('everything @openAI | prev @figma | graduate of @FixtureUni'), [{ companyId: 'openai', evidence: 'everything @openAI' }]);
  assert.equal(parseBio('Developer Experience, SDKs, Tools @OpenAI - prev. SWE @Figma - Web Platform @Adobe')[0]?.role, 'Developer Experience');
});

test('Software is a stated company-linked function without inferring an engineering title', () => {
  const bio = 'software @Tesla · ex-AWS · trail running · opinions are my own';
  assert.deepEqual(parseBio(bio), [{ companyId: 'tesla', role: 'Software', evidence: 'software @Tesla' }]);
  assert.deepEqual(parseBio('Software at Tesla'), [{ companyId: 'tesla', role: 'Software', evidence: 'Software at Tesla' }]);
  assert.deepEqual(parseBio('Former Software @Google, now Software @Tesla').map(item => [item.companyId, item.role]), [['tesla', 'Software']]);
  for (const text of [
    'Software', 'Former Software @Tesla', 'Incoming Software @Tesla',
    'Software fan @Tesla', 'Software using @Tesla', 'Software client @Tesla',
    'Software investor @Tesla', 'Not Software at Tesla', 'Software @Tesla (former)',
    'Software @Tesla. (incoming)', 'Software at Tesla (2019–2022)',
    'Software by @Tesla', 'Software about @Tesla', 'Software Tesla',
  ]) assert.deepEqual(parseBio(text), [], text);
});

test('professional functions preserve exact stated function without inventing a job title', () => {
  for (const [bio, role] of [
    ['Design at Meta', 'Design'], ['Design @Meta', 'Design'],
    ['Engineering at Meta', 'Engineering'], ['Research @Meta', 'Research'],
  ]) assert.deepEqual(parseBio(bio), [{ companyId: 'meta', role, evidence: bio }]);
  for (const [bio, role] of [['voice @OpenAI', 'Voice'], ['Voice at OpenAI', 'Voice'], ['audio @OpenAI', 'Audio'], ['Audio at @OpenAI', 'Audio']]) {
    assert.deepEqual(parseBio(bio), [{ companyId: 'openai', role, evidence: bio }]);
  }
  assert.deepEqual(ids('Design at Meta. Founded another company. Ex @Google.'), ['meta']);
  assert.deepEqual(ids('Research @OpenAI, previously @Google'), ['openai']);
  for (const bio of [
    'Design with @Meta', 'Research about @OpenAI', 'Design using @Meta',
    'Design fan of @Meta', 'Former Design at Meta', 'Incoming Design at Meta',
    'Design at Meta (former)', 'Design at Meta (2021–23)',
    'Design at Meta. Not affiliated', 'Not Design at Meta',
    'Design at Meta. Dad, never Design',
  ]) assert.deepEqual(parseBio(bio), [], bio);
});

test('sentence punctuation and wrappers cannot hide an immediate affiliation qualifier', () => {
  for (const bio of [
    'Design at Meta. (former)', 'Design at Meta. (incoming)',
    'Engineer @OpenAI. (ex)', 'Engineering at Meta. (2019–2022)',
    'voice @OpenAI. (fan)', 'Design at Meta. [previously]',
    'Design at Meta. ((former))', 'Research @OpenAI. (2021–23)',
    'everything @OpenAI. (client)', 'audio @OpenAI. (investor)',
    'Research @OpenAI. (not affiliated)', 'Research @OpenAI. (never Research)',
    'Design at Meta. (parody)', 'voice @OpenAI. (jk)',
    'Design at Meta. . (former)', 'voice @OpenAI. — (fan)',
    'Design at Meta. (I was formerly there)', 'voice @OpenAI. (API user)',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(ids('Design at @Meta. Founded Cue (acq @reddit). Ex @Google.'), ['meta']);
  assert.deepEqual(ids('Research @OpenAI. Previously @Google'), ['openai']);
  assert.deepEqual(ids('Engineer @OpenAI, incoming engineer @Google'), ['openai']);
});

test('broad scope prefixes remain company-only while stated Voice and Audio functions retain their descriptors', () => {
  for (const bio of ['everything @OpenAI', 'all things @OpenAI']) {
    assert.deepEqual(parseBio(bio), [{ companyId: 'openai', evidence: bio }]);
  }
  assert.deepEqual(ids('voice @OpenAI | prev @Google'), ['openai']);
  assert.deepEqual(ids('Former voice @Google | audio @OpenAI'), ['openai']);
  assert.deepEqual(parseBio('Research @Meta, audio @OpenAI').map(item => [item.companyId, item.role]), [['meta', 'Research'], ['openai', 'Audio']]);
  assert.deepEqual(parseBio('Voice @OpenAI, formerly Audio @Google').map(item => [item.companyId, item.role]), [['openai', 'Voice']]);
  assert.deepEqual(parseBio('Former Voice @Google, now Audio @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Audio']]);
  for (const bio of [
    'voice of @OpenAI', 'voice using @OpenAI', 'voice about @OpenAI',
    'everything with @OpenAI', 'audio @OpenAI API',
    'audio fan @OpenAI', 'audio investor @OpenAI', 'voice client @OpenAI',
    'Former voice @OpenAI', 'Incoming audio @OpenAI', 'Not everything @OpenAI',
    'Voice at OpenAI (former)', 'Voice at OpenAI (incoming)', 'Not Voice at OpenAI',
    'everything @OpenAI (fan)', 'voice @OpenAI (parody)',
    'voice OpenAI',
  ]) assert.deepEqual(parseBio(bio), [], bio);
});

test('curated company-bound products and work areas display their exact canonical label', () => {
  for (const [bio, companyId, role] of [
    ['Codex App @OpenAI', 'openai', 'Codex App'], ['codex @openai', 'openai', 'Codex'],
    ['ChatGPT @OpenAI', 'openai', 'ChatGPT'], ['API @OpenAI', 'openai', 'API'],
    ['Codex App at OpenAI', 'openai', 'Codex App'], ['ChatGPT at @OpenAI', 'openai', 'ChatGPT'],
    ['Claude @anthropicai', 'anthropic', 'Claude'], ['Claude Code @AnthropicAI', 'anthropic', 'Claude Code'],
    ['Claude API at Anthropic', 'anthropic', 'Claude API'], ['API @AnthropicAI', 'anthropic', 'API'],
  ]) assert.deepEqual(parseBio(bio), [{ companyId, role, evidence: bio }]);
  assert.deepEqual(parseBio('Codex App @OpenAI | Claude Code @AnthropicAI').map(item => [item.companyId, item.role]), [['openai', 'Codex App'], ['anthropic', 'Claude Code']]);
  assert.deepEqual(parseBio('Previously Codex @OpenAI, now Claude @AnthropicAI').map(item => [item.companyId, item.role]), [['anthropic', 'Claude']]);
  assert.deepEqual(parseBio('API @OpenAI, previously Claude @AnthropicAI').map(item => [item.companyId, item.role]), [['openai', 'API']]);
  assert.deepEqual(parseBio('Codex App @OpenAI & @AnthropicAI').map(item => [item.companyId, item.role]), [['openai', 'Codex App']]);
  assert.deepEqual(parseBio('API @OpenAI & @AnthropicAI').map(item => [item.companyId, item.role]), [['openai', 'API'], ['anthropic', 'API']]);
  assert.deepEqual(parseBio('everything @OpenAI'), [{ companyId: 'openai', evidence: 'everything @OpenAI' }]);
  assert.equal(parseBio('Developer Experience, SDKs, Tools @OpenAI - prev. SWE @Stripe')[0]?.role, 'Developer Experience');
});

test('product area labels require a known company binding and clear current affiliation syntax', () => {
  for (const bio of [
    'Codex App', 'Claude', 'Codex App OpenAI', 'Claude Anthropic',
    'Claude @OpenAI', 'Codex @AnthropicAI', 'ChatGPT @Meta',
    'Love @OpenAI', 'Building @OpenAI', 'Building Codex App @OpenAI',
    'using Codex App @OpenAI', 'I use Claude @AnthropicAI', 'Codex fan @OpenAI',
    'Claude investor @AnthropicAI', 'API client @OpenAI', 'Claude about @AnthropicAI',
    'Codex App using @OpenAI', 'Codex App with @OpenAI', 'Claude Code user @AnthropicAI',
    'Former Codex App @OpenAI', 'Future Claude @AnthropicAI', 'Incoming API @OpenAI',
    'Not Codex App @OpenAI', 'Claude @AnthropicAI (fan)', 'Codex App @OpenAI (former)',
    'Claude @AnthropicAI. (incoming)', 'API @OpenAI. (2019–2022)',
    'Codex App @OpenAI. (parody)', 'Claude @AnthropicAI. (not affiliated)',
    'API @OpenAI wrappers', 'Founder of OpenAI wrappers', 'Engineer, GitHub Copilot',
  ]) assert.deepEqual(parseBio(bio), [], bio);
});

test('separated current functions and product areas bind independently in either order', () => {
  for (const separator of [', ', ' and ', ' & ', ' / ', ' | ', ' • ']) {
    assert.deepEqual(parseBio(`Codex App @OpenAI${separator}Claude Code @AnthropicAI`).map(item => [item.companyId, item.role]), [['openai', 'Codex App'], ['anthropic', 'Claude Code']]);
    assert.deepEqual(parseBio(`Claude Code @AnthropicAI${separator}Codex App @OpenAI`).map(item => [item.companyId, item.role]), [['anthropic', 'Claude Code'], ['openai', 'Codex App']]);
    assert.deepEqual(parseBio(`Research @Meta${separator}API @OpenAI`).map(item => [item.companyId, item.role]), [['meta', 'Research'], ['openai', 'API']]);
    assert.deepEqual(parseBio(`API @OpenAI${separator}Research @Meta`).map(item => [item.companyId, item.role]), [['openai', 'API'], ['meta', 'Research']]);
  }
  assert.deepEqual(parseBio('Research at Meta, Claude Code at Anthropic').map(item => [item.companyId, item.role]), [['meta', 'Research'], ['anthropic', 'Claude Code']]);
  assert.deepEqual(parseBio('@Vercel CEO, Claude Code @AnthropicAI').map(item => [item.companyId, item.role]), [['vercel', 'CEO'], ['anthropic', 'Claude Code']]);
  assert.deepEqual(parseBio('Research @Meta, Developer Experience, SDKs, Tools @OpenAI').map(item => [item.companyId, item.role]), [['meta', 'Research'], ['openai', 'Developer Experience']]);
});

test('next-company status and consumer relationships do not erase a separate current claim', () => {
  for (const nextClaim of ['former Claude Code', 'incoming Claude Code', 'future Claude', 'joining Claude', 'will be Claude', 'using Claude', 'fan of Claude', 'fanboy of Claude', 'Claude user', 'investor in Claude', 'investing in Claude', 'client of Claude', 'fan of']) {
    assert.deepEqual(parseBio(`Codex App @OpenAI, ${nextClaim} @AnthropicAI`).map(item => [item.companyId, item.role]), [['openai', 'Codex App']], nextClaim);
  }
  assert.deepEqual(parseBio('Future Claude @AnthropicAI, API @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'API']]);
  assert.deepEqual(parseBio('Former Claude @AnthropicAI, now API @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'API']]);
  assert.deepEqual(parseBio('Former Claude @AnthropicAI, API @OpenAI'), []);
  assert.deepEqual(parseBio('Codex @OpenAI (incoming), Claude @AnthropicAI').map(item => [item.companyId, item.role]), [['anthropic', 'Claude']]);
});

test('separating claims never lends product labels or hides a company own consumer qualifier', () => {
  assert.deepEqual(parseBio('Codex @OpenAI, Claude @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Codex']]);
  assert.deepEqual(parseBio('Research @Meta, Codex @AnthropicAI').map(item => [item.companyId, item.role]), [['meta', 'Research']]);
  assert.deepEqual(parseBio('Claude @OpenAI, Codex @AnthropicAI'), []);
  assert.deepEqual(parseBio('Engineer @OpenAI API wrappers, Claude @AnthropicAI').map(item => [item.companyId, item.role]), [['anthropic', 'Claude']]);
  assert.deepEqual(parseBio('Codex @OpenAI (fan), Claude @AnthropicAI').map(item => [item.companyId, item.role]), [['anthropic', 'Claude']]);
  for (const bio of ['Engineer @OpenAI API wrappers', 'Engineer @OpenAI, API wrappers', 'Codex App @OpenAI (fan)', 'Claude fan @AnthropicAI']) assert.deepEqual(parseBio(bio), [], bio);
});

test('URL tokens never supply product, function, or professional-role labels through separator punctuation', () => {
  for (const token of [
    'https://example.com/Codex', 'https://example.com/API', 'https://example.com/Claude',
    'https://example.com/Design', 'https://example.com/Engineer', 'www.example.com/Codex',
    'www.example.com/?tag=x,Claude', 'https://example.com/?tag=x,API',
    'https://example.com/?tag=x&Claude', 'https://example.com/?tag=x&API',
    'https://example.com/path-and-Claude', 'https://example.com/path|Claude',
    'https://example.com/path;Claude', 'example.com/Engineer',
  ]) {
    for (const handle of ['@OpenAI', '@AnthropicAI']) {
      const bio = `Research @Meta, ${token} ${handle}`;
      assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['meta', 'Research']], bio);
    }
  }
  assert.deepEqual(parseBio('Engineer @Google, www.example.com/Codex App @OpenAI').map(item => [item.companyId, item.role]), [['google', 'Engineer']]);
  for (const bio of ['https://example.com/Engineer @OpenAI', 'www.example.com/CEO @OpenAI', 'example.com/Engineer @OpenAI', '/Design @OpenAI', '/Engineer @OpenAI']) assert.deepEqual(parseBio(bio), [], bio);
});

test('genuine work claims outside URL tokens and clean spaced separators remain current', () => {
  assert.deepEqual(parseBio('Research @Meta / Codex @OpenAI').map(item => [item.companyId, item.role]), [['meta', 'Research'], ['openai', 'Codex']]);
  assert.deepEqual(parseBio('Research @Meta /Design @OpenAI').map(item => [item.companyId, item.role]), [['meta', 'Research']]);
  assert.deepEqual(parseBio('Research @Meta, https://example.com | Codex App @OpenAI').map(item => [item.companyId, item.role]), [['meta', 'Research'], ['openai', 'Codex App']]);
  const bio = 'Engineer @OpenAI. https://example.com';
  assert.deepEqual(parseBio(bio), [{ companyId: 'openai', role: 'Engineer', evidence: bio }]);
  assert.deepEqual(parseBio('https://example.com/CEO | Voice @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Voice']]);
  assert.deepEqual(parseBio('https://example.com/former | @OpenAI'), [{ companyId: 'openai', evidence: '@OpenAI' }]);
});

test('later commas cannot launder consumer relationships or unknown prose into area claims', () => {
  for (const phrase of [
    'fan of, Codex', 'I am a fan of, Codex', 'using, Codex', 'investor in, API',
    'I use, Codex App', 'I admire, Codex', 'Love, ChatGPT', 'client of, API',
    'building with, Codex', 'unknown prose, Design',
  ]) {
    const bio = `Research @Meta, ${phrase} @OpenAI`;
    assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['meta', 'Research']], bio);
  }
  assert.deepEqual(parseBio('Research @Meta, using Codex @OpenAI').map(item => [item.companyId, item.role]), [['meta', 'Research']]);
  assert.deepEqual(parseBio('Research @Meta, Developer Experience, SDKs, Tools @OpenAI').map(item => [item.companyId, item.role]), [['meta', 'Research'], ['openai', 'Developer Experience']]);
});

test('structured boundaries keep complete backward qualifiers on their own company', () => {
  for (const qualifier of ['(former)', '(ex)', '(incoming)', '(future)', '(2019–2022)', '(2021–23)', '(fan)', '(not really)', '[previously]', '((former))', '(former, incoming)', 'not really']) {
    const bio = `Codex App @OpenAI, ${qualifier}, Claude @AnthropicAI`;
    assert.deepEqual(parseBio(bio).map(item => [item.companyId, item.role]), [['anthropic', 'Claude']], bio);
  }
  assert.deepEqual(parseBio('Engineer @OpenAI, (2019–2022), Research @Meta').map(item => [item.companyId, item.role]), [['meta', 'Research']]);
  assert.deepEqual(parseBio('Engineer @OpenAI, not really, fan of @Google'), []);
  assert.deepEqual(parseBio('Codex App @OpenAI (former), Research @Meta').map(item => [item.companyId, item.role]), [['meta', 'Research']]);
  assert.deepEqual(parseBio('Claude @AnthropicAI, (fan), Codex @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Codex']]);
  assert.deepEqual(parseBio('Codex App @OpenAI, formerly Claude @AnthropicAI').map(item => [item.companyId, item.role]), [['openai', 'Codex App']]);
  assert.deepEqual(parseBio('Former Codex @OpenAI, Research @Meta'), []);
  assert.deepEqual(parseBio('Former Engineer @OpenAI, Research @Meta'), []);
  assert.deepEqual(parseBio('Research @Meta, fan of, Codex @OpenAI').map(item => [item.companyId, item.role]), [['meta', 'Research']]);
  assert.deepEqual(parseBio('Research @Meta, https://example.com/(former),Codex @OpenAI').map(item => [item.companyId, item.role]), [['meta', 'Research']]);
});

test('company-only is explicit, deduplicated, and has no invented role', () => {
  for (const bio of ['OpenAI', '@OpenAI', 'OpenAI (@OpenAI)']) {
    assert.deepEqual(parseBio(bio), [{ companyId: 'openai', evidence: bio }]);
  }
  assert.deepEqual(ids('OpenAI & Anthropic'), ['openai', 'anthropic']);
  assert.deepEqual(parseBio('Engineer'), []);
  assert.deepEqual(ids('Engineer @UnknownCompany'), ['handle:unknowncompany']);
});

test('preserves each explicit current affiliation and never invents priority', () => {
  assert.deepEqual(ids('Engineer @OpenAI & @AnthropicAI'), ['openai', 'anthropic']);
  const multi = parseBio('Engineer @OpenAI | Designer at Figma');
  assert.deepEqual(multi.map(({ companyId, role }) => ({ companyId, role })), [
    { companyId: 'openai', role: 'Engineer' }, { companyId: 'figma', role: 'Designer' },
  ]);
  assert.deepEqual(parseBio('Engineer @OpenAI • @AnthropicAI').map(({ role }) => role), ['Engineer', undefined]);
  assert.deepEqual(parseBio('Engineer @OpenAI • Founder @Figma').map(({ role }) => role), ['Engineer', 'Founder']);
  assert.equal(parseBio('CEO @OpenAI | Engineer @OpenAI & @Apple').find(item => item.companyId === 'apple')?.role, 'Engineer');
});

test('historical prefix and list scopes never become current claims', () => {
  for (const bio of [
    'Former engineer at OpenAI', 'Previously @Apple', 'ex-OpenAI',
    'Formerly engineer @OpenAI, Anthropic, Google',
    'ex-OpenAI and Anthropic',
    'Former: OpenAI | Anthropic', 'ex OpenAI, Anthropic',
    'Previously: | OpenAI | Anthropic',
    'worked at OpenAI', 'Used to be CEO at OpenAI', 'No longer engineer at Apple',
    'Former engineer at Apple, engineer at OpenAI',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(ids('Previously: OpenAI, Anthropic. Now: Engineer @Acme'), ['handle:acme']);
});

test('mixed current and previous mentions keep only explicit current evidence', () => {
  assert.deepEqual(ids('Previously @Apple | engineer @OpenAI'), ['openai']);
  assert.deepEqual(ids('Former engineer at Apple, now engineer @OpenAI'), ['openai']);
  assert.deepEqual(ids('Engineer @OpenAI, formerly @Apple'), ['openai']);
  assert.deepEqual(ids('Previously @Apple, currently Engineer @OpenAI and @AnthropicAI'), ['openai', 'anthropic']);
  assert.deepEqual(ids('CEO @OpenAI | investor in Anthropic'), ['openai']);
  assert.deepEqual(ids('CEO @OpenAI, investor in Anthropic'), ['openai']);
  assert.deepEqual(ids('Engineer @OpenAI / ex-Apple'), ['openai']);
  assert.deepEqual(ids('Researcher at @AnthropicAI. Previously at @Google.'), ['anthropic']);
  assert.deepEqual(ids('Engineer @OpenAI. Formerly @Apple'), ['openai']);
});

test('abbreviated prev history scopes include following companies in a former list', () => {
  assert.deepEqual(parseBio('prev. Engineer @Stripe'), []);
  assert.deepEqual(parseBio('prev Engineer @Stripe'), []);
  assert.deepEqual(ids('Engineer @OpenAI - prev. Engineer @Stripe - Engineer @Google'), ['openai']);
  assert.deepEqual(ids('Engineer @OpenAI, prev. @Stripe'), ['openai']);
  assert.deepEqual(ids('prev. @Stripe | Engineer @OpenAI'), ['openai']);
});

test('bounded work functions supply stated function roles without specialty topics', () => {
  const bio = 'Developer Experience, SDKs, Tools @OpenAI - prev. SWE @Figma - Web Platform @Adobe';
  assert.deepEqual(parseBio(bio), [{ companyId: 'openai', role: 'Developer Experience', evidence: bio }]);
  assert.deepEqual(parseBio('Developer Relations/API Platform @Stripe - prev. Engineer @Google'), [
    { companyId: 'stripe', role: 'Developer Relations', evidence: 'Developer Relations/API Platform @Stripe - prev. Engineer @Google' },
  ]);
  assert.deepEqual(parseBio('Developer Experience, SDKs, Documentation @AnthropicAI'), [
    { companyId: 'anthropic', role: 'Developer Experience', evidence: 'Developer Experience, SDKs, Documentation @AnthropicAI' },
  ]);
  for (const text of ['Developer Experience at OpenAI', 'DevEx @OpenAI', 'DevEx, SDKs @OpenAI', 'devex at @OpenAI']) {
    assert.deepEqual(parseBio(text), [{ companyId: 'openai', role: 'Developer Experience', evidence: text }]);
  }
  assert.deepEqual(parseBio('API Platform at Stripe'), [{ companyId: 'stripe', role: 'API Platform', evidence: 'API Platform at Stripe' }]);
  assert.deepEqual(parseBio('Developer Experience @OpenAI | Engineer @Figma').map(item => [item.companyId, item.role]), [['openai', 'Developer Experience'], ['figma', 'Engineer']]);
  assert.deepEqual(parseBio('Previously @Stripe, now Developer Experience @OpenAI').map(item => [item.companyId, item.role]), [['openai', 'Developer Experience']]);
  assert.deepEqual(parseBio('OpenAI'), [{ companyId: 'openai', evidence: 'OpenAI' }]);
  for (const text of [
    'Developer Experience, tools by OpenAI, user of OpenAI',
    'Developer Experience, tools by @OpenAI', 'Developer Experience, user of @OpenAI',
    'Developer Experience, plugins for @OpenAI', 'Developer Experience, building with @OpenAI',
    'Developer Experience, API users @OpenAI', 'Developer Experience, fan of @OpenAI',
    'Developer Experience, adjacent to @OpenAI',
    'Developer Relations, interest in @Stripe', 'Developer Experience, community around @OpenAI',
    'Developer Experience, Codex OpenAI', 'Developer Experience using @OpenAI',
    'Former Developer Experience, Plugins @OpenAI',
    'Incoming Developer Experience @OpenAI', 'Future DevEx @OpenAI',
    'Not Developer Experience at OpenAI', 'Developer Experience at OpenAI (former)',
    'Developer Relations, investor in @Stripe', 'Student of Developer Experience @OpenAI',
  ]) assert.deepEqual(parseBio(text), [], text);
});

test('trailing former qualifiers and employment date ranges are excluded', () => {
  for (const bio of [
    'Engineer @OpenAI (former)', 'Engineer @OpenAI, formerly',
    'Engineer @OpenAI (2019–2022)', 'CEO, OpenAI (2020-2024)',
    'Engineer @OpenAI (previously) and Anthropic',
    'Engineer at Apple and OpenAI (former)',
    'Engineer @OpenAI and @AnthropicAI (2019–2022)',
    '2019–2022 Engineer @OpenAI', 'Engineer @OpenAI until 2023',
    'Engineer @OpenAI (ex)', 'Engineer @OpenAI ex', 'Engineer @OpenAI (ex.)',
    'Engineer at OpenAI (2021–23)', 'Engineer at OpenAI (2021-23)',
    'Engineer at Apple and OpenAI (2021–23)',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(ids('Engineer @OpenAI, ex @Google'), ['openai']);
  assert.deepEqual(ids('Engineer @OpenAI (ex) | Designer @Figma'), ['figma']);
  assert.deepEqual(ids('Engineer @OpenAI (2021–23) | Designer @Figma'), ['figma']);
});

test('future appointments abstain without suppressing another current role', () => {
  for (const bio of [
    'Incoming engineer at Google', 'Future CEO at OpenAI',
    'Engineer at Google (incoming)', 'CEO at OpenAI (future)',
    'Soon-to-be engineer at Google', 'Will be CEO at OpenAI',
    'Engineer at OpenAI and Google (incoming)',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(ids('Engineer @OpenAI, incoming engineer @Google'), ['openai']);
  assert.deepEqual(ids('Engineer @OpenAI, future CEO @Google'), ['openai']);
  assert.deepEqual(ids('Incoming engineer @Google, Designer @Figma'), ['figma']);
  assert.deepEqual(ids('Engineer @Google (incoming) | Designer @Figma'), ['figma']);
  assert.deepEqual(ids('Engineer @Google (incoming), Designer @Figma'), ['figma']);
  assert.deepEqual(ids('Engineer @OpenAI | Future CEO at Google'), ['openai']);
});

test('ambiguous relationships, usage, jokes, quotes, and negations abstain', () => {
  for (const bio of [
    'building @OpenAI', 'building @AnthropicAI', 'Building with OpenAI',
    'OpenAI developer', 'OpenAI engineer', 'Investor in OpenAI',
    'Engineer, investor in OpenAI', 'Client of OpenAI', 'OpenAI fan',
    'Engineer at OpenAI fanclub', 'Thanks OpenAI', 'Engineer @OpenAI (jk)',
    'Engineer at OpenAI (parody)', 'Engineer using OpenAI', 'Engineer who loves @OpenAI',
    'Engineer at OpenAI fans', 'Engineer at OpenAI (fictional)',
    'Engineer @OpenAI, not really',
    'Not an engineer at OpenAI', 'Maybe engineer at OpenAI', 'I want to be CEO at OpenAI',
    '"Engineer @OpenAI"', "'Engineer @OpenAI'", '“Engineer @OpenAI”',
    'Engineer at https://OpenAI.com', 'Engineer @OpenAI.com', 'Engineer at openaix',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(ids('Engineer @OpenAICommunity'), ['handle:openaicommunity']);
  assert.deepEqual(ids('Software engineer at Pineapple'), ['name:pineapple']);
});

test('registry is explicit, unique, and uses safe initials without bundled images', () => {
  assert.ok(COMPANIES.length >= 20);
  assert.equal(new Set(COMPANIES.map(company => company.id)).size, COMPANIES.length);
  for (const company of COMPANIES) {
    assert.ok(company.initials.length > 0);
    assert.ok(company.aliases.length > 0);
    assert.ok(company.handles.every(handle => /^[a-z0-9_]{1,15}$/i.test(handle)));
    assert.ok(!company.logo || !/^https?:/.test(company.logo));
  }
});

test('role-adjacent product and tool skill lists do not imply employment', () => {
  for (const bio of [
    'Software engineer, OpenAI API, React', 'Designer, Figma templates',
    'Engineer, GitHub Copilot', 'Founder of OpenAI wrappers',
    'Engineer, OpenAI SDK', 'Engineer, Microsoft Azure', 'Engineer, Amazon AWS',
    'Engineer, Google Cloud', 'Engineer, Meta Llama', 'Engineer, Anthropic Claude',
    'Engineer, OpenAI ChatGPT plugins', 'Engineer, GitHub Actions',
    'Engineer at OpenAI working on API',
  ]) assert.deepEqual(parseBio(bio), [], bio);
  assert.deepEqual(parseBio('OpenAI'), [{ companyId: 'openai', evidence: 'OpenAI' }]);
  assert.deepEqual(ids('Engineer @OpenAI | Designer, Figma templates'), ['openai']);
});

test('cache observes changed bio, role removal, company switch, and empty descriptions', () => {
  const cache = new BioCache();
  const first = cache.observe('@Alice', 'Engineer @OpenAI', 100);
  assert.equal(first.handle, 'alice');
  assert.equal(first.observedAt, 100);
  assert.equal(first.bioHash, hashBio(first.bio));
  assert.equal(cache.get('ALICE', 100)?.affiliations[0].role, 'Engineer');
  const companyOnly = cache.observe('alice', 'OpenAI', 200);
  assert.equal(companyOnly.affiliations[0].role, undefined);
  assert.notEqual(companyOnly.bioHash, first.bioHash);
  assert.deepEqual(cache.observe('alice', 'Designer at Figma', 300).affiliations.map(item => item.companyId), ['figma']);
  assert.deepEqual(cache.observe('alice', '', 400).affiliations, []);
  assert.equal(cache.get('alice', 400)?.bio, '');
  assert.equal(cache.get('unknown', 400), undefined);
});

test('cache expires exactly at seven days and reads do not refresh observations', () => {
  const cache = new BioCache();
  cache.observe('alice', 'OpenAI', 100);
  assert.ok(cache.get('alice', 100 + CACHE_TTL_MS - 1));
  assert.equal(cache.get('alice', 100 + CACHE_TTL_MS), undefined);
});

test('older passive observations cannot overwrite a newer bio', () => {
  const cache = new BioCache();
  cache.observe('alice', 'Designer at Figma', 200);
  assert.equal(cache.observe('alice', 'Engineer @OpenAI', 100).bio, 'Designer at Figma');
  assert.equal(cache.get('alice', 200)?.observedAt, 200);
  assert.deepEqual(cache.get('alice', 200)?.affiliations.map(item => item.companyId), ['figma']);
});

test('out-of-order observation of another handle retains newer cached bios', () => {
  const cache = new BioCache();
  cache.observe('alice', 'Designer @Figma', 200);
  cache.observe('bob', 'Engineer @OpenAI', 100);
  assert.deepEqual(cache.snapshot().map(item => item.handle), ['bob', 'alice']);
  assert.equal(cache.get('alice', 200)?.bio, 'Designer @Figma');
  assert.equal(cache.get('bob', 200)?.bio, 'Engineer @OpenAI');
});

test('cache bounds 500 entries by last observation, not reads', () => {
  const cache = new BioCache();
  for (let i = 0; i < MAX_CACHE_ENTRIES; i++) cache.observe(`user${i}`, 'OpenAI', i);
  cache.get('user0', 500);
  cache.observe('user1', 'Apple', 500);
  cache.observe('newuser', 'Figma', 501);
  assert.equal(cache.snapshot().length, MAX_CACHE_ENTRIES);
  assert.equal(cache.get('user0', 501), undefined);
  assert.ok(cache.get('user1', 501));
});

test('cache returns isolated values and restores only fresh validated bio evidence', () => {
  const cache = new BioCache();
  const observation = cache.observe('alice', 'Engineer @OpenAI', 100);
  observation.affiliations[0].companyId = 'fabricated';
  const snapshot = cache.snapshot();
  snapshot[0].affiliations[0].role = 'Fake';
  assert.equal(cache.get('alice', 100)?.affiliations[0].role, 'Engineer');
  assert.equal(cache.get('alice', 100)?.affiliations[0].companyId, 'openai');
  cache.restore([
    { handle: 'alice', bio: 'OpenAI', bioHash: 'fake', observedAt: 100, affiliations: [{ companyId: 'fake' }] },
    { handle: '@ALICE', bio: 'Figma', observedAt: 200 },
    { handle: 'future', bio: 'Apple', observedAt: 301 },
    { handle: 'missingbio', observedAt: 200 },
    { handle: 'bad handle', bio: 'Apple', observedAt: 200 },
    { handle: 'nan', bio: 'Apple', observedAt: Number.NaN }, null,
  ], 300);
  assert.equal(cache.snapshot().length, 1);
  assert.deepEqual(cache.get('alice', 300)?.affiliations, [{ companyId: 'figma', evidence: 'Figma' }]);
  assert.equal(cache.get('alice', 300)?.bioHash, hashBio('Figma'));
  cache.restore([{ handle: 'stale', bio: 'Apple', observedAt: 100 }], 100 + CACHE_TTL_MS);
  assert.deepEqual(cache.snapshot(), []);
  cache.restore({ unexpected: true }, 300);
  assert.deepEqual(cache.snapshot(), []);
  cache.observe('alice', '', 300);
  cache.clear();
  assert.deepEqual(cache.snapshot(), []);
});

test('restoring a previous company-only cache record upgrades the role from unchanged bio evidence', () => {
  const cache = new BioCache();
  const bio = 'Developer Experience, SDKs, Tools @OpenAI - prev. SWE @Figma - Web Platform @Adobe';
  const observedAt = 1_000;
  cache.restore([{
    handle: 'fixture_devx', bio, bioHash: hashBio(bio), observedAt,
    affiliations: [{ companyId: 'openai', evidence: bio }],
  }], observedAt + 500);
  assert.deepEqual(cache.get('fixture_devx', observedAt + 500), {
    handle: 'fixture_devx', bio, bioHash: hashBio(bio), observedAt,
    affiliations: [{ companyId: 'openai', role: 'Developer Experience', evidence: bio }],
  });
});

test('cache rejects invalid direct observations without fabricating records', () => {
  const cache = new BioCache();
  assert.throws(() => cache.observe('bad handle', 'OpenAI', 100), TypeError);
  assert.throws(() => cache.observe('alice', undefined as unknown as string, 100), TypeError);
  assert.throws(() => cache.observe('alice', 'OpenAI', Number.NaN), TypeError);
  assert.deepEqual(cache.snapshot(), []);
});

test('layoff qualifiers suppress the ended job, not independent current work', () => {
  for (const oldJob of ['Laid-off Engineer at OpenAI', 'Engineer at OpenAI (laid off)', 'Engineer at OpenAI, laid off']) {
    assert.deepEqual(ids(oldJob), [], oldJob);
    assert.deepEqual(ids(`Designer at Figma | ${oldJob}`), ['figma'], oldJob);
    assert.deepEqual(ids(`${oldJob} | Designer at Figma`), ['figma'], oldJob);
  }
  assert.deepEqual(ids('Engineer at OpenAI (laid off), Designer at Figma'), ['figma']);
  assert.deepEqual(ids('Designer at Figma, laid-off Engineer at OpenAI'), ['figma']);
});

test('comma-delimited appositives cannot turn another person’s job into the owner’s job', () => {
  for (const subject of ['My daughter', 'Our colleague', 'Her partner']) {
    const claim = `${subject}, a Research Scientist at OpenAI`;
    assert.deepEqual(ids(claim), [], claim);
    assert.deepEqual(ids(`Designer at Figma | ${claim}`), ['figma'], claim);
    assert.deepEqual(ids(`${claim} | Designer at Figma`), ['figma'], claim);
  }
  assert.deepEqual(ids('Parent of two, Designer at Figma'), ['figma']);
  assert.deepEqual(ids('I run with my daughter, Designer at Figma'), ['figma']);
});

test('attribution and separation survive presentation prose and self-reported layoffs', () => {
  for (const employer of ['OpenAI', '@northstarworks', 'Meridian Labs']) {
    for (const subject of ['Proud of my daughter', 'Meet our colleague', 'Introducing my best friend', 'My neighbour']) {
      const bio = `Designer at Figma | ${subject}, an Engineer at ${employer}`;
      assert.deepEqual(ids(bio), ['figma'], bio);
    }
    for (const aside of ['I was laid off', 'got laid off in 2025', 'I was fired', 'I resigned', 'until last year', 'my role ended', 'my sister, not me']) {
      const bio = `Engineer at ${employer} (${aside}), Designer at Figma`;
      assert.deepEqual(ids(bio), ['figma'], bio);
    }
  }
  for (const lead of ['My favourite hobby is running', 'My dog goes swimming']) {
    assert.deepEqual(ids(`${lead}, Designer at Figma`), ['figma'], lead);
  }
  for (const aside of ['my colleague was laid off', 'fired up for launch', 'I quit smoking']) {
    assert.deepEqual(ids(`Engineer at Figma, ${aside}`), ['figma'], aside);
  }
});

test('a new sentence with an explicit title does not inherit an old employer’s history', () => {
  for (const punctuation of ['. ', '! ', '? ']) {
    const bio = `Former Engineer at Figma${punctuation}Designer at OpenAI`;
    assert.deepEqual(ids(bio), ['openai'], bio);
  }
  assert.deepEqual(ids('Former Engineer at Figma. Former Designer at OpenAI'), []);
  assert.deepEqual(ids('Former Engineer at Figma. OpenAI'), []);
  assert.deepEqual(ids('Former Engineer at Figma, Designer at OpenAI'), []);
  assert.deepEqual(ids('Former Engineer at Figma. Designer at OpenAI, Developer at Apple'), ['openai', 'apple']);
});
