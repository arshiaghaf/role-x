import type { Affiliation, Company } from './types';

/** Deliberately explicit aliases: generic words such as X, Square, and Apple
 * never match inside another word. Initials are the asset-free badge fallback. */
export const COMPANIES: readonly Company[] = [
  { id: 'arc-institute', name: 'Arc Institute', handles: ['ArcInstitute'], aliases: ['Arc Institute'], initials: 'Arc' },
  { id: 'macrumors', name: 'MacRumors', handles: ['MacRumors'], aliases: ['MacRumors'], initials: 'MR' },
  { id: 'openai', name: 'OpenAI', handles: ['OpenAI'], aliases: ['OpenAI'], initials: 'OA', workAreas: ['Codex App', 'Codex', 'ChatGPT', 'API'], productHandles: ['ChatGPT'], productNames: ['ChatGPT'] },
  { id: 'anthropic', name: 'Anthropic', handles: ['AnthropicAI'], aliases: ['Anthropic'], initials: 'A', workAreas: ['Claude Code', 'Claude API', 'Claude', 'API'] },
  { id: 'apple', name: 'Apple', handles: ['Apple'], aliases: ['Apple'], initials: 'A' },
  { id: 'google', name: 'Google', handles: ['Google'], aliases: ['Google'], initials: 'G' },
  { id: 'deepmind', name: 'Google DeepMind', handles: ['GoogleDeepMind', 'DeepMind'], aliases: ['Google DeepMind', 'DeepMind'], initials: 'DM' },
  { id: 'microsoft', name: 'Microsoft', handles: ['Microsoft'], aliases: ['Microsoft'], initials: 'MS' },
  { id: 'meta', name: 'Meta', handles: ['Meta'], aliases: ['Meta', 'Facebook'], initials: 'M' },
  { id: 'amazon', name: 'Amazon', handles: ['Amazon'], aliases: ['Amazon'], initials: 'A' },
  { id: 'nvidia', name: 'NVIDIA', handles: ['NVIDIA'], aliases: ['NVIDIA'], initials: 'NV' },
  // Tesla's own energy support and Supercharger materials link these exact team handles.
  { id: 'tesla', name: 'Tesla', handles: ['Tesla', 'TeslaEnergy', 'TeslaCharging'], aliases: ['Tesla'], initials: 'T', workAreas: ['Optimus', 'Semi'] },
  // SpaceXSI is the AI organization; its current identity is distinct from SpaceX.
  { id: 'spacex', name: 'SpaceX', handles: ['SpaceX'], aliases: ['SpaceX'], initials: 'SX' },
  { id: 'xsi', name: 'xSI', handles: ['SpaceXSI'], aliases: ['xSI', 'xAI', 'SpaceXSI', '@xAI'], initials: 'SI' },
  { id: 'neuralink', name: 'Neuralink', handles: ['Neuralink'], aliases: ['Neuralink'], initials: 'N' },
  { id: 'starlink', name: 'Starlink', handles: ['Starlink'], aliases: ['Starlink'], initials: 'SL' },
  { id: 'boring-company', name: 'The Boring Company', handles: ['boringcompany'], aliases: ['The Boring Company', 'Boring Company'], initials: 'BC' },
  { id: 'x', name: 'X', handles: ['X'], aliases: ['X'], initials: 'X' },
  { id: 'stripe', name: 'Stripe', handles: ['Stripe'], aliases: ['Stripe'], initials: 'S' },
  { id: 'vercel', name: 'Vercel', handles: ['Vercel'], aliases: ['Vercel'], initials: 'V' },
  { id: 'github', name: 'GitHub', handles: ['GitHub'], aliases: ['GitHub'], initials: 'GH' },
  { id: 'figma', name: 'Figma', handles: ['Figma'], aliases: ['Figma'], initials: 'F' },
  { id: 'notion', name: 'Notion', handles: ['NotionHQ'], aliases: ['Notion'], initials: 'N' },
  { id: 'linear', name: 'Linear', handles: ['Linear'], aliases: ['Linear'], initials: 'L' },
  { id: 'cloudflare', name: 'Cloudflare', handles: ['Cloudflare'], aliases: ['Cloudflare'], initials: 'CF' },
  { id: 'netflix', name: 'Netflix', handles: ['Netflix'], aliases: ['Netflix'], initials: 'N' },
  { id: 'shopify', name: 'Shopify', handles: ['Shopify'], aliases: ['Shopify'], initials: 'S' },
  { id: 'airbnb', name: 'Airbnb', handles: ['Airbnb'], aliases: ['Airbnb'], initials: 'AB' },
  { id: 'salesforce', name: 'Salesforce', handles: ['Salesforce'], aliases: ['Salesforce'], initials: 'SF' },
  { id: 'adobe', name: 'Adobe', handles: ['Adobe'], aliases: ['Adobe'], initials: 'AD' },
] as const;

export const COMPANY_BY_ID: ReadonlyMap<string, Company> = new Map(COMPANIES.map(company => [company.id, company]));

export function companyIdForName(name: string): string {
  return `name:${encodeURIComponent(name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase())}`;
}

/** Registry identities are explicit; unknown identity text comes from evidence. */
export function resolveCompanyRecord(affiliation: Affiliation): Company | undefined {
  const registered = COMPANY_BY_ID.get(affiliation.companyId);
  if (registered) return registered;
  const company = affiliation.company;
  if (!company || typeof company.name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} .&’'+_-]{0,79}$/u.test(company.name) || typeof affiliation.evidence !== 'string' || !affiliation.evidence.trim()) return undefined;
  const escapeText = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (company.handle !== undefined) {
    if (!/^[a-z0-9_]{1,15}$/i.test(company.handle) || affiliation.companyId !== `handle:${company.handle.toLowerCase()}` || company.name.toLowerCase() !== company.handle.toLowerCase()) return undefined;
    if (!new RegExp(`(?<!@)@[\\t\\p{Zs}]*${escapeText(company.handle)}(?![\\p{L}\\p{N}_])`, 'iu').test(affiliation.evidence)) return undefined;
  } else {
    // The public resolver reparses and matches identity/role first. Literal
    // bounded presence also covers a validated second employer after "&".
    if (affiliation.companyId !== companyIdForName(company.name) || !new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeText(company.name)}(?![\\p{L}\\p{N}_])`, 'iu').test(affiliation.evidence)) return undefined;
  }
  const initials = company.name.split(/[\s&]+/).filter(Boolean).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
  return { id: affiliation.companyId, name: company.name, handles: company.handle ? [company.handle] : [], aliases: [company.name], initials: initials || company.name.slice(0, 2).toUpperCase() };
}
