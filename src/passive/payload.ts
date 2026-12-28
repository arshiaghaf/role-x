import { PASSIVE_LIMITS, type PublicProfile, type PublicData } from './profiles';
import { isCompanyAvatarUrl, type PublicCompanyAvatar } from '../shared/company-avatar';
import { relevantEasterEggIdentity, validPublicIdentity } from '../shared/easter-egg';

// The decoder normalizes all three known relay lanes to present arrays.
export type ProfilePayload = Required<Pick<PublicData, 'profiles' | 'companies' | 'identities'>>;

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(value).every(key => allowed.includes(key));
const handle = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_]{1,15}$/i.test(value);
const classification = (value: unknown) => value === 'business' || value === 'government' || value === 'blue';
const accountId = (value: unknown) => typeof value === 'string' && /^[0-9]{1,30}$/.test(value);

/** Validate the entire page-controlled message before mutating any local cache.
 * These bounds and field lists match the producer; timestamps and affiliations
 * are always derived in the isolated world. This is not authentication: scripts
 * already executing on X can fabricate an otherwise well-formed public claim.
 */
export function decodeProfilePayload(detail: unknown): ProfilePayload | undefined {
  if (typeof detail !== 'string' || detail.length > PASSIVE_LIMITS.maxRelayChars) return undefined;
  let input: unknown;
  try { input = JSON.parse(detail); } catch { return undefined; }
  if (!record(input) || !keys(input, ['profiles', 'companies', 'identities'])) return undefined;
  if (!['profiles', 'companies', 'identities'].some(key => Object.hasOwn(input, key))) return undefined;
  const result: ProfilePayload = { profiles: [], companies: [], identities: [] };
  const accounts = new Set<string>();
  for (const lane of ['profiles', 'companies', 'identities'] as const) {
    if (!Object.hasOwn(input, lane)) continue;
    const values = input[lane];
    if (!Array.isArray(values) || values.length > PASSIVE_LIMITS.maxBatchProfiles) return undefined;
    const seen = new Set<string>();
    for (const value of values) {
      if (!record(value) || !handle(value.handle)) return undefined;
      const name = value.handle.toLowerCase();
      if (seen.has(name)) return undefined;
      seen.add(name); accounts.add(name);
      if (accounts.size > PASSIVE_LIMITS.maxBatchProfiles) return undefined;
      if (lane === 'profiles') {
        if (!keys(value, ['handle', 'bio', 'verifiedType']) || typeof value.bio !== 'string' ||
            value.bio.length > PASSIVE_LIMITS.maxBioChars ||
            (Object.hasOwn(value, 'verifiedType') && !classification(value.verifiedType))) return undefined;
        result.profiles.push({ handle: name, bio: value.bio,
          ...(value.verifiedType ? { verifiedType: value.verifiedType as PublicProfile['verifiedType'] } : {}) });
      } else if (lane === 'companies') {
        if (!keys(value, ['handle', 'avatarUrl', 'accountId', 'verifiedType']) ||
            !['avatarUrl', 'accountId', 'verifiedType'].some(key => Object.hasOwn(value, key)) ||
            (Object.hasOwn(value, 'avatarUrl') && value.avatarUrl !== null && !isCompanyAvatarUrl(value.avatarUrl)) ||
            (Object.hasOwn(value, 'accountId') && !accountId(value.accountId)) ||
            (Object.hasOwn(value, 'verifiedType') && !classification(value.verifiedType))) return undefined;
        result.companies.push({ ...value, handle: name } as unknown as PublicCompanyAvatar);
      } else {
        if (!keys(value, ['handle', 'accountId']) || !validPublicIdentity(value) || !relevantEasterEggIdentity(value)) return undefined;
        result.identities.push({ handle: name, accountId: value.accountId });
      }
    }
  }
  return result;
}
