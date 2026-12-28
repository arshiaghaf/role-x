import type { BioObservation, VerifiedType } from '../core/types';
import { COMPANIES } from '../core/companies';
import { isCompanyAvatarUrl, type PublicCompanyAvatar } from '../shared/company-avatar';
import { exactTechnokingIdentity, relevantEasterEggIdentity, validPublicIdentity, type PublicEasterEggIdentity } from '../shared/easter-egg';

/** Public-bio projection, adapted from X-Posed's MIT-licensed passive walker. */
export interface PublicProfile extends Pick<BioObservation, 'handle' | 'bio'> {
  verifiedType?: VerifiedType;
}

export const PASSIVE_LIMITS = Object.freeze({
  maxResponseChars: 4 * 1024 * 1024,
  maxWalkEntries: 100_000,
  maxProfiles: 500,
  maxBioChars: 4096,
  maxBatchProfiles: 32,
  maxRelayChars: 64 * 1024,
  maxDedupEntries: 500,
  maxPendingXhr: 128,
  dedupMs: 15_000,
});

type RecordObject = Record<string, unknown>;

function object(value: unknown): value is RecordObject {
  return value !== null && typeof value === 'object';
}

/** Never invoke accessors while examining a parsed body or synthetic fixture. */
function own(value: unknown, key: string): unknown {
  if (!object(value)) return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

function handle(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-zA-Z0-9_]{1,15}$/.test(value)
    ? value.toLowerCase() : undefined;
}

/** Do not attach one lane's role, checkmark or image to another explicit identity. */
function coherentUserHandle(user: RecordObject): string | undefined {
  const names = [own(own(user, 'core'), 'screen_name'), own(own(user, 'legacy'), 'screen_name'), own(user, 'screen_name')]
    .filter(value => value !== undefined);
  const namesByLane = names.map(handle);
  const first = namesByLane[0];
  return first && namesByLane.every(name => name === first) ? first : undefined;
}

function completeBio(value: unknown): value is string {
  return typeof value === 'string' && value.length <= PASSIVE_LIMITS.maxBioChars;
}

function verificationType(user: RecordObject): VerifiedType | undefined {
  const raw = own(own(user, 'verification'), 'verified_type');
  const normalized = typeof raw === 'string' && raw.length <= 32 ? raw.trim().toLowerCase() : undefined;
  return normalized === 'business' || normalized === 'government' || normalized === 'blue' ? normalized : undefined;
}

const companyHandles = new Set(COMPANIES.flatMap(company => company.handles.map(name => name.toLowerCase())));

function projectCompany(user: RecordObject, candidates?: ReadonlySet<string>): PublicCompanyAvatar | undefined {
  if (own(user, '__typename') !== 'User') return undefined;
  const legacy = own(user, 'legacy');
  const name = coherentUserHandle(user);
  if (!name) return undefined;
  const verifiedType = verificationType(user);
  const eligible = companyHandles.has(name) || verifiedType === 'business';
  if (!eligible && verifiedType !== 'blue' && verifiedType !== 'government' && !candidates?.has(name)) return undefined;
  const projected: PublicCompanyAvatar = { handle: name, ...(verifiedType ? { verifiedType } : {}) };
  const id = own(user, 'rest_id');
  if (typeof id === 'string' && /^[0-9]{1,30}$/.test(id)) projected.accountId = id;
  if (eligible) {
    const modernAvatar = own(own(user, 'avatar'), 'image_url');
    // A malformed present modern value must never fall back to an older image.
    const legacyAvatar = own(legacy, 'profile_image_url_https');
    const rawAvatar = modernAvatar !== undefined ? modernAvatar : legacyAvatar !== undefined ? legacyAvatar :
      legacy === undefined ? own(user, 'profile_image_url_https') : undefined;
    if (rawAvatar === null || isCompanyAvatarUrl(rawAvatar)) projected.avatarUrl = rawAvatar;
  }
  return projected.avatarUrl !== undefined || projected.verifiedType || projected.accountId ? projected : undefined;
}

