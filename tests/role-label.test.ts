import test from 'node:test';
import assert from 'node:assert/strict';
import { formatRoleLabel } from '../src/shared/role-label';

test('display titles capitalize words and retain lower connectives except initially', () => {
    assert.equal(formatRoleLabel('head of design'), 'Head of Design');
    assert.equal(formatRoleLabel('HEAD OF DESIGN'), 'Head of Design');
    assert.equal(formatRoleLabel('  head   of\tdesign  '), 'Head of Design');
    assert.equal(formatRoleLabel('at the intersection of art and design'), 'At the Intersection of Art and Design');
    assert.equal(formatRoleLabel('director for research at openai'), 'Director for Research at OpenAI');
});

test('acronyms and product casing stay readable rather than becoming title-cased syllables', () => {
    assert.equal(formatRoleLabel('ceo and cto of ai'), 'CEO and CTO of AI');
    assert.equal(formatRoleLabel('ios and macos engineer'), 'iOS and macOS Engineer');
    assert.equal(formatRoleLabel('devex at openai'), 'Developer Experience at OpenAI');
    assert.equal(formatRoleLabel('dev ex'), 'Developer Experience');
    assert.equal(formatRoleLabel('sr. swe'), 'Senior Software Engineer');
    assert.equal(formatRoleLabel('API SDKs UI/UX and LLMs'), 'API SDKs UI/UX and LLMs');
    assert.equal(formatRoleLabel('SwiftUI engineer at GitHub'), 'SwiftUI Engineer at GitHub');
    assert.equal(formatRoleLabel('node.js and c++ engineer'), 'Node.js and C++ Engineer');
});

test('hyphens, apostrophes, punctuation and Unicode letters retain their structure', () => {
    assert.equal(formatRoleLabel('co-founder and head of design'), 'Co-Founder and Head of Design');
    assert.equal(formatRoleLabel('ai-first developer-experience lead'), 'AI-First Developer-Experience Lead');
    assert.equal(formatRoleLabel("founder's associate / api lead"), "Founder's Associate / API Lead");
    assert.equal(formatRoleLabel('ingénieur — ios'), 'Ingénieur — iOS');
    assert.equal(formatRoleLabel('post-training'), 'Post-training');
    assert.equal(formatRoleLabel('POST TRAINING'), 'Post-training');
    assert.equal(formatRoleLabel('leading self-driving'), 'Leading Self-Driving');
    assert.equal(formatRoleLabel('full-stack co-founder'), 'Full Stack Co-Founder');
});

test('formatting never changes raw cached fields or evidence', () => {
    const affiliation = Object.freeze({ role: 'head of design', evidence: 'head of design @Example' });
    assert.equal(formatRoleLabel(affiliation.role), 'Head of Design');
    assert.deepEqual(affiliation, { role: 'head of design', evidence: 'head of design @Example' });
    assert.equal(formatRoleLabel(''), '');
});
