/** Curated product behavior, separate from biography-derived claims.
 * Identity verified on the public X profile DOM on 2026-11-01: exact handle,
 * numeric follow-control marker and connect_people user_id agree.
 */
export const TECHNOKING_ACCOUNT = Object.freeze({ handle: 'elonmusk', accountId: '44196397' });
export interface PublicEasterEggIdentity { handle: string; accountId: string }
export interface EasterEggPresentation {
    kind: 'technoking';
    title: 'Technoking';
    associations: readonly { companyId: string; description: string; serviceOf?: string }[];
}
export const TECHNOKING_PRESENTATION: EasterEggPresentation = Object.freeze({
    kind: 'technoking', title: 'Technoking',
    associations: Object.freeze([
        { companyId: 'tesla', description: 'Electric vehicles, energy, robotics' },
        { companyId: 'spacex', description: 'Rockets and space exploration' },
        { companyId: 'neuralink', description: 'Brain-computer interfaces' },
        { companyId: 'starlink', description: 'Satellite internet, operated by SpaceX', serviceOf: 'spacex' },
        { companyId: 'x', description: 'Social media' },
        { companyId: 'boring-company', description: 'Tunnels and transportation' },
    ]),
});
export function validPublicIdentity(value: unknown): value is PublicEasterEggIdentity {
    if (!value || typeof value !== 'object') return false;
    const { handle, accountId } = value as PublicEasterEggIdentity;
    return typeof handle === 'string' && /^[a-z0-9_]{1,15}$/i.test(handle) && typeof accountId === 'string' && /^[0-9]{1,30}$/.test(accountId);
}
export function relevantEasterEggIdentity(value: PublicEasterEggIdentity): boolean {
    return value.handle.toLowerCase() === TECHNOKING_ACCOUNT.handle || value.accountId === TECHNOKING_ACCOUNT.accountId;
}
export function exactTechnokingIdentity(value: PublicEasterEggIdentity): boolean {
    return value.handle.toLowerCase() === TECHNOKING_ACCOUNT.handle && value.accountId === TECHNOKING_ACCOUNT.accountId;
}