const invalidIdentityField = Symbol('invalid public identity field');
function identityField(value: unknown, key: string): unknown {
  if (!object(value)) return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor ? ('value' in descriptor ? descriptor.value : invalidIdentityField) : undefined;
  } catch { return invalidIdentityField; }
}

/** Only the curated candidate handle or numeric ID may enter this identity lane. */
function projectEasterEggIdentity(user: RecordObject): PublicEasterEggIdentity | undefined {
  if (own(user, '__typename') !== 'User') return undefined;
  const core = identityField(user, 'core');
  const legacy = identityField(user, 'legacy');
  if (core === invalidIdentityField || legacy === invalidIdentityField) return undefined;
  const names = [identityField(core, 'screen_name'), identityField(legacy, 'screen_name'), identityField(user, 'screen_name')]
    .filter(value => value !== undefined);
  const handles = names.map(handle);
  if (!handles.length || handles.some(name => !name || name !== handles[0])) return undefined;
  const identity = { handle: handles[0]!, accountId: identityField(user, 'rest_id') };
  if (!validPublicIdentity(identity) || !relevantEasterEggIdentity(identity)) return undefined;
  return identity;
}

function projectUser(user: RecordObject): PublicProfile | undefined {
  if (own(user, '__typename') !== 'User' || !coherentUserHandle(user)) return undefined;
  // Only an explicit public checkmark type qualifies. Blue/legacy booleans,
  // affiliate labels and avatar shapes cannot establish an organization.
  const verifiedType = verificationType(user);
  const verification = verifiedType ? { verifiedType } : {};

  const modernHandle = handle(own(own(user, 'core'), 'screen_name'));
  const modernBio = own(own(user, 'profile_bio'), 'description');
  if (modernHandle && modernBio !== undefined) {
    // An oversized or malformed modern value must not expose a stale legacy bio.
    return completeBio(modernBio) ? { handle: modernHandle, bio: modernBio, ...verification } : undefined;
  }

  // Keep each supported identity and bio source together; never combine unrelated
  // nested strings, tweet text, display names, or an omitted bio with an empty one.
  for (const source of [own(user, 'legacy'), user]) {
    const name = own(source, 'screen_name');
    const legacyHandle = name === undefined ? modernHandle : handle(name);
    const legacyBio = own(source, 'description');
    if (legacyHandle && (!modernHandle || modernHandle === legacyHandle) && completeBio(legacyBio)) {
      return { handle: legacyHandle, bio: legacyBio, ...verification };
    }
  }
  return undefined;
}

/**
 * Project only explicit supported User objects. Limits bound inspected entries,
 * queued nodes, strings, and results; cycles and repeated objects are visited once.
 * Missing/invalid bios never overwrite a known value. Empty strings do.
 */
export interface PublicData {
  profiles: PublicProfile[];
  companies: PublicCompanyAvatar[];
  identities?: PublicEasterEggIdentity[];
}

