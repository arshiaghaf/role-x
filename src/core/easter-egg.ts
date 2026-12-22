import { hashBio } from './cache';
import type { BioObservation } from './types';
import { compareCodeUnits } from './observation-order';
import {
    exactTechnokingIdentity, relevantEasterEggIdentity, validPublicIdentity,
    TECHNOKING_PRESENTATION, type EasterEggPresentation, type PublicEasterEggIdentity,
} from '../shared/easter-egg';

export const EASTER_EGG_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export interface DatedEasterEggIdentity extends PublicEasterEggIdentity { observedAt: number }

const validTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
function own(value: object, key: string): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}
function identity(value: unknown): PublicEasterEggIdentity | undefined {
    if (!value || typeof value !== 'object') return undefined;
    try {
        const candidate = { handle: own(value, 'handle'), accountId: own(value, 'accountId') };
        if (!validPublicIdentity(candidate) || !relevantEasterEggIdentity(candidate)) return undefined;
        return { handle: candidate.handle.toLowerCase(), accountId: candidate.accountId };
    } catch { return undefined; }
}

/** One independently dated public identity, never a biography-derived claim.
 * A relevant mismatched pair is a tombstone against stale exact-pair snapshots.
 */
export class EasterEggIdentityCache {
    private record: DatedEasterEggIdentity | undefined;

    observe(value: unknown, now = Date.now()): boolean {
        const candidate = identity(value);
        if (!candidate || !validTime(now)) return false;
        const previous = this.record;
        if (previous && previous.observedAt > now) return false;
        if (previous?.observedAt === now) {
            // At equal times a mismatch always beats the exact pair. Two
            // mismatches still suppress the same view; pick one stable record.
            if (exactTechnokingIdentity(candidate)) return false;
            if (!exactTechnokingIdentity(previous) &&
                (compareCodeUnits(candidate.handle, previous.handle) ||
                    compareCodeUnits(candidate.accountId, previous.accountId)) >= 0) return false;
        }
        this.record = { ...candidate, observedAt: now };
        return true;
    }

    snapshot(): DatedEasterEggIdentity[] { return this.record ? [{ ...this.record }] : []; }

    restore(input: unknown, now = Date.now()): void {
        this.clear();
        if (!Array.isArray(input) || !validTime(now)) return;
        for (const value of input) {
            if (!value || typeof value !== 'object') continue;
            try {
                const observedAt = own(value, 'observedAt');
                if (!validTime(observedAt) || observedAt > now || now - observedAt >= EASTER_EGG_TTL_MS) continue;
                this.observe(value, observedAt);
            } catch { /* Invalid local metadata cannot authorize the presentation. */ }
        }
    }

    clear(): void { this.record = undefined; }

    get(handle: string, now = Date.now()): { observation: BioObservation; easterEgg: EasterEggPresentation } | undefined {
        const record = this.record;
        if (!record || !validTime(now) || record.observedAt > now) return undefined;
        if (now - record.observedAt >= EASTER_EGG_TTL_MS) { this.clear(); return undefined; }
        if (typeof handle !== 'string' || handle.toLowerCase() !== record.handle || !exactTechnokingIdentity(record)) return undefined;
        return {
            observation: {
                handle: record.handle, bio: '', bioHash: hashBio(''), observedAt: record.observedAt,
                affiliations: TECHNOKING_PRESENTATION.associations.map(({ companyId }) => ({ companyId, role: TECHNOKING_PRESENTATION.title, evidence: '' })),
            },
            easterEgg: { ...TECHNOKING_PRESENTATION, associations: TECHNOKING_PRESENTATION.associations.map(item => ({ ...item })) },
        };
    }
}
