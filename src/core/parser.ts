import { COMPANIES, COMPANY_BY_ID, companyIdForName } from './companies';
import type { Affiliation } from './types';
import { normalizeRole, ROLE_ALIASES, ROLE_QUALIFIER_ALIASES } from '../shared/role-normalization';

type Mention = { companyId: string; start: number; end: number; company?: { name: string; handle?: string } };
const MAX_BIO_LENGTH = 10_000;
const MAX_CANDIDATES = 64;
const MAX_AFFILIATIONS = 16;
const executiveTitleSource = '(?:CEO|CTO|COO|CFO|CPO|CIO|CISO|president|vice president|VP|(?:co[- ]?)?founder)';
const professionalHeads = new Set(['engineer', 'developer', 'scientist', 'researcher', 'designer', 'architect', 'manager', 'director', 'lead', 'head', 'recruiter', 'intern', 'advisor', 'adviser', 'consultant', 'specialist', 'analyst', 'coordinator', 'strategist', 'counsel', 'attorney', 'lawyer', 'officer', 'president', 'founder', 'co-founder', 'cofounder', 'owner', 'partner', 'administrator', 'operator', 'editor', 'writer', 'producer', 'accountant', 'economist', 'technician', 'programmer', 'executive', 'ceo', 'cto', 'coo', 'cfo', 'cpo', 'cio', 'ciso', 'vp', 'bod', 'ltc', 'mts']);
const workAreaHeads = new Set(['robotics', 'avionics', 'hardware', 'infrastructure', 'architecture', 'governance', 'trust', 'safety', 'alignment', 'evals', 'evaluations', 'evaluation', 'voice', 'audio', 'design', 'research', 'product', 'software', 'engineering', 'support', 'experience', 'service', 'services', 'success', 'relations', 'solutions', 'care', 'enablement', 'operations', 'manufacturing', 'marketing', 'sales', 'growth', 'people', 'talent', 'finance', 'legal', 'policy', 'strategy', 'communications', 'interface', 'systems', 'platform', 'tooling', 'tools', 'plugins', 'skills', 'mcp', 'api', 'apis', 'sdk', 'sdks', 'data', 'security', 'payments', 'storage', 'networking', 'computing', 'delivery', 'reliability', 'education', 'quality', 'partnerships', 'analytics', 'automation', 'ux', 'ui', 'ml', 'ai', 'qa', 'pm', 'se', 'ds', 'pd', 'sre', 'em']);
const relationalFunctionHeads = new Set(['experience', 'support', 'services', 'success', 'relations', 'care', 'solutions', 'enablement']);
const completeWorkAreaUnits = new Set(['browser', 'browser use', 'post-training', 'self-driving', 'dots']);
const professionalFunctionModifiers = new Set(['customer', 'client', 'investor', 'developer', 'creator', 'user', 'employee', 'patient', 'partner', 'public', 'government', 'community', 'professional', 'technical', 'business', 'enterprise', 'platform', 'product', 'engineering', 'cloud', 'shared', 'it', 'sales', 'revenue', 'human', 'visual', 'graphic', 'industrial', 'applied', 'full', 'leading', 'vehicle']);
const formalPartnerModifiers = new Set(['managing', 'general', 'operating', 'venture', 'equity', 'investment', 'limited', 'associate', 'business']);
const formalOwnerModifiers = new Set(['product', 'business']);
const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const descriptorAliasSource = Object.keys(ROLE_ALIASES).sort((a, b) => b.length - a.length).map(alias => escape(alias).replace(/ /g, '\\s+')).join('|');
const qualifierAliasSource = Object.keys(ROLE_QUALIFIER_ALIASES).sort((a, b) => b.length - a.length).map(escape).join('|');
const descriptorRoleSource = `(?:(?:${qualifierAliasSource})\\s+){0,3}(?:${descriptorAliasSource})`;
const primaryFunctions = new Set(['Developer Experience', 'Developer Relations', 'API Platform']);
const primaryAliasSource = Object.keys(ROLE_ALIASES).filter(alias => primaryFunctions.has(ROLE_ALIASES[alias])).sort((a, b) => b.length - a.length).map(alias => escape(alias).replace(/ /g, '\\s+')).join('|');
const primaryRoleSource = `(?:(?:${qualifierAliasSource})\\s+){0,3}(?:${primaryAliasSource})`;
const professionalRelationshipFunctions = new Set(['Customer Engineer', 'Customer Success', 'Investor Relations']);
const professionalRelationshipSource = Object.keys(ROLE_ALIASES).filter(alias => professionalRelationshipFunctions.has(ROLE_ALIASES[alias])).sort((a, b) => b.length - a.length).map(alias => escape(alias).replace(/ /g, '\\s+')).join('|');
const historicalRoleAliases = new RegExp(`\\b(?:${Object.keys(ROLE_ALIASES).filter(alias => /\\bex\\b/.test(alias) || /dev[- ]ex/.test(alias)).map(alias => escape(alias).replace(/ /g, '\\s+')).join('|')})\\b`, 'gi');
const terms = COMPANIES.flatMap(company => [
  ...company.handles.map(handle => ({ companyId: company.id, text: `@${handle}` })),
  ...company.aliases.map(alias => ({ companyId: company.id, text: alias })),
]).sort((a, b) => b.text.length - a.text.length);
const mentionPattern = new RegExp(`(^|[^\\p{L}\\p{N}_@])(${terms.map(term => escape(term.text)).join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
const termCompany = new Map(terms.map(term => [term.text.toLowerCase(), term.companyId]));
const urlTokenMarker = /https?:\/\/|www\.|(?:^|[^\p{L}\p{N}_@])(?:[a-z0-9-]+\.)+[a-z]{2,}(?=[/:?#]|$)/iu;

function urlTokenRanges(text: string): { start: number; end: number }[] {
  return [...text.matchAll(/\S+/g)].filter(match => urlTokenMarker.test(match[0])).map(match => ({ start: match.index!, end: match.index! + match[0].length }));
}

function maskUrlTokens(text: string): string {
  return text.replace(/\S+/g, token => urlTokenMarker.test(token) ? ' '.repeat(token.length) : token);
}

function bioClauses(bio: string): string[] {
  const parts: { text: string; start: number; end: number; separator: string }[] = [];
  let start = 0;
  // URL query/path punctuation is not a biography clause separator. Keep the
  // original text for evidence while finding boundaries in the masked copy.
  for (const separator of maskUrlTokens(bio).matchAll(/[|;\n\r•·⋅∙‧‣⁃]+/g)) {
    parts.push({ text: bio.slice(start, separator.index), start, end: separator.index!, separator: separator[0] });
    start = separator.index! + separator[0].length;
  }
  parts.push({ text: bio.slice(start), start, end: bio.length, separator: '' });
  const clauses: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    const companyPart = parts[index + 1];
    const companyText = companyPart?.text.trim() ?? '';
    const mentions = companyText ? mentionsIn(companyText) : [];
    const company = mentions.length === 1 && mentions[0].start === 0 && mentions[0].end === companyText.length ? mentions[0] : undefined;
    // A syntactically complete work claim owns its adjacent company line even
    // when its status or product ownership makes the claim ineligible. Keep
    // the original qualifier attached for ordinary claim exclusion below.
    if (/^[\r\n]+$/.test(part.separator) && companyText.startsWith('@') && company && !mentionsIn(part.text).length && attachedWorkClaim(part.text, companyText, company.companyId)) {
      clauses.push(bio.slice(part.start, companyPart.end));
      index++;
      continue;
    }
    // A title | function | known company is one bounded structured claim.
    // Other separators, extra prose, and another company keep their scopes.
    const finalPart = parts[index + 2];
    if (/^\|+$/.test(part.separator) && companyPart && /^\|+$/.test(companyPart.separator) && finalPart) {
      const finalText = finalPart.text.trim();
      const finalMentions = mentionsIn(finalText);
      const finalCompany = finalMentions.length === 1 && finalMentions[0].start === 0 && finalMentions[0].end === finalText.length && !finalMentions[0].company ? finalMentions[0] : undefined;
      if (finalCompany && (segmentedProfessionalRole(`${part.text}|${companyPart.text}|`, finalText, finalCompany.companyId) || segmentedProfessionalRole(`${unqualifiedStructuredPrefix(part.text)}|${unqualifiedStructuredPrefix(companyPart.text)}|`, finalText, finalCompany.companyId))) {
        clauses.push(bio.slice(part.start, finalPart.end));
        index += 2;
        continue;
      }
    }
    clauses.push(part.text);
  }
  return clauses;
}

// These describe a relationship or commentary, not employment. Each company is
// considered locally so an investor mention cannot erase an unrelated job.
const uncertain = /\b(?:invest(?:or|ing|ment|ments)?|angel|backer|backing|portfolio|client|customer|consult(?:ant|ing)?\s+(?:for|to)|fan(?:s|boys?|girls?|clubs?)?|enthusiast|parody|satire|jok(?:e|ing)|jk|fiction(?:al)?|cosplay|wannabe|aspiring|dream(?:ing)?|wish|hope|thanks?|using|built?\s+(?:with|on)|powered\s+by|not\s+(?:at|with|affiliated)|unaffiliated|unofficial|views?\s+(?:on|about)|opinions?\s+(?:on|about))\b/i;
const historical = /\b(?:former(?:ly)?|previous(?:ly)?|prev|past|alumn(?:us|a|i)|used\s+to|worked|retired|left|leaving|departed|laid[-\s]+off|no\s+longer)\b\.?|\bex\b(?:\s*[-–—:]\s*)?/gi;
const currentReset = /\b(?:now|currently|presently|today)\b/gi;
// A complete local aside, not a general history marker or account disclaimer.
const endedClaim = /^(?:not\s+(?:any(?:\s*more|\s+longer)|me)|(?:(?:I\s+)?(?:was|got)\s+)?(?:laid[-\s]+off|fired|let\s+go|terminated)|(?:I\s+)?(?:quit|resigned)|(?:my\s+)?(?:job|role|contract)\s+ended|until\s+last\s+(?:year|month|week))(?:\s+in\s+(?:19|20)\d{2})?$/i;
const completedDateRange = /\b(?:19|20)\d{2}\s*[-–—]\s*(?:(?:19|20)\d{2}|\d{2})\b/;
const futureAppointment = /\b(?:incoming|future|soon[- ]to[- ]be|joining|will\s+(?:be|join))\b/i;
// Ambassador/community status is not employment evidence. Keep this local to
// its own company claim; an independent job elsewhere in the bio still binds.
const nonEmploymentStatus = /\bambassadors?\b/i;
const ambassadorStatusSource = '(?:(?:community|brand|campus|student|developer|technical|global|regional|volunteer|official|proud)\\s+)*ambassadors?';
const standaloneAmbassadorStatus = new RegExp(`^${ambassadorStatusSource}\\s*[.!]*$`, 'i');
const accountAdjectiveSource = '(?:parody|parodic|satire|satirical|fictional|fake)';
const claimDisclaimerSource = `(?:${accountAdjectiveSource}|jk|joking|just\\s+kidding|just\\s+(?:a\\s+)?joke)`;
// These explicit disclaimers qualify the account's claims even when they
// appear after unrelated hobbies or a separator. Do not widen this to broad
// uncertainty words such as "aspiring", which can describe another interest.
// A title adjacent to a product or skill list is not enough employment
// evidence: "software engineer, OpenAI API, React" describes tool use.
const productUsage = /\b(?:apis?|sdks?|templates?|wrappers?|copilot|plugins?|integrations?|chatgpt|claude|azure|aws|cloud|llama|actions|docs|documentation|tools?|products?|models?|ecosystem|certified|certifications?)\b/i;
const immediateQualifier = new RegExp(`^(?:${historical.source}|${futureAppointment.source}|${uncertain.source}|${productUsage.source}|${claimDisclaimerSource}\\b|\\b(?:not|never|fake|nope)\\b)`, 'i');

function hasUncertain(text: string): boolean {
  // Customer/client/investor describe a relationship unless they modify a
  // complete professional function/title, as in Client Journey Designer.
  if (positiveProfessionalPhrase(rolePhrase(text), '')) return uncertain.test(text.replace(/\b(?:customer|client|investor)\b/gi, match => ' '.repeat(match.length)));
  const contextual = text.replace(/\b(customer|client|investor)\s+([\p{L}-]+)/giu, (match, relation: string, head: string) => workAreaHeads.has(head.toLowerCase()) || professionalHeads.has(head.toLowerCase()) ? ' '.repeat(relation.length) + match.slice(relation.length) : match);
  return uncertain.test(contextual);
}

function rolePhrase(prefix: string): string {
  return prefix.trim().replace(/^[.,:–—-]+\s*/, '').replace(/^(?:and\s+)?(?:(?:now|currently|presently|today)\s*[:,]?\s*)?/i, '').replace(/\s+(?:at|of|for)\s*$/i, '').replace(/[,:(–—-]+\s*$/, '').trim();
}

// A search for someone else to fill a job is not a claim about the bio
// owner. “Hiring Manager” and similar explicit job titles are not requests.
function recruitmentRequest(phrase: string): boolean {
  if (/^hiring\s+(?:manager|lead|specialist|coordinator|director)$/i.test(phrase)) return false;
  return /^(?:hiring|seeking|looking\s+for|recruiting\s+(?:for|an?)|help\s+wanted|job\s+openings?)\b/i.test(phrase);
}

function positiveProfessionalPhrase(phrase: string, companyId: string): boolean {
  const normalized = normalizeRole(phrase);
  if (nonEmploymentStatus.test(normalized) || recruitmentRequest(normalized)) return false;
  if (!normalized || normalized.length > 160 || normalized.split(/\s+/).length > 16 || !/^[\p{L}\p{N}][\p{L}\p{N} .+/'’,&-]*$/u.test(normalized)) return false;
  if (completeWorkAreaUnits.has(normalized.toLowerCase())) return true;
  const compound = normalized.split(/\s*[,/+&]\s*|\s+and\s+/i);
  if (compound.length > 1) return compound.every(part => positiveProfessionalPhrase(part, companyId));
  if (/\b(?:i|my|we|our|you|your|they|their|he|she|in|about|with|using|by|from|to|as|like|than|because|that|who|which|when|where|while|am|is|are|was|were|have|has|want|wants|interested|reading|read|write|create|enjoy|fight|fighting)\b/i.test(normalized)) return false;
  const headedFunction = /^(?:(?:senior|staff|principal|lead|founding|interim|acting|distinguished)\s+)*(?:head|director|manager|vp|president|chief)\s+of\s+(.+)$/i.exec(normalized);
  if (/\bof\b/i.test(normalized) && !headedFunction) return false;
  if (headedFunction) return positiveProfessionalPhrase(headedFunction[1], companyId);
  const words = normalized.toLowerCase().split(/\s+/);
  const tail = words.at(-1)!;
  const qualifiers = new Set(Object.values(ROLE_QUALIFIER_ALIASES).map(value => value.toLowerCase()));
  // These heads have common nonprofessional meanings. They admit bare formal
  // titles and positively supported business/rank modifiers, not arbitrary
  // modifiers as the unambiguous technical job heads do.
  if (tail === 'partner' || tail === 'owner') {
    const formal = tail === 'partner' ? formalPartnerModifiers : formalOwnerModifiers;
    return words.slice(0, -1).every(word => qualifiers.has(word) || formal.has(word));
  }
  if (professionalHeads.has(tail)) return true;
  const ownedAreas = (COMPANY_BY_ID.get(companyId)?.workAreas ?? []).map(area => normalizeRole(area).toLowerCase().split(/\s+/)).sort((a, b) => b.length - a.length);
  if (ownedAreas.some(area => area.join(' ') === words.join(' '))) return true;
  if (tail === 'work' && ownedAreas.some(area => area.join(' ') === words.slice(0, -1).join(' '))) return true;
  const modifiers = words.slice(0, -1);
  // Work-area labels are compositional evidence, not arbitrary adjectives
  // ending in a field noun. Every modifier must itself be professional,
  // technical, a qualifier, or a whole product owned by this organization.
  for (let index = 0; index < modifiers.length;) {
    const word = modifiers[index];
    if (workAreaHeads.has(word) || professionalFunctionModifiers.has(word) || professionalHeads.has(word) || qualifiers.has(word)) { index++; continue; }
    const product = ownedAreas.find(area => area.every((token, offset) => modifiers[index + offset] === token));
    if (!product) return false;
    index += product.length;
  }
  if (relationalFunctionHeads.has(tail)) {
    const unqualified = words.filter(word => !qualifiers.has(word));
    return unqualified.length > 1 && (professionalFunctionModifiers.has(unqualified[0]) || ownedAreas.some(area => area.every((token, index) => unqualified[index] === token) && positiveProfessionalPhrase(unqualified.slice(area.length).join(' '), companyId)));
  }
  if (workAreaHeads.has(tail) || completeWorkAreaUnits.has(tail)) return true;
  return false;
}

function explicitAccountDisclaimer(bio: string): boolean {
  const safe = maskUrlTokens(bio);
  const sentences = bioClauses(safe).flatMap(clause => clause.split(/(?<=[.!?])\s+/u));
  const assertion = new RegExp(`^\\s*[(\\[]?(?:(?:this|my)\\s+(?:account|profile|bio)\\s+(?:is\\s+)?(?:a\\s+)?${accountAdjectiveSource}\\b|(?:I am|I'm|I’m|this is)\\s+(?:a\\s+)?${accountAdjectiveSource}\\s+account\\b|(?:a\\s+)?${accountAdjectiveSource}\\s+(?:account|profile|bio)\\b)`, 'i');
  const standalone = new RegExp(`^\\s*${claimDisclaimerSource}\\s*[.!]*\\s*$`, 'i');
  return sentences.some(sentence => assertion.test(sentence) || sentence.split(/,\s*/).some(part => assertion.test(part)) || standalone.test(sentence));
}

function suffixParts(text: string): { start: number; end: number; text: string }[] {
  const result: { start: number; end: number; text: string }[] = [];
  let start = 0;
  for (const delimiter of text.matchAll(/[,;|\n\r()[\]{}]|[.!?](?=\s|$)/g)) {
    if (delimiter[0] === '.') {
      const token = text.slice(0, delimiter.index! + 1).split(/\s+/).at(-1)!.toLowerCase();
      if (ROLE_ALIASES[token] || ROLE_QUALIFIER_ALIASES[token]) continue;
    }
    result.push({ start, end: delimiter.index!, text: text.slice(start, delimiter.index) });
    start = delimiter.index! + delimiter[0].length;
  }
  result.push({ start, end: text.length, text: text.slice(start) });
  return result;
}

function jobOrAffiliationQualifier(text: string): boolean {
  let part = text.trim().replace(/^[.?!,:\s]+|[.?!,:\s]+$/g, '');
  if (!part) return false;
  const self = /^(?:I am|I'm|I’m)\s+(?:(?:actually|really|truly)\s+)?(?:an?\s+)?(.+)$/i.exec(part);
  if (self) part = self[1];
  if (endedClaim.test(part)) return true;
  if (new RegExp(`^${claimDisclaimerSource}$`, 'i').test(part)) return true;
  const field = '(?:account|profile|bio|job|role|affiliation|claim|title|employment|credentials|work)';
  if (new RegExp(`^(?:(?:this|my|that)\\s+)?${field}\\s+(?:is|was)\\s+(?:a\\s+)?(?:${accountAdjectiveSource}|not\\s+real)\\b`, 'i').test(part)) return true;
  const adjective = new RegExp(`^(${accountAdjectiveSource}|fiction)\\s+(.+)$`, 'i').exec(part);
  if (adjective) {
    if (new RegExp(`^${field}\\b`, 'i').test(adjective[2])) return true;
    // Satire/fiction writing is a genre, not a claim that this job is fake.
    if (/^(?:satire|satirical|parody|parodic|fiction)$/i.test(adjective[1]) && /\b(?:writer|author|editor|producer|stories|reviews|news|articles|videos|sketches|art)$/i.test(adjective[2])) return false;
    return positiveProfessionalPhrase(adjective[2], '');
  }
  const denial = /^(?:not|never|nope)\b\s*(?:(?:really|actually|an?|the|real|current|truly)\b\s*)*(.*)$/i.exec(part);
  return !!denial && (!denial[1] || /^(?:affiliated|employed|working|an? employee)\b/i.test(denial[1]) || positiveProfessionalPhrase(denial[1], ''));
}

function scopedQualificationSuffix(text: string): string {
  let scoped = text;
  for (const join of text.matchAll(/\s+(?:and|&)\s+/gi)) {
    const start = join.index! + join[0].length;
    const topic = suffixParts(text.slice(start))[0];
    // A distinct subject such as "and Claude Community Ambassador" is an
    // independent nonemployment topic. Bare "and Community Ambassador"
    // still describes the adjacent company and must exclude that claim.
    if (!topic || !nonEmploymentStatus.test(topic.text) || standaloneAmbassadorStatus.test(topic.text.trim()) || hasProfessionalTitleWord(topic.text)) continue;
    scoped = scoped.slice(0, join.index) + ' '.repeat(start + topic.end - join.index!) + scoped.slice(start + topic.end);
  }
  for (const part of suffixParts(text)) {
    // The unseparated body is still adjacent company evidence (e.g. API
    // wrappers). Later fragments participate only when they positively
    // qualify this job/affiliation; an excluded personal predicate cannot be
    // reinterpreted by a later raw Not/Fan/adjective keyword scan.
    if (part.start === 0 || ownQualificationFragment(part.text)) continue;
    scoped = scoped.slice(0, part.start) + ' '.repeat(part.end - part.start) + scoped.slice(part.end);
  }
  return scoped;
}

function hasProfessionalTitleWord(text: string): boolean {
  return normalizeRole(text).toLowerCase().split(/[^\p{L}\p{N}-]+/u).some(word => professionalHeads.has(word));
}

function maskNonEmploymentHistory(text: string): string {
  let masked = text;
  const parts = suffixParts(text).flatMap(part => {
    const claims: { start: number; end: number; text: string }[] = [];
    let start = 0;
    for (const join of part.text.matchAll(/\s+(?:and|&)\s+/gi)) {
      claims.push({ start: part.start + start, end: part.start + join.index!, text: part.text.slice(start, join.index) });
      start = join.index! + join[0].length;
    }
    claims.push({ start: part.start + start, end: part.end, text: part.text.slice(start) });
    return claims;
  });
  for (const part of parts) {
    // Former ambassador status does not establish a former-employer list.
    // Approved modifiers belong to the complete status phrase: "Developer
    // Ambassador" does not assert a Developer job. Other professional titles
    // still preserve their history alongside an ambassador aside.
    const outsideStatus = part.text.replace(new RegExp(`\\b${ambassadorStatusSource}\\b`, 'gi'), match => ' '.repeat(match.length));
    if (!nonEmploymentStatus.test(part.text) || hasProfessionalTitleWord(outsideStatus)) continue;
    const safe = part.text.replace(historical, match => ' '.repeat(match.length)).replace(new RegExp(futureAppointment.source, 'gi'), match => ' '.repeat(match.length));
    masked = masked.slice(0, part.start) + safe + masked.slice(part.end);
  }
  return masked;
}

function ownQualificationFragment(text: string): boolean {
  const part = text.trim();
  if (!part) return false;
  if (jobOrAffiliationQualifier(part)) return true;
  // "Claude Community Ambassador" is a separate topic, whereas a bare
  // ", Community Ambassador" qualifies this company backwards.
  if (nonEmploymentStatus.test(part)) return standaloneAmbassadorStatus.test(part);
  if (completedDateRange.exec(part)?.index === 0) return true;
  const status = /^(?:former(?:ly)?|previous(?:ly)?|prev\.?|past|ex[-–—:]?|incoming|future|aspiring|soon[- ]to[- ]be|joining|will\s+be|no\s+longer)\b\s*(.*)$/i.exec(part);
  if (status && (!status[1].trim() || positiveProfessionalPhrase(status[1].replace(/^an?\s+/i, ''), ''))) return true;
  const consumer = /^(?:(?:I am|I'm|I’m)\s+)?(?:an?\s+)?(?:fan(?:s|boys?|girls?|clubs?)?|investor|client|customer)\b/i.test(part);
  if (consumer && hasUncertain(part)) return true;
  return new RegExp(`^(?:${productUsage.source})`, 'i').test(part);
}

function localClaimDisclaimer(text: string): boolean {
  return suffixParts(maskUrlTokens(text)).some(part => jobOrAffiliationQualifier(part.text));
}

function currentWorkBinding(prefix: string): boolean {
  return /^[\s,:–—-]*(?:(?:currently|now|presently|today)(?:\s+working)?\s+at|(?:(?:currently|now|presently|today)\s+)?(?:I\s+)?(?:work(?:ing)?|building|shipping)\s+at)\s*$/i.test(prefix);
}

function explicitProductBinding(prefix: string, mention: string, companyId: string): boolean {
  prefix = independentBoundPrefix(prefix, mention, companyId);
  if (hasUncertain(prefix) || futureAppointment.test(prefix) || lastMatchEnd(historical, prefix) >= 0 || /\b(?:not|never)\b/i.test(prefix)) return false;
  return !!completeBoundRole(prefix, mention, companyId) || currentWorkBinding(prefix);
}

function mentionsIn(text: string): Mention[] {
  const result: Mention[] = [];
  const safeText = maskUrlTokens(text);
  mentionPattern.lastIndex = 0;
  for (const match of safeText.matchAll(mentionPattern)) {
    const start = match.index! + match[1].length;
    result.push({ companyId: termCompany.get(match[2].toLowerCase())!, start, end: start + match[2].length });
  }
  // The @ belongs to the company span, including horizontal spacing after it.
  // Adjoining role@handle syntax still needs the same complete role proof as a
  // spaced claim. Keep raw offsets; never join lines or rewrite bio evidence.
  for (const match of safeText.matchAll(/(?<!@)@[\t\p{Zs}]*([a-z0-9_]{1,15})(?![\p{L}\p{N}_])/giu)) {
    const start = match.index!;
    const end = start + match[0].length;
    const handle = match[1];
    const registered = termCompany.get(`@${handle.toLowerCase()}`);
    for (let index = result.length - 1; index >= 0; index--) {
      if (start < result[index].end && end > result[index].start) result.splice(index, 1);
    }
    if (registered) result.push({ companyId: registered, start, end });
    else {
      const owner = COMPANIES.find(company => company.productHandles?.some(product => product.toLowerCase() === handle.toLowerCase()));
      const previous = result.filter(mention => mention.end <= start).sort((a, b) => b.end - a.end)[0];
      const rawPrefix = safeText.slice(previous?.end ?? 0, start);
      const prefix = previous ? followingClaimBoundary(rawPrefix)?.prefix ?? rawPrefix : rawPrefix;
      if (owner && explicitProductBinding(prefix, text.slice(start, end), owner.id)) result.push({ companyId: owner.id, start, end });
      else result.push({ companyId: `handle:${handle.toLowerCase()}`, start, end, company: { name: handle, handle } });
    }
  }
  // Unregistered names require an explicit "at" connector and a bounded
  // proper organization phrase. Lowercase places and bare names stay unknown.
  for (const match of safeText.matchAll(/\b([aA][tT]|[oO][fF])\s+([\p{Lu}\p{N}][\p{L}\p{N}’'+-]*(?:[ \t]+(?:&[ \t]+)?[\p{Lu}\p{N}][\p{L}\p{N}’'+-]*){0,4})/gu)) {
    if (match[1].toLowerCase() === 'of') {
      const rawSegment = safeText.slice(0, match.index).split(/[,;|•·\n\r]/).at(-1)!.trim().replace(/^(?:(?:now|currently|presently|today|former(?:ly)?|previous(?:ly)?|prev\.?|incoming|future)\s*[:,]?\s+){0,2}/i, '');
      const segment = rolePhrase(independentBoundPrefix(`${rawSegment} of `, '@organization', ''));
      if (!new RegExp(`^${executiveTitleSource}(?:\\s*(?:&|and)\\s*${executiveTitleSource})?$`, 'i').test(segment)) continue;
    }
    const name = match[2];
    const start = match.index! + match[0].length - name.length;
    const end = start + name.length;
    if (name.length > 80 || /^(?:the\s+)?(?:home|school|sea|work|office|university|college|hospital|night|large|heart|war|rest)$/i.test(name)) continue;
    // A capitalized postfix status must not become part of a larger invented
    // employer name ("at OpenAI Community Ambassador"). Registered mentions
    // remain available for their own local status exclusion below.
    if (/\bambassadors?$/i.test(name)) continue;
    const productOwner = COMPANIES.find(company => company.productNames?.some(product => product.toLowerCase() === name.toLowerCase()));
    if (productOwner && explicitProductBinding(safeText.slice(0, start), name, productOwner.id)) {
      result.push({ companyId: productOwner.id, start, end });
      continue;
    }
    const employerParts = name.split(/\s+&\s+/);
    let partOffset = 0;
    const parts = employerParts.map(part => {
      const index = name.indexOf(part, partOffset);
      partOffset = index + part.length;
      const registered = COMPANIES.find(company => company.aliases.some(alias => alias.toLowerCase() === part.toLowerCase()));
      const product = !registered ? COMPANIES.find(company => company.productNames?.some(alias => alias.toLowerCase() === part.toLowerCase()) && explicitProductBinding(safeText.slice(0, start), part, company.id)) : undefined;
      return { name: part, start: start + index, end: start + index + part.length, companyId: registered?.id ?? product?.id };
    });
    if (parts.length > 1 && parts.some(part => part.companyId)) {
      const groups: typeof parts = [];
      for (const part of parts) {
        const prior = groups.at(-1);
        if (!part.companyId && prior && !prior.companyId) {
          prior.end = part.end;
          prior.name = safeText.slice(prior.start, prior.end);
        } else groups.push({ ...part });
      }
      for (const part of groups) {
        if (part.companyId) {
          if (!result.some(mention => mention.start === part.start && mention.end === part.end && mention.companyId === part.companyId)) result.push({ companyId: part.companyId, start: part.start, end: part.end });
          continue;
        }
        const embedded = result.filter(mention => part.start < mention.end && part.end > mention.start);
        if (/^(?:the\s+)?(?:home|school|sea|work|office|university|college|hospital|night|large|heart|war|rest)$/i.test(part.name) || (embedded.length && productUsage.test(part.name))) continue;
        for (const mention of embedded) result.splice(result.indexOf(mention), 1);
        result.push({ companyId: companyIdForName(part.name), start: part.start, end: part.end, company: { name: part.name } });
      }
      continue;
    }
    const overlapping = result.filter(mention => start < mention.end && end > mention.start);
    if (overlapping.some(mention => mention.start === start && mention.end === end)) continue;
    if (overlapping.length) {
      if (overlapping.some(mention => mention.start === start && COMPANY_BY_ID.get(mention.companyId)?.workAreas?.some(area => area.toLowerCase() === safeText.slice(mention.end, end).trim().toLowerCase()))) continue;
      // A larger proper organization phrase is not an alias for its embedded
      // brand word. Product/status suffixes retain the old conservative path.
      if (productUsage.test(name) || hasUncertain(name) || futureAppointment.test(name) || lastMatchEnd(historical, name) >= 0) continue;
      for (const mention of overlapping) result.splice(result.indexOf(mention), 1);
    }
    result.push({ companyId: companyIdForName(name), start, end, company: { name } });
  }
  return result.sort((a, b) => a.start - b.start).slice(0, MAX_CANDIDATES);
}

function lastMatchEnd(pattern: RegExp, text: string): number {
  if (pattern === historical) {
    // Keep indexes stable. Neither Developer Experience aliases nor an explicit
    // layoff of somebody else is evidence of the author's employment history.
    text = text.replace(historicalRoleAliases, match => ' '.repeat(match.length))
      .replace(/\b(?:(?:my|our|your|his|her|their)\s+(?:[\p{L}’'-]+\s+){1,3}|(?:she|he|they)\s+)(?:was|were|got)\s+laid[-\s]+off\b/giu, match => ' '.repeat(match.length));
  }
  pattern.lastIndex = 0;
  let end = -1;
  for (const match of text.matchAll(pattern)) end = match.index! + match[0].length;
  return end;
}

function standalone(text: string, mentions: Mention[]): boolean {
  // Adjacent names such as X@Meta are not a company list or employment proof.
  if (mentions.some((mention, index) => index > 0 && mention.start === mentions[index - 1].end)) return false;
  let remainder = text;
  for (const mention of [...mentions].reverse()) remainder = remainder.slice(0, mention.start) + remainder.slice(mention.end);
  return /^[\s(),&+/–—-]*$/.test(remainder);
}

function firstSentenceSuffix(suffix: string): string {
  const boundary = /\.\s+/.exec(suffix);
  if (!boundary) return suffix;
  const following = suffix.slice(boundary.index + boundary[0].length);
  const qualificationHead = following.replace(/^[^\p{L}\p{N}]+/u, '');
  // Immediate qualifications still bind backwards; independent later prose
  // cannot backdate the completed claim before this sentence boundary. Ignore
  // wrapper punctuation when checking: ". (former)" still qualifies it.
  if (immediateQualifier.test(qualificationHead) || standaloneAmbassadorStatus.test(suffixParts(qualificationHead)[0].text.trim()) || completedDateRange.exec(qualificationHead)?.index === 0) return suffix;
  if (/^[^\p{L}\p{N}]*[([{]/u.test(following)) {
    const wrappedQualification = qualificationHead.split(/[)\]}]/, 1)[0];
    if (lastMatchEnd(historical, wrappedQualification) >= 0 || futureAppointment.test(wrappedQualification) || uncertain.test(wrappedQualification) || productUsage.test(wrappedQualification) || completedDateRange.test(wrappedQualification)) return suffix;
  }
  // Preserve explicit denials even after intervening hobby prose.
  if (/\b(?:not|never|unaffiliated|unofficial)\b/i.test(suffix)) return suffix;
  return suffix.slice(0, boundary.index + 1);
}

function professionalFunctionRole(prefix: string, companyMention: string): string | undefined {
  const match = /^[\s,:–—-]*(?:and\s+)?(?:(?:now|currently|presently|today)\s*[:,]?\s*)?(Design|Engineering|Research|Voice|Audio|Software)\s*(at\s*)?$/i.exec(prefix);
  if (!match || (!companyMention.startsWith('@') && !match[2])) return undefined;
  return normalizeRole(match[1]);
}

function workAreaClaim(prefix: string, companyMention: string): boolean {
  // A broad scope or neutral executive-mode aside can bind a current company
  // without supplying a job title. Relationship/status exclusions run before
  // this check; arbitrary rejected roles and slogans never become a fallback.
  if (currentWorkBinding(prefix)) return true;
  if (companyMention.startsWith('@') && /^[\s,:–—-]*(?:and\s+)?(?:(?:now|currently|presently|today)\s*[:,]?\s*)?(?:everything|all things)\s*$/i.test(prefix)) return true;
  const mode = new RegExp(`^[\\s,:–—-]*(?:and\\s+)?(?:(?:now|currently|presently|today)\\s*[:,]?\\s*)?${executiveTitleSource}\\s+mode\\s*(at\\s*)?$`, 'i').exec(prefix);
  return !!mode && (companyMention.startsWith('@') || !!mode[1]);
}

function companyWorkAreaRole(prefix: string, companyMention: string, companyId: string): string | undefined {
  const areas = COMPANY_BY_ID.get(companyId)?.workAreas;
  if (!areas?.length || prefix.length > 120) return undefined;
  const alternatives = [...areas].sort((a, b) => b.length - a.length).map(escape).join('|');
  const match = new RegExp(`^[\\s,:–—-]*(?:and\\s+)?(?:(?:now|currently|presently|today)\\s*[:,]?\\s*)?(${alternatives})(\\s+at)?\\s*$`, 'i').exec(prefix);
  if (!match || (!companyMention.startsWith('@') && !match[2])) return undefined;
  return areas.find(area => area.toLowerCase() === match[1].toLowerCase());
}

function genericBoundRole(prefix: string, companyMention: string, companyId: string): string | undefined {
  const phrase = rolePhrase(prefix);
  const professionalTitle = professionalHeads.has(normalizeRole(phrase).toLowerCase().split(/\s+/).at(-1)!);
  const atConnector = /\bat\s*$/i.test(prefix);
  const otherConnector = /\b(?:of|for)\s*$/i.test(prefix);
  // Partnership jobs use direct/at bindings; "partner of" is a personal
  // relationship construction rather than evidence of employment.
  if (/\bof\s*$/i.test(prefix) && /\bpartner$/i.test(phrase)) return undefined;
  if (otherConnector && !professionalTitle) return undefined;
  if (!companyMention.startsWith('@') && !atConnector && !(otherConnector && professionalTitle) && !(COMPANY_BY_ID.has(companyId) && professionalTitle)) return undefined;
  if (!phrase || phrase.length > 72 || phrase.split(/\s+/).length > 8 || !/^[\p{L}\p{N}][\p{L}\p{N} &+/'’-]*$/u.test(phrase)) return undefined;
  if (hasUncertain(phrase) || futureAppointment.test(phrase) || lastMatchEnd(historical, phrase) >= 0) return undefined;
  const prose = normalizeRole(phrase).replace(/\bBrowser Use\b/g, 'Browser');
  if (/\b(?:i|my|we|our|you|your|they|their|he|she|love|loves|like|likes|use|uses|building|build|built|powered|contact|email|follow|message|dm|not|never|maybe|might|would|want|wants|hoping|dreaming|learning|learn|student|studying|adjacent)\b/i.test(prose) || /\b(?:with|about|using|via|by)\b/i.test(prose) || /\b(?:of|for|from|to|in|on)\s*$/i.test(prose)) return undefined;
  if (/^(?:everything|all things)$/i.test(phrase)) return undefined;
  if (new RegExp(`^${executiveTitleSource}\\s+mode$`, 'i').test(phrase)) return undefined;
  // Distinctive known products remain company-bound; API is a generic area.
  const proprietary = COMPANIES.some(company => company.workAreas?.some(area => area.toLowerCase() === phrase.toLowerCase() && !/^api$/i.test(area)));
  if (proprietary && !COMPANY_BY_ID.get(companyId)?.workAreas?.some(area => area.toLowerCase() === phrase.toLowerCase())) return undefined;
  return positiveProfessionalPhrase(phrase, companyId) ? phrase : undefined;
}

function segmentedProfessionalRole(prefix: string, mention: string, companyId: string): string | undefined {
  const parts = prefix.split('|').map(part => part.trim());
  if (parts.length !== 3 || parts[2] || !professionalHeads.has(normalizeRole(parts[0]).toLowerCase().split(/\s+/).at(-1)!)) return undefined;
  const functionTail = normalizeRole(parts[1]).toLowerCase().split(/\s+/).at(-1)!;
  if (!workAreaHeads.has(functionTail) && !completeWorkAreaUnits.has(normalizeRole(parts[1]).toLowerCase())) return undefined;
  const title = completeBoundRole(`${parts[0]} at `, mention, companyId);
  const area = completeBoundRole(`${parts[1]} at `, mention, companyId);
  return title && area ? `${normalizeRole(title)}, ${normalizeRole(area)}` : undefined;
}

function productContextRole(prefix: string, mention: string, companyId: string): string | undefined {
  const match = /^(.+?)\s+for\s+(.+)$/i.exec(rolePhrase(prefix));
  if (!match) return undefined;
  const areas = COMPANY_BY_ID.get(companyId)?.workAreas ?? [];
  const products = match[2].split(/\s*[,/+&]\s*|\s+and\s+/i);
  if (!products.length || products.some(product => !areas.some(area => normalizeRole(area).toLowerCase() === normalizeRole(product).toLowerCase()))) return undefined;
  // "for" introduces owned product context, not another employer or a role.
  return completeBoundRole(`${match[1]}${/\bat\s*$/i.test(prefix) ? ' at ' : ' '}`, mention, companyId);
}

function unqualifiedStructuredPrefix(prefix: string): string {
  let body = prefix.trim();
  const leading = new RegExp(`^(?:(?:${futureAppointment.source})\\s+|(?:${historical.source})\\s*|(?:fans?|customers?|clients?)\\s+of\\s+|investors?\\s+in\\s+|using\\s+|(?:not|never)\\s+)`, 'i');
  for (let index = 0; index < 3; index++) {
    const match = leading.exec(body);
    if (!match) break;
    body = body.slice(match[0].length).trim();
  }
  const status = new RegExp(`\\s+${ambassadorStatusSource}\\s*$`, 'i').exec(body);
  if (status) body = body.slice(0, status.index).trim();
  const wrapper = /\s+(\([^()]*\))$/.exec(body);
  if (wrapper && backwardQualification(wrapper[1])) body = body.slice(0, wrapper.index).trim();
  return body;
}

function attachedWorkClaim(prefix: string, mention: string, companyId: string): boolean {
  if (completeBoundRole(prefix, mention, companyId)) return true;
  const body = unqualifiedStructuredPrefix(prefix);
  if (body !== prefix.trim() && completeBoundRole(body, mention, companyId)) return true;
  // An explicit "area for owned products" remains one claim when the final
  // company is a different owner. It must abstain instead of exposing that
  // company as an unrelated company-only fallback.
  return COMPANIES.some(company => !!productContextRole(body, mention, company.id));
}

function completeBoundRole(prefix: string, mention: string, companyId: string): string | undefined {
  // Every role-producing path is anchored to the complete professional phrase;
  // a recognizable final word cannot rescue consumer prose before it.
  // These parsers already anchor an approved complete professional function
  // and its bounded topics. Validate the resulting function, not a slogan or
  // an arbitrary suffix rescued by a final recognizable word.
  if (prefix.includes('|')) return segmentedProfessionalRole(prefix, mention, companyId);
  const productContext = productContextRole(prefix, mention, companyId);
  if (productContext) return productContext;
  const context = rolePhrase(prefix);
  const prose = normalizeRole(context).replace(/\bBrowser Use\b/g, 'Browser');
  if (hasUncertain(context) || futureAppointment.test(context) || lastMatchEnd(historical, context) >= 0 || /\b(?:i|my|we|our|you|your|they|their|he|she|love|loves|like|likes|use|uses|building|build|built|powered|contact|email|follow|message|dm|not|never|maybe|might|would|want|wants|hoping|dreaming|learning|learn|student|studying|adjacent)\b/i.test(prose) || /^(?:get|be|become|keep|make|do|go|stay|think|believe|help(?:ing)?|join|follow|learn|try)\b/i.test(prose)) return undefined;
  const areas = boundWorkAreaList(prefix, mention, companyId);
  if (areas) return areas;
  const structured = compoundExecutiveRole(prefix) ?? professionalFunctionTitleRole(prefix) ?? workDescriptorRole(prefix, mention) ?? professionalFunctionRole(prefix, mention) ?? companyWorkAreaRole(prefix, mention, companyId);
  if (structured && positiveProfessionalPhrase(structured, companyId)) return structured;
  const phrase = rolePhrase(prefix);
  if (!positiveProfessionalPhrase(phrase, companyId)) return undefined;
  return genericBoundRole(prefix, mention, companyId);
}

function boundWorkAreaList(prefix: string, companyMention: string, companyId: string): string | undefined {
  if (!/\bat\s*$/i.test(prefix) || prefix.length > 160) return undefined;
  const body = prefix.trim().replace(/\s+at$/i, '').replace(/^[\s,:–—-]+/, '');
  const parts = body.split(/\s*,\s*/);
  if (parts.length < 2 || parts.length > 4 || parts.some(part => !genericBoundRole(`${part} at `, companyMention, companyId))) return undefined;
  const first = normalizeRole(parts[0]);
  if ([...primaryFunctions].some(fn => first === fn || first.endsWith(` ${fn}`))) return first;
  return parts.map(normalizeRole).join(', ');
}

function compoundExecutiveRole(prefix: string): string | undefined {
  const phrase = prefix.trim().replace(/^[,:–—-]+\s*/, '').replace(/^(?:now|currently|presently|today)\s*[:,]?\s*/i, '').replace(/\s+(?:at|of|for)\s*$/i, '').trim();
  return new RegExp(`^${executiveTitleSource}(?:\\s*(?:&|and)\\s*${executiveTitleSource})+$`, 'i').test(phrase) ? phrase : undefined;
}

function professionalFunctionTitleRole(prefix: string): string | undefined {
  // Keep a supported professional function together with its explicit title.
  // This is anchored to the entire claim prefix, so unrelated consumer prose
  // cannot become a longer title merely because its final word is Manager.
  const match = new RegExp(`^[\\s,:–—-]*(?:and\\s+)?(?:(?:now|currently|presently|today)\\s*[:,]?\\s*)?((?:(?:${qualifierAliasSource})\\s+){0,3}(?:${professionalRelationshipSource})\\s+(?:Engineer|Manager|Director|Lead|Head|Architect|Scientist|Designer|Researcher|Specialist))\\s*[,:(–—-]*\\s*(?:(?:at|of|for)\\s*)?$`, 'i').exec(prefix);
  return match ? normalizeRole(match[1]) : undefined;
}

function backwardQualification(text: string): boolean {
  const safe = maskUrlTokens(text).trim();
  if (/^[([{]+[\s\S]*[)\]}]+$/.test(safe)) {
    return lastMatchEnd(historical, safe) >= 0 || futureAppointment.test(safe) || uncertain.test(safe) || nonEmploymentStatus.test(safe) || localClaimDisclaimer(safe) || completedDateRange.test(safe) || /\b(?:not|never)\b/i.test(safe);
  }
  if (standaloneAmbassadorStatus.test(safe) || endedClaim.test(safe)) return true;
  return /^(?:former(?:ly)?|previous(?:ly)?|prev\.?|ex|past|incoming|future|fan|client|customer|investor|not\s+(?:really|actually)|never|no\s+longer)$/i.test(safe) || (completedDateRange.exec(safe)?.[0] === safe);
}

function maskScopedQualifications(text: string, ranges: { start: number; end: number }[]): string {
  for (const range of ranges) {
    if (range.start >= text.length) continue;
    const end = Math.min(range.end, text.length);
    text = text.slice(0, range.start) + ' '.repeat(end - range.start) + text.slice(end);
  }
  return text;
}

function followingClaimBoundary(suffix: string): { suffix: string; prefix: string; backward: { start: number; end: number }[] } | undefined {
  // Preserve the complete context after the first genuine separator. Never
  // retry a later comma/slash to promote an area from a URL, consumer phrase,
  // or unknown prose. The caller validates this whole prefix for its company.
  const urls = urlTokenRanges(suffix);
  const separators = /,\s*|\s+(?:and|&)\s+|\s+\/\s+|\s+[-–—]\s+/gi;
  const depths: number[] = [];
  let depth = 0;
  const safeSuffix = maskUrlTokens(suffix);
  for (let index = 0; index < suffix.length; index++) {
    depths[index] = depth;
    if (/[([{]/.test(safeSuffix[index])) depth++;
    if (/[)\]}]/.test(safeSuffix[index])) depth = Math.max(0, depth - 1);
  }
  const boundaries: { start: number; end: number }[] = [];
  for (const separator of suffix.matchAll(separators)) {
    if (urls.some(url => separator.index! < url.end && separator.index! + separator[0].length > url.start)) continue;
    if (depths[separator.index!] !== 0) continue;
    boundaries.push({ start: separator.index!, end: separator.index! + separator[0].length });
  }
  if (!boundaries.length) return undefined;
  let ownEnd = boundaries[0].start;
  let nextStart = boundaries[0].end;
  const backward: { start: number; end: number }[] = [];
  // Qualifiers already attached before the first separator belong backwards.
  const ownBody = suffix.slice(0, ownEnd);
  const ownWrapper = /[([{][\s\S]*[)\]}]\s*$/.exec(ownBody);
  if (ownWrapper && backwardQualification(ownWrapper[0])) backward.push({ start: ownWrapper.index, end: ownEnd });
  // Consume only complete, standalone status segments. Never consume an
  // incomplete forward relationship such as "fan of, Codex" or "using,...".
  for (const boundary of boundaries.slice(1)) {
    if (!backwardQualification(suffix.slice(nextStart, boundary.start))) break;
    backward.push({ start: nextStart, end: boundary.start });
    ownEnd = boundary.start;
    nextStart = boundary.end;
  }
  return { suffix: suffix.slice(0, ownEnd), prefix: suffix.slice(nextStart), backward };
}

function workDescriptorRole(prefix: string, companyMention: string): string | undefined {
  // A small set of work functions may be followed by short specialty labels
  // before an official handle. Display only the stated function, never turn
  // the specialty list into a title. A direct "function at company" is also
  // explicit; otherwise company names and prose relationships are insufficient.
  if (prefix.length > 160) return undefined;
  const direct = new RegExp(`^[\\s,:–—-]*(?:and\\s+)?(?:(?:now|currently|presently|today)\\s*[:,]?\\s*)?(${descriptorRoleSource})\\s+at\\s*$`, 'i').exec(prefix);
  if (direct) return normalizeRole(direct[1]);
  if (!companyMention.startsWith('@')) return undefined;
  if (/\b(?:by|for|with|using|use|users?|of|about|via|from|on|to|at|in|around|built?|building|powered|i|we|my|our|you|their|they|learning|learn|student|studying|course|training|tutorials?)\b/i.test(prefix)) return undefined;
  const bare = new RegExp(`^[\\s,:–—-]*(?:and\\s+)?(?:(?:now|currently|presently|today)\\s*[:,]?\\s*)?(${descriptorRoleSource})\\s*$`, 'i').exec(prefix);
  if (bare) return normalizeRole(bare[1]);
  const structured = new RegExp(`^[\\s,:–—-]*(?:and\\s+)?(?:(?:now|currently|presently|today)\\s*[:,]?\\s*)?(${primaryRoleSource})(?:\\s*[,/&]\\s*[\\p{L}\\p{N}][\\p{L}\\p{N} .+#-]{0,35}){1,4}\\s*$`, 'iu').exec(prefix);
  return structured ? normalizeRole(structured[1]) : undefined;
}

function executiveHead(suffix: string): RegExpExecArray | null {
  return new RegExp(`^\\s+(${executiveTitleSource})\\b(?:\\s+by\\s+day)?`, 'i').exec(suffix);
}

function companyFirstExecutive(suffix: string, hasNextCompany: boolean): { role: string; end: number; suffix: string } | undefined {
  const match = executiveHead(suffix);
  if (!match) return undefined;
  // An exact-title denial still qualifies this claim after hobby prose.
  // Scope to this company's text, stopping before the next company mention.
  const title = escape(match[1]).replace(/[- ]+/g, '[- ]?');
  if (new RegExp(`\\b(?:not|never|aspiring|future|incoming)\\s+(?:(?:a|an|the|actually|really|been|was|is|am)\\s+){0,3}${title}\\b`, 'i').test(suffix)) return undefined;
  const remainder = suffix.slice(match[0].length);
  if (/^[\s.!?]*$/.test(remainder)) return { role: match[1], end: match[0].length, suffix };
  if (hasNextCompany && /^\s*(?:and|&)\s*$/i.test(remainder)) return { role: match[1], end: match[0].length, suffix: match[0] };
  if (!/^\s*,/.test(remainder)) return undefined;
  const followingClause = remainder.replace(/^\s*,\s*/, '').split(',')[0];
  // A next company's explicit former/future relationship is scoped forwards.
  const nextRelationship = hasNextCompany && /^(?:former(?:ly)?|previous(?:ly)?|prev\b|past|ex\b|incoming|future|investor|client|customer)\b/i.test(followingClause);
  // A comma can introduce an unrelated hobby, but an immediate qualification
  // still binds to this claim: "OpenAI CEO, aspiring" must not qualify.
  if (!nextRelationship && (lastMatchEnd(historical, followingClause) >= 0 || futureAppointment.test(followingClause) || uncertain.test(followingClause) || productUsage.test(followingClause) || /\b(?:not|never|fake|fiction|nope|kidding)\b/i.test(followingClause))) return undefined;
  return { role: match[1], end: match[0].length, suffix: match[0] };
}

// A possessive subject can introduce an appositive job: "my daughter, a
// scientist at X". Do not discard the subject as if it were a standalone hobby.
function attributesRoleToAnotherPerson(context: string, candidate: string): boolean {
  const subject = context.split(',').at(-1)?.trim().replace(/^(?:proud\s+of|meet|introducing|shout[- ]?out\s+to)\s+/i, '') ?? '';
  if (/^(?:he|she|they)$/i.test(subject)) return true;
  const possessive = /^(?:my|our|your|their|her|his)\s+(.+)$/i.exec(subject);
  if (!possessive) return false;
  // “My neighbour, an Engineer” explicitly describes the other person. Without
  // an article, require a relationship noun, not an unrelated personal aside.
  return (/^\s*an?\s+/i.test(candidate) && /^[\p{L}’'-]+(?:\s+[\p{L}’'-]+){0,2}$/u.test(possessive[1])) ||
    /\b(?:daughter|son|child|parent|mother|mom|mum|father|dad|sister|brother|wife|husband|spouse|partner|friend|colleague|coworker|co-worker|boss|mentor|manager|teammate)$/i.test(possessive[1]);
}

function independentBoundPrefix(prefix: string, companyMention: string, companyId: string): string {
  // A complete new "Founder of X" / "Engineer at X" claim can follow
  // unrelated comma-separated topics without inheriting their prose. Require
  // its own connector or a complete professional title, and never use a later
  // comma to escape a relationship, unfinished binding, denial, URL, or history.
  if (completeBoundRole(prefix, companyMention, companyId) || workAreaClaim(prefix, companyMention)) return prefix;
  const separator = /,\s*|\s+(?:and|&)\s+/gi;
  const boundaries = [...maskUrlTokens(prefix).matchAll(separator)];
  for (const boundary of boundaries.reverse()) {
    const candidate = prefix.slice(boundary.index! + boundary[0].length);
    const role = completeBoundRole(candidate, companyMention, companyId);
    if (!role || (!/\b(?:at|of|for)\s*$/i.test(candidate) && !professionalHeads.has(normalizeRole(role).toLowerCase().split(/\s+/).at(-1)!))) continue;
    const context = maskNonEmploymentHistory(prefix.slice(0, boundary.index));
    if (attributesRoleToAnotherPerson(context, candidate) || urlTokenRanges(context).length || hasUncertain(context) || futureAppointment.test(context) || lastMatchEnd(historical, context) >= 0 || completedDateRange.test(context) || /\b(?:not|never|maybe|might|would|want|hoping|using|use|building|built|powered|love|loves|like|likes|admire|reading|read|learning|student|studying)\b/i.test(context) || /\b(?:with|by|from|to|at|of|for|in|on)\s*(?:,|$)/i.test(context)) return prefix;
    return candidate;
  }
  return prefix;
}

function explicitPostfixRole(suffix: string, companyId: string): boolean {
  // Nonexecutive company-first jobs are not currently admitted, but their
  // explicit title still owns this company. They cannot silently inherit a
  // different preceding title merely because their prefix is a list join.
  const fragment = suffixParts(suffix)[0]?.text.trim();
  if (!fragment) return false;
  const words = fragment.replace(/\s+by\s+day\b.*$/i, '').split(/\s+/);
  return words.some((_word, index) => positiveProfessionalPhrase(words.slice(0, index + 1).join(' '), companyId));
}

function withoutOwnedProductContext(suffix: string, companyId: string): string {
  const areas = COMPANY_BY_ID.get(companyId)?.workAreas?.filter(area => !/^API$/i.test(area));
  if (!areas?.length) return suffix;
  const match = new RegExp(`^\\s+(?:${[...areas].sort((a, b) => b.length - a.length).map(escape).join('|')})(?=$|[\\s.!?,(])`, 'i').exec(suffix);
  return match ? suffix.slice(match[0].length) : suffix;
}

function bareSharedRoleMember(suffix: string): boolean {
  // Borrowing requires positive list syntax. An unseparated description owns
  // this company even when its words are not an admitted professional title.
  const body = suffix.split(',', 1)[0].trim();
  return /^(?:by\s+day)?[\s.!?]*$/i.test(body);
}

function companyDenials(clauses: string[]): Set<string> {
  const denied = new Set<string>();
  for (const clause of clauses) {
    if (/["“”`]/.test(clause) || /^'.*'$/.test(clause.trim())) continue;
    const mentions = mentionsIn(clause);
    let sharedDenial = false;
    for (let index = 0; index < mentions.length; index++) {
      const mention = mentions[index], previous = mentions[index - 1], next = mentions[index + 1];
      const rawPrefix = maskUrlTokens(clause.slice(previous?.end ?? 0, mention.start));
      const prefix = rawPrefix.split(/[,.!?]/).at(-1)!.trim().replace(/^(?:and|&)\s+/i, '');
      // Only a complete self-employment/affiliation denial qualifies. A former
      // title, another person's status, or a location such as a conference does
      // not revoke an independent current claim at the same company.
      const direct = /^(?:(?:I\s+am|I'm|I’m|we\s+are|we're|we’re)\s+)?(?:not|never|no\s+longer)\s+(?:(?:actually|really|currently|presently|now)\s+)*(?:at|with|affiliated\s+(?:with|to)|(?:employed|working)\s+(?:at|by|for|with)|(?:an?\s+)?employee\s+(?:at|of|for))\s*$/i.test(prefix) ||
        /^(?:I\s+|we\s+)?(?:do\s+not|don't|don’t|no\s+longer)\s+work\s+(?:at|for|with)\s*$/i.test(prefix) ||
        /^(?:(?:I\s+am|I'm|I’m)\s+)?unaffiliated\s+with\s*$/i.test(prefix);
      const joined: boolean = sharedDenial && /^[\s,&+/]*(?:(?:and|or)\s*)?$/i.test(rawPrefix);
      const suffix = maskUrlTokens(clause.slice(mention.end, next?.start ?? clause.length));
      const ownSuffix = next ? followingClaimBoundary(suffix)?.suffix ?? suffix : suffix;
      const bounded = /^[\s.!?,]*(?:(?:anymore|any\s+longer|now|currently)\s*)?(?:(?:and|or|&|\/|\+)\s*)?$/i.test(ownSuffix) ||
        /^[\s.!?,]*(?:(?:anymore|any\s+longer|now|currently)\s*)?$/i.test(suffixParts(ownSuffix)[0].text);
      sharedDenial = (direct || joined) && bounded;
      if (sharedDenial) denied.add(mention.companyId);
    }
  }
  return denied;
}

/** Deterministic, conservative bio evidence only. No role or affiliation is
 * inferred from a handle, follower graph, link, or an unknown company name. */
export function parseBio(bio: string): Affiliation[] {
  if (typeof bio !== 'string' || !bio.trim() || bio.length > MAX_BIO_LENGTH) return [];
  if (explicitAccountDisclaimer(bio)) return [];
  const clauses = bioClauses(bio);
  // Contradictory explicit company denials win in either order. Collect them
  // before admitting claims so a later clause cannot leave an earlier badge.
  const deniedCompanies = companyDenials(clauses);
  const found = new Map<string, Affiliation>();
  let historicalList = false;
  let candidates = 0;
  let lastClaimCompanies = new Set<string>();
  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    if (/["“”`]/.test(clause) || /^'.*'$/.test(clause)) continue;
    const mentions = mentionsIn(clause).slice(0, MAX_CANDIDATES - candidates);
    candidates += mentions.length;
    if (!mentions.length) {
      if (jobOrAffiliationQualifier(clause)) {
        for (const companyId of lastClaimCompanies) found.delete(companyId);
        lastClaimCompanies.clear();
      }
      const safeClause = maskNonEmploymentHistory(maskUrlTokens(clause));
      if (lastMatchEnd(historical, safeClause) > lastMatchEnd(currentReset, safeClause)) historicalList = true;
      continue;
    }
    const isStandalone = standalone(clause, mentions);
    // List separators alone do not turn "Former: Apple | Google" into a
    // current affiliation. An explicit fresh title starts a new claim.
    if (historicalList && isStandalone) continue;
    const tail = firstSentenceSuffix(maskUrlTokens(clause.slice(mentions.at(-1)!.end)));
    const sharedTitleList = mentions.slice(1).every((mention, index) => /^[\s,&+/()–—-]*(?:and\s*)?$/i.test(clause.slice(mentions[index].end, mention.start)));
    // A trailing qualifier scopes over the whole shared-title list:
    // "Engineer at Apple and OpenAI (former)" labels neither as current.
    if (sharedTitleList && !nonEmploymentStatus.test(tail) && !explicitPostfixRole(tail, mentions.at(-1)!.companyId) && (lastMatchEnd(historical, tail) >= 0 || completedDateRange.test(tail) || futureAppointment.test(tail))) {
      historicalList = true;
      continue;
    }
    let currentSentenceStart = 0;
    const clauseRoles = new Map<number, string>();
    const clauseCompanyAreas = new Set<number>();
    const clauseCompanyOnly = new Set<number>();
    const companyFirstEnds = new Map<number, number>();
    const followingPrefixes = new Map<number, string>();
    const backwardQualifications: { start: number; end: number }[] = [];
    const clauseClaimCompanies = new Set<string>();
    for (let index = 0; index < mentions.length; index++) {
      const mention = mentions[index];
      const previous = mentions[index - 1];
      const next = mentions[index + 1];
      const prefix = maskScopedQualifications(maskNonEmploymentHistory(maskUrlTokens(clause.slice(0, mention.start))), backwardQualifications);
      let localPrefix = clause.slice(previous?.end ?? 0, mention.start);
      if (previous && companyFirstEnds.has(index - 1)) localPrefix = clause.slice(companyFirstEnds.get(index - 1)!, mention.start);
      if (followingPrefixes.has(index)) localPrefix = followingPrefixes.get(index)!;
      // A parenthesized qualifier immediately after the previous company
      // belongs to that company, not a fresh title following a comma.
      if (previous) localPrefix = localPrefix.replace(/^\s*\((?:incoming|future)\)\s*[,.:]\s*/i, '');
      const companyMention = clause.slice(mention.start, mention.end);
      // A full stop after the previous employer can start a new explicit job.
      // A bare name, job list, or "prev." abbreviation cannot reset history.
      const sentenceBreak = previous && /^[.!?]+\s+/.exec(clause.slice(previous.end, mention.start));
      if (sentenceBreak) {
        const start = previous.end + sentenceBreak[0].length;
        const titlePrefix = clause.slice(start, mention.start);
        if (completeBoundRole(titlePrefix, companyMention, mention.companyId)) {
          currentSentenceStart = start;
          localPrefix = titlePrefix;
        }
      }
      localPrefix = independentBoundPrefix(localPrefix, companyMention, mention.companyId);
      const rawSuffix = clause.slice(mention.end, next?.start ?? clause.length);
      const boundary = next ? followingClaimBoundary(rawSuffix) : undefined;
      if (boundary) followingPrefixes.set(index + 1, boundary.prefix);
      if (boundary) backwardQualifications.push(...boundary.backward.map(range => ({ start: mention.end + range.start, end: mention.end + range.end })));
      const ownSuffix = boundary?.suffix ?? rawSuffix;
      const explicitBinding = companyMention.startsWith('@') || /\bat\s*$/i.test(localPrefix);
      const productScopedSuffix = explicitBinding && (completeBoundRole(localPrefix, companyMention, mention.companyId) || workAreaClaim(localPrefix, companyMention)) ? withoutOwnedProductContext(ownSuffix, mention.companyId) : ownSuffix;
      const validationSuffix = scopedQualificationSuffix(maskUrlTokens(productScopedSuffix));
      if (localClaimDisclaimer(validationSuffix)) continue;
      if (recruitmentRequest(rolePhrase(localPrefix)) || nonEmploymentStatus.test(localPrefix) || nonEmploymentStatus.test(firstSentenceSuffix(validationSuffix))) continue;
      // Title boundaries are syntax, independent of claim acceptance. A skipped
      // "Incoming @Vercel CEO" must not lend CEO to the next company.
      const syntacticExecutive = executiveHead(rawSuffix);
      if (syntacticExecutive) companyFirstEnds.set(index, mention.end + syntacticExecutive[0].length);
      const executive = /^[\s,:/&–—-]*(?:and\s+)?(?:(?:now|currently|presently|today)\s*[:,]?\s*)?$/i.test(localPrefix) ? companyFirstExecutive(validationSuffix, !!next) : undefined;
      const suffix = executive?.suffix ?? firstSentenceSuffix(validationSuffix);
      const nextRelationship = next && /^[\s,./&!?–—-]*(?:and\s+)?(?:former(?:ly)?|previous(?:ly)?|prev\b\.?|past|ex\b|incoming|future|soon[- ]to[- ]be|joining|will\s+(?:be|join)|investor|client|customer|fan\b)/i.test(suffix);
      if (/^[.\/-][\p{L}\p{N}]/u.test(suffix) || urlTokenRanges(localPrefix).length || /(?:^|[\s,])\/\S+\s*$/.test(localPrefix)) continue;
      const sentencePrefix = prefix.slice(currentSentenceStart);
      const historicEnd = lastMatchEnd(historical, sentencePrefix);
      const resetEnd = lastMatchEnd(currentReset, sentencePrefix);
      if (historicEnd > resetEnd) continue;
      // Parenthesized or trailing qualifiers apply backwards to their company.
      // A comma followed by a history marker belongs to the next mention when
      // another company follows: "engineer @OpenAI, ex @Apple".
      const suffixHistory = lastMatchEnd(historical, suffix);
      if (suffixHistory >= 0 && !nextRelationship) continue;
      if (completedDateRange.test(localPrefix) || completedDateRange.test(suffix) || /\buntil\s+(?:19|20)\d{2}\b/i.test(suffix)) continue;
      if (futureAppointment.test(localPrefix) || (!nextRelationship && futureAppointment.test(suffix))) continue;
      if (!nextRelationship && productUsage.test(suffix)) continue;
      if (hasUncertain(localPrefix) || (!nextRelationship && (hasUncertain(suffix) || /\b(?:not|never|fake|fiction|nope)\b/i.test(suffix)))) continue;
      // An imperative remains prose even when it ends with a recognizable
      // professional word or a proper organization after "at".
      if (/^[\s,:–—-]*(?:(?:now|currently|presently|today)\s*[:,]?\s*)?(?:get|be|become|keep|make|do|go|stay|think|believe|help(?:ing)?|join|follow|learn|try)\b/i.test(localPrefix)) continue;
      if (!executive && explicitPostfixRole(suffix, mention.companyId)) continue;
      const statedRole = executive?.role ?? completeBoundRole(localPrefix, companyMention, mention.companyId);
      const companyArea = companyWorkAreaRole(localPrefix, companyMention, mention.companyId);
      let role = statedRole;
      let boundCompanyArea = !!companyArea && !/^API$/i.test(companyArea) && (!statedRole || statedRole === companyArea);
      let boundCompanyOnly = workAreaClaim(localPrefix, companyMention);
      if (!role && previous && mention.start > previous.end && !companyFirstEnds.has(index - 1) && /^[\s,&+/()–—-]*(?:and\s*)?$/i.test(localPrefix) && bareSharedRoleMember(suffix)) {
        const inheritedRole = clauseRoles.get(index - 1);
        const inheritedCompanyArea = clauseCompanyAreas.has(index - 1);
        // A shared professional title can bind multiple employers; a product
        // label only carries to another company that explicitly owns it too.
        if (!inheritedCompanyArea || COMPANY_BY_ID.get(mention.companyId)?.workAreas?.some(area => area === inheritedRole)) {
          role = inheritedRole;
          boundCompanyArea = inheritedCompanyArea && !!role;
        }
        if (!role && clauseCompanyOnly.has(index - 1)) boundCompanyOnly = true;
      }
      if (!role && !(isStandalone && !mention.company) && !boundCompanyOnly) continue;
      // Reject hyperlinks and negated/future/hypothetical job claims.
      if (/(?:https?:\/\/|www\.)\S*$/i.test(prefix) || /\b(?:not|never|maybe|might|would|want\s+to|hoping\s+to|looking\s+to)\b/i.test(localPrefix)) continue;
      if (role) role = normalizeRole(role);
      if (role) clauseRoles.set(index, role);
      if (boundCompanyArea) clauseCompanyAreas.add(index);
      if (boundCompanyOnly) clauseCompanyOnly.add(index);
      clauseClaimCompanies.add(mention.companyId);
      if (!deniedCompanies.has(mention.companyId) && !found.has(mention.companyId)) {
        found.set(mention.companyId, { companyId: mention.companyId, ...(role ? { role } : {}), evidence: clause, ...(mention.company ? { company: mention.company } : {}) });
        if (found.size >= MAX_AFFILIATIONS) return [...found.values()];
      }
    }
    const safeClause = maskScopedQualifications(maskNonEmploymentHistory(maskUrlTokens(clause)), backwardQualifications).slice(currentSentenceStart);
    historicalList = lastMatchEnd(historical, safeClause) > lastMatchEnd(currentReset, safeClause);
    lastClaimCompanies = clauseClaimCompanies;
    if (candidates >= MAX_CANDIDATES) break;
  }
  return [...found.values()];
}
