import { COMPANIES } from './companies';
import { isCompanyAvatarUrl, MAX_COMPANY_AVATARS, type PublicCompanyAvatar } from '../shared/company-avatar';
import type { Company, VerifiedType } from './types';
import { compareCodeUnits, compareObservationOrder } from './observation-order';

export const COMPANY_AVATAR_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export { MAX_COMPANY_AVATARS };
export interface CompanyAvatarRecord extends PublicCompanyAvatar { avatarUrl: Required<PublicCompanyAvatar>['avatarUrl']; observedAt: number; identityInvalidated?: true }
const reviewed = new Set(COMPANIES.flatMap(company => company.handles).map(handle => handle.toLowerCase()));
const classification = (value: unknown): value is VerifiedType => value === 'business' || value === 'blue' || value === 'government';
const validTime = (now: number) => Number.isFinite(now) && now >= 0;

// Valid no-image observations win over a logo at the same time. The explicit
// replacement marker is strongest and carries no identity for the new owner.
const noImageRank = (record: CompanyAvatarRecord): number =>
    record.avatarUrl !== null ? 0 : record.identityInvalidated === true &&
        record.accountId === undefined && record.verifiedType === undefined ? 2 : 1;
const text = (value: unknown): string => typeof value === 'string' ? value : '';
function compareAvatarContent(a: CompanyAvatarRecord, b: CompanyAvatarRecord): number {
    return noImageRank(a) - noImageRank(b) ||
        compareCodeUnits(text(b.accountId), text(a.accountId)) ||
        compareCodeUnits(text(b.verifiedType), text(a.verifiedType)) ||
        compareCodeUnits(text(b.avatarUrl), text(a.avatarUrl));
}

/** Separate company-image metadata; no employee photos, bios, blobs or URL lookups. */
export class CompanyAvatarCache {
    private readonly entries = new Map<string, CompanyAvatarRecord>();
    observe(input: PublicCompanyAvatar, now = Date.now()): boolean {
        if (!input || typeof input !== 'object' || typeof input.handle !== 'string' || !/^[a-z0-9_]{1,15}$/i.test(input.handle) || !validTime(now)) return false;
        const handle = input.handle.toLowerCase();
        const previous = this.entries.get(handle);
        if (previous && (previous.observedAt > now || (previous.observedAt === now && previous.identityInvalidated))) return false;
        if (input.accountId !== undefined && (typeof input.accountId !== 'string' || !/^[0-9]{1,30}$/.test(input.accountId))) return false;
        const verifiedType = classification(input.verifiedType) ? input.verifiedType : undefined;
        const known = reviewed.has(handle), eligible = known || verifiedType === 'business';
        const identityChanged = !!previous && input.accountId !== undefined && input.accountId !== previous.accountId;
        // ID-only evidence may invalidate an existing uncatalogued Business
        // image, never create a personal record or renew the same image's TTL.
        const identityOnly = !eligible && !verifiedType;
        let avatarUrl: string | null;
        if (identityOnly) {
            if (!previous?.avatarUrl || previous.verifiedType !== 'business' || previous.accountId === undefined || !identityChanged) return false;
            avatarUrl = null;
        } else if (!eligible) {
            // An explicitly changed public classification invalidates an old
            // Business image. Retain a dated tombstone against late snapshots.
            avatarUrl = null;
        } else {
            // Missing fields are unknown and never renew the old image's TTL.
            if (input.avatarUrl === undefined) {
                if (!identityChanged) return false;
                avatarUrl = null;
            } else {
                if (input.avatarUrl !== null && !isCompanyAvatarUrl(input.avatarUrl)) {
                    if (!identityChanged) return false;
                    avatarUrl = null;
                } else avatarUrl = input.avatarUrl;
            }
        }
        this.prune(now, true);
        const record: CompanyAvatarRecord = identityOnly
            ? { handle, avatarUrl: null, observedAt: now, identityInvalidated: true }
            : { handle, avatarUrl, observedAt: now,
                ...(input.accountId !== undefined ? { accountId: input.accountId } : {}), ...(verifiedType ? { verifiedType } : {}) };
        this.entries.delete(handle); this.entries.set(handle, record);
        while (this.entries.size > MAX_COMPANY_AVATARS) this.entries.delete(this.entries.keys().next().value!);
        return JSON.stringify(previous) !== JSON.stringify(record);
    }
    forCompany(company: Company, now = Date.now()): string | undefined {
        this.prune(now);
        for (const handle of company.handles) {
            const record = this.entries.get(handle.toLowerCase());
            if (record?.avatarUrl && (reviewed.has(record.handle) || record.verifiedType === 'business')) return record.avatarUrl;
        }
        return undefined;
    }
    identityCandidates(now = Date.now()): string[] {
        this.prune(now);
        return [...this.entries.values()].filter(record => record.avatarUrl && record.verifiedType === 'business' && record.accountId !== undefined &&
            !reviewed.has(record.handle)).map(record => record.handle).sort();
    }
    snapshot(now = Date.now()): CompanyAvatarRecord[] { this.prune(now); return [...this.entries.values()].sort(compareObservationOrder).map(record => ({ ...record })); }
    restore(input: unknown, now = Date.now()): void {
        this.entries.clear();
        if (!Array.isArray(input) || !validTime(now)) return;
        const records = input.filter((value): value is CompanyAvatarRecord => !!value && typeof value === 'object' && typeof value.observedAt === 'number' &&
            validTime(value.observedAt) && value.observedAt <= now && now - value.observedAt < COMPANY_AVATAR_TTL_MS &&
            typeof value.handle === 'string' && /^[a-z0-9_]{1,15}$/i.test(value.handle)).slice(-MAX_COMPANY_AVATARS * 4)
            .map(record => ({ record, handle: record.handle.toLowerCase(), observedAt: record.observedAt }));
        records.sort((a, b) => compareObservationOrder(a, b) || compareAvatarContent(a.record, b.record));
        for (const { record, handle } of records) {
            // Restore real invalidation tombstones too; they carry no image and
            // are never an authorization to attach one to a personal account.
            if (record.avatarUrl === null && record.identityInvalidated === true && record.accountId === undefined &&
                record.verifiedType === undefined && !reviewed.has(handle)) {
                this.entries.delete(handle);
                this.entries.set(handle, { handle, avatarUrl: null, observedAt: record.observedAt, identityInvalidated: true });
            } else if (record.avatarUrl === null && classification(record.verifiedType) &&
                (record.accountId === undefined || (typeof record.accountId === 'string' && /^[0-9]{1,30}$/.test(record.accountId)))) {
                const previous = this.entries.get(handle);
                if (previous?.identityInvalidated && previous.observedAt === record.observedAt) continue;
                this.entries.set(handle, { handle, avatarUrl: null, observedAt: record.observedAt, verifiedType: record.verifiedType, ...(record.accountId !== undefined ? { accountId: record.accountId } : {}) });
            } else this.observe(record, record.observedAt);
        }
        this.prune(now);
    }
    clear(): void { this.entries.clear(); }
    private prune(now: number, retainNewer = false): void {
        if (!validTime(now)) return;
        for (const [handle, record] of this.entries) if (now - record.observedAt >= COMPANY_AVATAR_TTL_MS || (!retainNewer && record.observedAt > now)) this.entries.delete(handle);
        while (this.entries.size > MAX_COMPANY_AVATARS) this.entries.delete(this.entries.keys().next().value!);
    }
}
