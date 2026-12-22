import { parseBio } from './parser';
import { COMPANIES } from './companies';
import type { BioObservation, VerifiedType } from './types';
import { compareCodeUnits, compareObservationOrder } from './observation-order';

export const MAX_CACHE_ENTRIES = 500;
export const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
const MAX_BIO_LENGTH = 10_000;
const normalizeHandle = (handle: string): string => typeof handle === 'string' ? handle.trim().replace(/^@/, '').toLowerCase() : '';
const validHandle = (handle: string): boolean => /^[a-z0-9_]{1,15}$/.test(handle);
const clone = (observation: BioObservation): BioObservation => ({ ...observation, ...(observation.verification ? { verification: { ...observation.verification } } : {}), affiliations: observation.affiliations.map(item => ({ ...item, ...(item.company ? { company: { ...item.company } } : {}) })) });
// Same-time conflicts have no reliable chronology. Protect explicit removals
// and Business suppression; use code-unit order only between remaining peers.
const compareVerificationType = (a: VerifiedType, b: VerifiedType): number =>
  Number(a === 'business') - Number(b === 'business') || compareCodeUnits(b, a);
const validType = (value: unknown): value is VerifiedType => value === 'business' || value === 'government' || value === 'blue';
function verificationAt(value: unknown, now: number): BioObservation['verification'] {
  if (!value || typeof value !== 'object') return undefined;
  const { type, observedAt } = value as { type?: unknown; observedAt?: unknown };
  return validType(type) && typeof observedAt === 'number' && Number.isFinite(observedAt) && observedAt >= 0 && observedAt <= now && now - observedAt < CACHE_TTL_MS
    ? { type, observedAt } : undefined;
}
// Only exact owner handles in the reviewed organization catalog qualify. This
// local catalog is not a dynamic identity check; aliases and bio mentions do not.
const organizationOwners = new Set(COMPANIES.flatMap(company => [...company.handles, ...(company.productHandles ?? [])].map(handle => handle.toLowerCase())));
const affiliationsFor = (handle: string, bio: string, verification: BioObservation['verification']) =>
  organizationOwners.has(handle) || verification?.type === 'business' ? [] : parseBio(bio);

/** FNV-1a over UTF-16 code units, stable across sessions. This is a change
 * detector, not an identity, security, or authentication primitive. */
export function hashBio(bio: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bio.length; i++) hash = Math.imul(hash ^ bio.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export class BioCache {
  private readonly entries = new Map<string, BioObservation>();

  observe(handle: string, bio: string, now = Date.now(), verifiedType?: VerifiedType): BioObservation {
    const normalized = normalizeHandle(handle);
    if (!validHandle(normalized) || typeof bio !== 'string' || bio.length > MAX_BIO_LENGTH || !Number.isFinite(now) || now < 0) {
      throw new TypeError('A valid public handle, bio string, and observation time are required.');
    }
    const existing = this.entries.get(normalized);
    // Out-of-order passive captures must not resurrect an older claim. Check
    // before pruning, since their older clock must not delete newer records.
    if (existing && existing.observedAt > now) return clone(existing);
    this.prune(now, true);
    const verification = validType(verifiedType) ? { type: verifiedType, observedAt: now } : verificationAt(existing?.verification, now);
    const observation: BioObservation = { handle: normalized, bio, bioHash: hashBio(bio), observedAt: now, affiliations: affiliationsFor(normalized, bio, verification), ...(verification ? { verification } : {}) };
    // Observation order governs eviction. Reading a stale badge cannot keep it
    // alive, and an observed empty description replaces any previous claim.
    this.entries.delete(normalized);
    this.entries.set(normalized, observation);
    while (this.entries.size > MAX_CACHE_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
    return clone(observation);
  }

  /** A public classification updates an existing bio without making it fresh. */
  observeVerification(handle: string, type: VerifiedType, now = Date.now()): boolean {
    const normalized = normalizeHandle(handle);
    if (!validHandle(normalized) || !validType(type) || !Number.isFinite(now) || now < 0) return false;
    const existing = this.entries.get(normalized);
    if (!existing || existing.observedAt > now || now - existing.observedAt >= CACHE_TTL_MS ||
        (existing.verification && (existing.verification.observedAt > now ||
          (existing.verification.observedAt === now && existing.verification.type === type)))) return false;
    existing.verification = { type, observedAt: now };
    existing.affiliations = affiliationsFor(existing.handle, existing.bio, existing.verification);
    return true;
  }

  get(handle: string, now = Date.now()): BioObservation | undefined {
    this.prune(now);
    const observation = this.entries.get(normalizeHandle(handle));
    return observation ? clone(observation) : undefined;
  }

  clear(): void { this.entries.clear(); }

  snapshot(): BioObservation[] { return [...this.entries.values()].sort(compareObservationOrder).map(clone); }

  restore(input: unknown, now = Date.now()): void {
    this.entries.clear();
    if (!Array.isArray(input) || !Number.isFinite(now) || now < 0) return;
    const records: { handle: string; bio: string; observedAt: number; verification?: BioObservation['verification'] }[] = [];
    for (const value of input) {
      if (!value || typeof value !== 'object') continue;
      const { handle, bio, observedAt } = value;
      const normalized = normalizeHandle(handle);
      if (!validHandle(normalized) || typeof bio !== 'string' || bio.length > MAX_BIO_LENGTH || typeof observedAt !== 'number' || !Number.isFinite(observedAt) || observedAt < 0 || observedAt > now || now - observedAt >= CACHE_TTL_MS) continue;
      // Classification can change without a new bio, but must have its own
      // valid, unexpired timestamp. Neither lane may renew the other's TTL.
      const verification = verificationAt(value.verification, now);
      records.push({ handle: normalized, bio, observedAt, ...(verification ? { verification } : {}) });
    }
    // Reparse untrusted local data rather than restoring arbitrary company IDs,
    // roles, evidence, or a claimed hash. Latest observation wins per handle.
    records.sort((a, b) => compareObservationOrder(a, b) ||
      Number(a.bio === '') - Number(b.bio === '') || compareCodeUnits(b.bio, a.bio));
    const classifications = new Map<string, NonNullable<BioObservation['verification']>>();
    for (const record of records) {
      this.observe(record.handle, record.bio, record.observedAt);
      const previous = classifications.get(record.handle);
      if (record.verification && (!previous ||
          (record.verification.observedAt - previous.observedAt ||
            compareVerificationType(record.verification.type, previous.type)) > 0)) {
        // Keep at most the same bounded set of current handles as the bio cache.
        classifications.set(record.handle, record.verification);
      }
      if (classifications.size > MAX_CACHE_ENTRIES) {
        for (const handle of classifications.keys()) if (!this.entries.has(handle)) classifications.delete(handle);
      }
    }
    for (const [handle, verification] of classifications) {
      const observation = this.entries.get(handle);
      if (!observation) continue;
      observation.verification = verification;
      observation.affiliations = affiliationsFor(handle, observation.bio, verification);
    }
    this.prune(now);
  }

  private prune(now: number, retainNewer = false): void {
    if (!Number.isFinite(now) || now < 0) return;
    for (const [handle, observation] of this.entries) {
      if (now - observation.observedAt >= CACHE_TTL_MS || (!retainNewer && observation.observedAt > now)) this.entries.delete(handle);
      else if (observation.verification && (!retainNewer || observation.verification.observedAt <= now) && !verificationAt(observation.verification, now)) {
        delete observation.verification;
        observation.affiliations = affiliationsFor(observation.handle, observation.bio, undefined);
      }
    }
  }
}
