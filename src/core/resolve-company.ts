import { COMPANY_BY_ID, resolveCompanyRecord } from './companies';
import { parseBio } from './parser';
import type { Affiliation, Company } from './types';

/** Unknown organization text is rebuilt from its explicit bio evidence. */
export function resolveCompany(affiliation: Affiliation): Company | undefined {
  const registered = COMPANY_BY_ID.get(affiliation.companyId);
  if (registered) return registered;
  if (typeof affiliation.evidence !== 'string') return undefined;
  const evidence = parseBio(affiliation.evidence).find(item => item.companyId === affiliation.companyId && item.role === affiliation.role);
  return evidence?.company ? resolveCompanyRecord(evidence) : undefined;
}
