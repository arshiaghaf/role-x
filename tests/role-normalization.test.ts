import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRole, ROLE_TOKEN_CASE } from '../src/shared/role-normalization';

test('common semantic aliases normalize through one bounded shared catalog', () => {
  for (const alias of ['DX', 'dx', 'DevEx', 'dev ex', 'dev-ex', 'developer experience']) assert.equal(normalizeRole(alias), 'Developer Experience');
  for (const alias of ['DevRel', 'dev rel', 'developer relations']) assert.equal(normalizeRole(alias), 'Developer Relations');
  for (const alias of ['SWE', 'software eng', 'software eng.', 'Software Engineer']) assert.equal(normalizeRole(alias), 'Software Engineer');
  assert.equal(normalizeRole('eng.'), 'Engineering');
  assert.equal(normalizeRole('product mgr'), 'Product Manager');
  assert.equal(normalizeRole('research eng'), 'Research Engineer');
  assert.equal(normalizeRole('front-end engineer'), 'Frontend Engineer');
});

test('seniority, qualifiers and genuinely distinct roles are preserved', () => {
  assert.equal(normalizeRole('Sr. SWE'), 'Senior Software Engineer');
  assert.equal(normalizeRole('staff devex'), 'Staff Developer Experience');
  assert.equal(normalizeRole('Principal dev ex'), 'Principal Developer Experience');
  assert.equal(normalizeRole('Lead product mgr'), 'Lead Product Manager');
  assert.equal(normalizeRole('Founding software engineer'), 'Founding Software Engineer');
  assert.equal(normalizeRole('Research & Engineering'), 'Research & Engineering');
  assert.notEqual(normalizeRole('research'), normalizeRole('researcher'));
  assert.notEqual(normalizeRole('design'), normalizeRole('designer'));
  assert.equal(normalizeRole('DevEx Lead'), 'Developer Experience Lead');
});

test('ambiguous acronyms stay acronyms and canonical brands share token spellings', () => {
  for (const acronym of ['pm', 'se', 'ds', 'pd']) assert.equal(normalizeRole(acronym), acronym.toUpperCase());
  assert.equal(normalizeRole('ceo / cto, ai ios macos openai swiftui uikit'), 'CEO / CTO, AI iOS macOS OpenAI SwiftUI UIKit');
  assert.equal(normalizeRole('node.js c++ c#'), 'Node.js C++ C#');
  assert.equal(ROLE_TOKEN_CASE.ios, 'iOS');
  assert.equal(normalizeRole('  Robotics   Platform  '), 'Robotics Platform');
  assert.equal(normalizeRole(''), '');
  assert.equal(normalizeRole(normalizeRole('Sr. DevEx')), 'Senior Developer Experience');
});
