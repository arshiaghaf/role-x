/** Bounded semantic aliases; an ambiguous acronym is never expanded to a job. */
export const ROLE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  dx: 'Developer Experience', devex: 'Developer Experience', 'dev ex': 'Developer Experience', 'dev-ex': 'Developer Experience', 'developer experience': 'Developer Experience',
  devrel: 'Developer Relations', 'dev rel': 'Developer Relations', 'developer relations': 'Developer Relations',
  engineering: 'Engineering', eng: 'Engineering', 'eng.': 'Engineering', engineer: 'Engineer', engr: 'Engineer', 'engr.': 'Engineer',
  swe: 'Software Engineer', 'software eng': 'Software Engineer', 'software eng.': 'Software Engineer', 'software engineer': 'Software Engineer',
  'software engineering': 'Software Engineering', 'software dev': 'Software Developer', 'software developer': 'Software Developer', software: 'Software',
  'front end': 'Frontend', 'front-end': 'Frontend', frontend: 'Frontend', 'back end': 'Backend', 'back-end': 'Backend', backend: 'Backend',
  'full stack': 'Full Stack', 'full-stack': 'Full Stack', fullstack: 'Full Stack',
  design: 'Design', designer: 'Designer', 'product design': 'Product Design', 'product designer': 'Product Designer', 'design engineer': 'Design Engineer',
  'ux design': 'UX Design', 'ui design': 'UI Design', 'ux designer': 'UX Designer', 'ui designer': 'UI Designer',
  product: 'Product', 'product manager': 'Product Manager', 'product mgr': 'Product Manager', 'product management': 'Product Management',
  research: 'Research', researcher: 'Researcher', 'research scientist': 'Research Scientist', 'research engineer': 'Research Engineer', 'research eng': 'Research Engineer',
  'engineering manager': 'Engineering Manager', 'eng manager': 'Engineering Manager', 'eng. manager': 'Engineering Manager',
  'customer engineer': 'Customer Engineer', 'customer success': 'Customer Success', 'investor relations': 'Investor Relations',
  'api platform': 'API Platform', voice: 'Voice', audio: 'Audio',
  browsers: 'Browser', browser: 'Browser', 'browser use': 'Browser Use',
  'post-training': 'Post-training', 'post training': 'Post-training',
  'self-driving': 'Self-Driving', 'self driving': 'Self-Driving',
  ops: 'Operations', operations: 'Operations', manufacturing: 'Manufacturing',
  'vehicle service': 'Vehicle Service',
});

export const ROLE_QUALIFIER_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  sr: 'Senior', 'sr.': 'Senior', senior: 'Senior', jr: 'Junior', 'jr.': 'Junior', junior: 'Junior',
  staff: 'Staff', principal: 'Principal', lead: 'Lead', founding: 'Founding',
  interim: 'Interim', acting: 'Acting', distinguished: 'Distinguished',
});

/** Shared spellings for display typography; values do not imply an expansion. */
export const ROLE_TOKEN_CASE: Readonly<Record<string, string>> = Object.freeze({
  ceo: 'CEO', cto: 'CTO', coo: 'COO', cfo: 'CFO', cpo: 'CPO', cio: 'CIO', ciso: 'CISO',
  vp: 'VP', svp: 'SVP', evp: 'EVP', ai: 'AI', ml: 'ML', llm: 'LLM', llms: 'LLMs',
  api: 'API', apis: 'APIs', sdk: 'SDK', sdks: 'SDKs', ux: 'UX', ui: 'UI',
  mcp: 'MCP', plugins: 'Plugins', skills: 'Skills', safety: 'Safety', alignment: 'Alignment', evals: 'Evals', head: 'Head',
  engineer: 'Engineer', manager: 'Manager', director: 'Director', architect: 'Architect', scientist: 'Scientist', designer: 'Designer', researcher: 'Researcher', specialist: 'Specialist',
  writer: 'Writer', analyst: 'Analyst', executive: 'Executive', operations: 'Operations', customer: 'Customer', client: 'Client', investor: 'Investor', support: 'Support', experience: 'Experience', services: 'Services', relations: 'Relations',
  partner: 'Partner', owner: 'Owner', creator: 'Creator', work: 'Work', leading: 'Leading',
  pm: 'PM', se: 'SE', ds: 'DS', pd: 'PD', em: 'EM', qa: 'QA', sre: 'SRE', mts: 'MTS', dots: 'Dots',
  ios: 'iOS', macos: 'macOS', ipados: 'iPadOS', visionos: 'visionOS', watchos: 'watchOS', tvos: 'tvOS',
  openai: 'OpenAI', chatgpt: 'ChatGPT', codex: 'Codex', anthropic: 'Anthropic', claude: 'Claude',
  spacex: 'SpaceX', github: 'GitHub', gitlab: 'GitLab', linkedin: 'LinkedIn', youtube: 'YouTube', nvidia: 'NVIDIA',
  aws: 'AWS', gcp: 'GCP', sql: 'SQL', gpu: 'GPU', gpus: 'GPUs', cpu: 'CPU', cpus: 'CPUs',
  javascript: 'JavaScript', typescript: 'TypeScript', 'node.js': 'Node.js', nodejs: 'Node.js',
  swiftui: 'SwiftUI', uikit: 'UIKit', xcode: 'Xcode', react: 'React', 'c++': 'C++', 'c#': 'C#',
});

const aliases = { ...ROLE_ALIASES, ...ROLE_QUALIFIER_ALIASES };
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const aliasPattern = new RegExp(`(^|[^\\p{L}\\p{N}_])(${Object.keys(aliases).sort((a, b) => b.length - a.length).map(key => escape(key).replace(/ /g, '\\s+')).join('|')})(?=$|[^\\p{L}\\p{N}_])`, 'giu');

/** Normalize stated role semantics only. Bio evidence and organization identity
 * are not inputs, and no title is inferred from an ambiguous short acronym. */
export function normalizeRole(role: string): string {
  if (typeof role !== 'string') return '';
  const text = role.trim().replace(/\s+/g, ' ');
  if (!text || text.length > 512) return text;
  const semantic = text.replace(aliasPattern, (_match, boundary: string, alias: string) => boundary + aliases[alias.toLowerCase().replace(/\s+/g, ' ')]);
  return semantic.replace(/[\p{L}\p{N}]+(?:\.[\p{L}\p{N}]+)*(?:[+#]+)?/gu, token => ROLE_TOKEN_CASE[token.toLowerCase()] ?? token);
}
