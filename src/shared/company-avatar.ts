import type { VerifiedType } from '../core/types';

export const MAX_COMPANY_AVATARS = 256;
export const COMPANY_AVATAR_CANDIDATES_EVENT = 'x-role:company-avatar-candidates';

/** Public fields from one exact X User identity, never an employee's presentation. */
export interface PublicCompanyAvatar {
    handle: string;
    avatarUrl?: string | null;
    accountId?: string;
    verifiedType?: VerifiedType;
}

/** Static public X avatar URLs only; never credentials, redirects, arbitrary hosts or schemes. */
export function isCompanyAvatarUrl(value: unknown): value is string {
    if (typeof value !== 'string' || value.length > 1024) return false;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.hostname === 'pbs.twimg.com' && !url.port &&
            !url.username && !url.password && !url.search && !url.hash &&
            /^\/profile_images\/[0-9]{1,30}\/[a-zA-Z0-9_-]{1,200}\.(?:jpg|jpeg|png|webp)$/i.test(url.pathname);
    } catch { return false; }
}