export function readPublicData(data: unknown, companyCandidates?: ReadonlySet<string>): PublicData {
  if (!object(data)) return { profiles: [], companies: [] };
  const pending: RecordObject[] = [data];
  const visited = new Set<object>();
  const found = new Map<string, PublicProfile>();
  // IDs only distinguish conflicting profile projections within this parse.
  // Neither ordinary IDs nor a record of these conflicts crosses the relay.
  const profileAccountIds = new Map<string, string>();
  const conflictingProfiles = new Set<string>();
  const companies = new Map<string, PublicCompanyAvatar>();
  const identities = new Map<string, PublicEasterEggIdentity>();
  const accounts = new Set<string>();
  const result = (): PublicData => {
    const observed = [...identities.values()];
    // Conflicting representations share one observation time. Never allow an
    // exact pair elsewhere in this payload to conceal a relevant mismatch.
    const conflicting = observed.some(identity => !exactTechnokingIdentity(identity));
    const projected = observed.filter(identity => !conflicting || !exactTechnokingIdentity(identity))
      .sort((a, b) => a.handle.localeCompare(b.handle) || a.accountId.localeCompare(b.accountId));
    return { profiles: [...found.values()], companies: [...companies.values()],
      ...(projected.length ? { identities: projected } : {}) };
  };
  const admit = (name: string) => {
    if (!accounts.has(name) && accounts.size >= PASSIVE_LIMITS.maxProfiles) return false;
    accounts.add(name);
    return true;
  };
  let entries = 0;
  let chars = 0;
  let next = 0;

  const collect = (node: unknown) => {
    if (!object(node)) return;
    const profile = projectUser(node);
    if (profile && admit(profile.handle) && !conflictingProfiles.has(profile.handle)) {
      const previousId = profileAccountIds.get(profile.handle);
      const rawId = own(node, 'rest_id');
      const accountId = typeof rawId === 'string' && /^[0-9]{1,30}$/.test(rawId) ? rawId : undefined;
      if (accountId && previousId && accountId !== previousId) {
        // One payload can include several copies of an author. Distinct
        // accounts sharing a recycled handle are not safely disambiguated by
        // traversal order, even when a third representation is missing its ID.
        conflictingProfiles.add(profile.handle);
        profileAccountIds.delete(profile.handle);
        found.delete(profile.handle);
      } else {
        if (accountId) profileAccountIds.set(profile.handle, accountId);
        const previous = found.get(profile.handle);
        // Omission is unknown only when the owner has not been contradicted.
        found.set(profile.handle, { ...profile, ...(!profile.verifiedType && previous?.verifiedType ? { verifiedType: previous.verifiedType } : {}) });
      }
    }
    const company = projectCompany(node, companyCandidates);
    if (company && admit(company.handle)) {
      const previous = companies.get(company.handle);
      const changedAccount = company.accountId !== undefined && previous?.accountId !== undefined && company.accountId !== previous.accountId;
      const ineligible = !companyHandles.has(company.handle) && company.verifiedType !== undefined && company.verifiedType !== 'business';
      // Missing fields are unknown; explicit null is the only image-clear value.
      const merged = { ...(!changedAccount ? previous : undefined), ...company };
      if (ineligible) delete merged.avatarUrl;
      companies.set(company.handle, merged);
    }
    const identity = projectEasterEggIdentity(node);
    if (identity && admit(identity.handle)) {
      const previous = identities.get(identity.handle);
      // A mismatch always wins over the curated pair, in either input order.
      // Multiple mismatches choose a stable representative rather than letting
      // the traversal order decide which conflicting numeric ID is retained.
      if (!previous || (exactTechnokingIdentity(previous) && !exactTechnokingIdentity(identity)) ||
          (!exactTechnokingIdentity(previous) && !exactTechnokingIdentity(identity) && identity.accountId < previous.accountId)) {
        identities.set(identity.handle, identity);
      }
    }
  };

  // Breadth first prevents one media/quoted-tweet subtree from consuming the
  // entire budget before other timeline entries' shallow author results.
  while (next < pending.length && entries < PASSIVE_LIMITS.maxWalkEntries) {
    const node = pending[next++];
    if (visited.has(node)) continue;
    visited.add(node);
    entries++;
    collect(node);
    // These are explicit X author-result lanes, not identity guesses. Projecting
    // their complete User now protects ordinary authors from broad reply/media
    // arrays that can exhaust the generic walk before its next level.
    collect(own(own(node, 'user_results'), 'result'));
    collect(own(own(own(node, 'core'), 'user_results'), 'result'));

    try {
      for (const key in node) {
        if (++entries > PASSIVE_LIMITS.maxWalkEntries) break;
        const descriptor = Object.getOwnPropertyDescriptor(node, key);
        if (!descriptor || !('value' in descriptor)) continue;
        chars += key.length;
        const value: unknown = descriptor.value;
        if (typeof value === 'string') chars += value.length;
        if (chars > PASSIVE_LIMITS.maxResponseChars) return result();
        if (object(value) && !visited.has(value)) pending.push(value);
      }
    } catch {
      // A hostile object/proxy cannot interfere with the host's normal reader.
    }
  }
  return result();
}

/** Preserve the public bio-only projection contract. */
export function readProfiles(data: unknown): PublicProfile[] {
  return readPublicData(data).profiles;
}
