/** Local, passive Role-X content entry. No fetch, credentials, or private API. */
import { BioCache, MAX_CACHE_ENTRIES, resolveCompany, type VerifiedType } from '../core/index';
import { DEFAULT_SETTINGS, normalizeSettings, readSettings, getStorage, type Settings } from '../shared/settings';
import { createLifecycle } from '../shared/lifecycle.js';
import { collectIdentities, collectVisibleBios, findInsertionPoint, ownerPresentation, visibleBioOwner, visibleBioText } from './dom';
import { RoleDetails, updateBadge } from './ui';
import { APP_VERSION } from '../shared/version';
import { ExtensionContext } from '../shared/context';
import { CompanyAvatarCache } from '../core/company-avatars';
import { EasterEggIdentityCache } from '../core/easter-egg';
import { decodeProfilePayload } from '../passive/payload';
import { COMPANY_AVATAR_CANDIDATES_EVENT } from '../shared/company-avatar';
import { CACHE_CLEARED_EVENT, cacheClearTime, observationsAfterClear } from '../shared/cache-fence';

let session: Promise<() => void> | undefined;
export function startContent(): Promise<() => void> {
    if (session) return session;
    session = initialize(); return session;
}

async function initialize(): Promise<() => void> {
    const startedAt = Date.now();
    const lifecycle = createLifecycle();
    const context = new ExtensionContext(() => shutdown());
    const cache = new BioCache();
    const companyAvatars = new CompanyAvatarCache();
    const easterEggIdentities = new EasterEggIdentityCache();
    const details = new RoleDetails(context);
    let storage: chrome.storage.StorageArea | undefined;
    const badges = new Map<HTMLElement, { badge: HTMLElement; fingerprint: string }>();
    const descriptions = new WeakMap<HTMLElement, string>();
    let settings: Settings = { ...DEFAULT_SETTINGS, enabled: false };
    let preferencesReady = false;
    let hydrationStarted = false;
    // Metadata can arrive while the optional initial storage read is pending.
    // Keep just the bounded, volatile classification; never seed a bio for it.
    let startingClasses: Map<string, { type: VerifiedType; at: number }> | undefined = new Map();
    let settingsRevision = 0;
    let loaded = false;
    let scanTimer: ReturnType<typeof setTimeout> | undefined;
    let writeTimer: ReturnType<typeof setTimeout> | undefined;
    let lastSaved = '';
    let lastCompanyCandidates = '';
    let lastSavedAvatars = '';
    let lastSavedIdentities = '';
    let clearGeneration = 0;
    let clearedAt = 0;
    let stopped = false;
    let runtimeId: string | undefined;

    function diagnostic(state: 'starting' | 'active' | 'paused' | 'invalidated'): void {
        if (!context.active && state !== 'invalidated') return;
        if (document.documentElement) {
            document.documentElement.dataset.xRoleVersion = APP_VERSION;
            document.documentElement.dataset.xRoleState = state;
        }
    }
    function contextActive(): boolean {
        if (stopped || !context.active) return false;
        context.run(() => {
            const current = typeof chrome !== 'undefined' ? chrome.runtime?.id : undefined;
            // Mocks/non-extension fixtures may never provide runtime.id. Only a
            // previously established real ID can diagnose a disappeared context.
            if (runtimeId && current !== runtimeId) throw new Error('Extension context invalidated.');
            if (current) runtimeId = current;
        });
        return context.active && !stopped;
    }
    function shutdown(): void {
        // A synchronous invalidation may happen before startContent assigns its
        // startup promise. Repeated explicit cleanup must clear that dead entry.
        if (stopped) { session = undefined; return; }
        stopped = true; startingClasses = undefined;
        window.dispatchEvent(new CustomEvent('x-role:enabled', { detail: JSON.stringify({ enabled: false }) }));
        loaded = false; preferencesReady = false; clearGeneration++;
        clearTimeout(scanTimer); clearTimeout(writeTimer);
        lifecycle.dispose(); removeBadges(); details.destroy();
        diagnostic(context.active ? 'paused' : 'invalidated');
        context.deactivate(); session = undefined;
    }
    diagnostic('starting');
    if (contextActive()) storage = context.run(getStorage);

    function rememberClear(value: unknown): boolean {
        const marker = cacheClearTime(value);
        if (marker <= clearedAt) return false;
        clearedAt = marker; clearGeneration++; clearTimeout(writeTimer);
        if (startingClasses) for (const [handle, entry] of startingClasses) {
            if (entry.at <= clearedAt) startingClasses.delete(handle);
        }
        // A stale storage.set may finish after Clear cache. The independent
        // marker also prevents that old snapshot from being restored later.
        cache.restore(observationsAfterClear(cache.snapshot(), clearedAt));
        companyAvatars.restore(observationsAfterClear(companyAvatars.snapshot(), clearedAt));
        easterEggIdentities.restore(observationsAfterClear(easterEggIdentities.snapshot(), clearedAt));
        lastSaved = ''; lastSavedAvatars = ''; lastSavedIdentities = '';
        // Only a clear during this session invalidates staged network reads.
        // A historical marker discovered on startup still filters persisted data,
        // but must not discard this fresh tab's first observable response.
        if (marker >= startedAt && contextActive()) {
            window.dispatchEvent(new CustomEvent(CACHE_CLEARED_EVENT));
            sendCompanyCandidates(true);
        }
        removeBadges(); schedule();
        return true;
    }

    function mergeSaved(input: unknown): void {
        if (!Array.isArray(input)) return;
        // Restore reparses the bio and independently reconciles its verification.
        // An early classification may attach to an existing bio, never create
        // one or renew its timestamp (even if the bio was refreshed meanwhile).
        cache.restore(observationsAfterClear([...input, ...cache.snapshot()], clearedAt));
        const pending = startingClasses;
        if (pending?.size) {
            const records = cache.snapshot();
            const evidence = records.flatMap(record => {
                const entry = pending.get(record.handle);
                return entry ? [{ ...record, verification: { type: entry.type, observedAt: entry.at } }] : [];
            });
            if (evidence.length) cache.restore([...records, ...evidence]);
        }
    }

    function mergeSavedAvatars(input: unknown): void {
        if (!Array.isArray(input)) return;
        companyAvatars.restore(observationsAfterClear([...input, ...companyAvatars.snapshot()], clearedAt));
        sendCompanyCandidates();
    }

    function mergeSavedIdentities(input: unknown): void {
        if (!Array.isArray(input)) return;
        const before = JSON.stringify(easterEggIdentities.snapshot());
        easterEggIdentities.restore(observationsAfterClear([...input, ...easterEggIdentities.snapshot()], clearedAt));
        // Read-before-write can discover newer cross-tab identity evidence before
        // its onChanged event arrives. Update visible provenance immediately.
        if (before !== JSON.stringify(easterEggIdentities.snapshot())) schedule();
    }

    function sendCompanyCandidates(force = false): void {
        if (!preferencesReady || !settings.enabled || !contextActive()) return;
        const detail = JSON.stringify(companyAvatars.identityCandidates());
        if (!force && detail === lastCompanyCandidates) return;
        lastCompanyCandidates = detail;
        window.dispatchEvent(new CustomEvent(COMPANY_AVATAR_CANDIDATES_EVENT, { detail }));
    }
    function sendEnabled(enabled = settings.enabled): void {
        if (!preferencesReady || !contextActive()) return;
        window.dispatchEvent(new CustomEvent('x-role:enabled', { detail: JSON.stringify({ enabled }) }));
        if (enabled) sendCompanyCandidates(true);
    }
    function persist(): void {
        if (!settings.consentGranted || !storage || lifecycle.disposed || !contextActive()) return;
        clearTimeout(writeTimer);
        writeTimer = setTimeout(() => {
            const generation = clearGeneration;
            // Read before writing so a tab's full snapshot does not replace a
            // newer profile observed in another tab while this write waited.
            if (!settings.consentGranted || !contextActive()) return;
            void context.runAsync(() => storage!.get(['xRoleCache', 'xRoleCompanyAvatars', 'xRoleEasterEggIdentity', 'xRoleCacheClearedAt'])).then(saved => {
                if (!settings.consentGranted || !saved || generation !== clearGeneration || lifecycle.disposed || !contextActive()) return;
                if (rememberClear(saved.xRoleCacheClearedAt)) { persist(); return; }
                mergeSaved(saved.xRoleCache); mergeSavedAvatars(saved.xRoleCompanyAvatars); mergeSavedIdentities(saved.xRoleEasterEggIdentity);
                const snapshot = cache.snapshot(), json = JSON.stringify(snapshot);
                const avatarSnapshot = companyAvatars.snapshot(), avatarJson = JSON.stringify(avatarSnapshot);
                const identitySnapshot = easterEggIdentities.snapshot(), identityJson = JSON.stringify(identitySnapshot);
                if (json === lastSaved && avatarJson === lastSavedAvatars && identityJson === lastSavedIdentities) return;
                lastSaved = json; lastSavedAvatars = avatarJson; lastSavedIdentities = identityJson;
                return context.runAsync(() => storage!.set({ xRoleCache: snapshot, xRoleCompanyAvatars: avatarSnapshot, xRoleEasterEggIdentity: identitySnapshot }));
            }).catch(() => { lastSaved = ''; lastSavedAvatars = ''; lastSavedIdentities = ''; });
        }, 350);
    }
    function schedule(): void {
        if (!loaded || lifecycle.disposed || scanTimer || !contextActive()) return;
        scanTimer = setTimeout(() => { scanTimer = undefined; scan(); }, 120);
    }
    function applyTheme(): void {
        // Like upstream, on-page UI follows X's own theme.
        let theme: 'light' | 'dark' = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
        for (const node of [document.body, document.documentElement]) {
            if (!node) continue;
            const color = getComputedStyle(node).backgroundColor;
            const channels = color.match(/[\d.]+/g)?.map(Number);
            if (!channels || channels.length < 3 || (channels.length >= 4 && channels[3] === 0)) continue;
            theme = (channels[0] * .299 + channels[1] * .587 + channels[2] * .114) > 150 ? 'light' : 'dark'; break;
        }
        document.documentElement.dataset.xRoleTheme = theme;
    }
    function removeBadges(): void {
        for (const { badge } of badges.values()) badge.remove();
        badges.clear(); details.hide();
    }
    function scan(): void {
        if (lifecycle.disposed || !document.body || !contextActive()) return;
        applyTheme();
        if (!settings.enabled) { removeBadges(); return; }
        const identities = collectIdentities();
        let changed = false;
        let bioCount = 0;
        for (const description of collectVisibleBios(document, identities)) {
            if (++bioCount > 500) break;
            const owner = visibleBioOwner(description, identities);
            if (!owner) continue;
            // Mention wrappers are DIVs on live X; innerText inserts artificial
            // line breaks between the current work function and its company.
            // Preserve authored breaks while reading only visible public text.
            const bio = visibleBioText(description);
            if (bio === undefined) continue;
            const key = `${owner.handle}\u0000${bio}`;
            if (descriptions.get(description) === key) continue;
            descriptions.set(description, key);
            try { cache.observe(owner.handle, bio); changed = true; } catch { /* Malformed/oversized visible data is ignored. */ }
        }
        if (changed) persist();
        const active = new Set<HTMLElement>();
        for (const identity of identities) {
            const egg = easterEggIdentities.get(identity.handle);
            const observation = egg?.observation ?? cache.get(identity.handle);
            if (!observation?.affiliations.some(affiliation => resolveCompany(affiliation))) continue;
            let record = badges.get(identity.element);
            if (record && record.badge.dataset.handle !== identity.handle) {
                record.badge.remove(); badges.delete(identity.element); record = undefined;
            }
            // Resolve the live sibling after removing a recycled account's badge;
            // otherwise ref can point at that now-detached old badge.
            const insertion = findInsertionPoint(identity);
            if (!insertion) continue;
            active.add(identity.element);
            if (!record) {
                // X-Posed treats every .x-info-badge as its own: its rescan and
                // filter paths remove/hide that class, even across extensions.
                const badge = document.createElement('span'); badge.className = 'x-role-badge';
                badge.dataset.xRoleVersion = APP_VERSION;
                record = { badge, fingerprint: '' }; badges.set(identity.element, record);
            }
            const selectedAvatars: Record<string, string> = {};
            for (const affiliation of observation.affiliations) {
                const company = resolveCompany(affiliation); if (!company) continue;
                const url = companyAvatars.forCompany(company); if (url) selectedAvatars[company.id] = url;
            }
            const fingerprint = `${observation.bioHash}:${observation.observedAt}:${JSON.stringify(settings)}:${JSON.stringify(selectedAvatars)}:${JSON.stringify(egg?.easterEgg)}`;
            if (record.fingerprint !== fingerprint) {
                updateBadge(record.badge, { observation, settings, companyAvatars: selectedAvatars, easterEgg: egg?.easterEgg }, context);
                if (!contextActive()) return;
                record.fingerprint = fingerprint;
            }
            if (!record.badge.isConnected || record.badge.parentElement !== insertion.target ||
                (insertion.ref !== record.badge && record.badge.nextSibling !== insertion.ref))
                insertion.target.insertBefore(record.badge, insertion.ref);
            details.attach(record.badge, { observation, settings, companyAvatars: selectedAvatars, presentation: ownerPresentation(identity), easterEgg: egg?.easterEgg });
        }
        for (const [element, record] of badges) if (!active.has(element) || !element.isConnected) { record.badge.remove(); badges.delete(element); }
        details.validate();
    }
    const profileListener = (event: Event): void => {
        if (!preferencesReady || !settings.enabled || !contextActive() || !(event instanceof CustomEvent)) return;
        const payload = decodeProfilePayload(event.detail);
        if (!payload) return;
        const { profiles, companies, identities } = payload;
        let accepted = false;
        const directlyClassified = new Set(profiles.filter(profile => profile.verifiedType).map(profile => profile.handle));
        for (const { handle, bio, verifiedType } of profiles) {
            try { cache.observe(handle, bio, undefined, verifiedType); accepted = true; } catch { /* Untrusted relay payload: ignore this profile. */ }
        }
        for (const company of companies) {
            if (companyAvatars.observe(company)) accepted = true;
            // Business/avatar metadata can arrive without a bio. A class from
            // the same packet's bio takes precedence if both lanes supply one.
            if (company.verifiedType && !directlyClassified.has(company.handle)) {
                const at = Date.now();
                if (cache.observeVerification(company.handle, company.verifiedType, at)) accepted = true;
                else if (startingClasses) {
                    startingClasses.delete(company.handle);
                    startingClasses.set(company.handle, { type: company.verifiedType, at });
                    if (startingClasses.size > MAX_CACHE_ENTRIES) startingClasses.delete(startingClasses.keys().next().value!);
                }
            }
        }
        if (companies.length) sendCompanyCandidates();
        for (const identity of identities) {
            if (easterEggIdentities.observe(identity)) accepted = true;
        }
        if (accepted) { persist(); schedule(); }
    };
    lifecycle.listen(window, 'x-role:profiles', profileListener);
    lifecycle.listen(window, 'x-role:ready', () => sendEnabled());
    lifecycle.listen(window, 'pagehide', () => sendEnabled(false));
    lifecycle.listen(window, 'pageshow', () => { sendEnabled(); schedule(); });
    lifecycle.listen(document, 'load', (event: Event) => {
        if (!settings.enabled) return;
        const image = event.target;
        if (!(image instanceof HTMLImageElement) || image.closest('.x-role-badge, .x-role-details')) return;
        const nativeId = image.closest('[data-testid^="UserAvatar-Container-"]')?.getAttribute('data-testid') || '';
        let path = image.closest('a[href]')?.getAttribute('href') || '';
        if (/^https?:/.test(path)) {
            try { const url = new URL(path); path = ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'].includes(url.hostname) ? url.pathname : ''; }
            catch { path = ''; }
        }
        if ((/^@[a-z0-9_]{1,15}$/i.test(image.alt) && image.closest('[data-post-avatar="true"], [role="link"][data-href], [data-anchor-to-hovered-child]')) || /^UserAvatar-Container-[a-z0-9_]{1,15}$/i.test(nativeId) || /^\/[a-z0-9_]{1,15}\/photo\/?$/i.test(path)) schedule();
    }, true);
    const preference = matchMedia('(prefers-color-scheme: light)');
    lifecycle.listen(preference, 'change', schedule);

    const storageListener = (changes: { [key: string]: chrome.storage.StorageChange }, area: string): void => {
        if (area !== 'local' || lifecycle.disposed || !contextActive()) return;
        if ('xRoleSettings' in changes) {
            settingsRevision++;
            settings = normalizeSettings(changes.xRoleSettings.newValue); sendEnabled();
            diagnostic(settings.enabled ? 'active' : 'paused');
            if (!settings.enabled) removeBadges();
            hydrateCache();
            schedule();
        }
        if (!settings.consentGranted) {
            // The clear timestamp is not profile data. Fence native reads even
            // while a previously consented tab is still loading its settings.
            if ('xRoleCacheClearedAt' in changes) rememberClear(changes.xRoleCacheClearedAt.newValue);
            return;
        }
        let reconcile = false;
        if ('xRoleCacheClearedAt' in changes) {
            reconcile = true;
            rememberClear(changes.xRoleCacheClearedAt.newValue);
            lastSaved = JSON.stringify(changes.xRoleCache?.newValue ?? []) || '';
            lastSavedAvatars = JSON.stringify(changes.xRoleCompanyAvatars?.newValue ?? []) || '';
            lastSavedIdentities = JSON.stringify(changes.xRoleEasterEggIdentity?.newValue ?? []) || '';
        } else if ('xRoleCache' in changes) {
            const incoming = changes.xRoleCache.newValue;
            if (JSON.stringify(incoming) !== lastSaved) {
                reconcile = true;
                if (!Array.isArray(incoming)) {
                    clearGeneration++; cache.clear(); removeBadges();
                } else mergeSaved(incoming);
                lastSaved = JSON.stringify(incoming) || '';
                // A normal snapshot can have an empty lane, especially on first
                // write. Only an explicit clear marker fences all earlier work.
                schedule();
            }
        }
        if (!('xRoleCacheClearedAt' in changes) && 'xRoleCompanyAvatars' in changes) {
            const incoming = changes.xRoleCompanyAvatars.newValue, json = JSON.stringify(incoming) || '';
            if (json !== lastSavedAvatars) {
                reconcile = true;
                if (!Array.isArray(incoming)) { clearGeneration++; companyAvatars.clear(); sendCompanyCandidates(); }
                else mergeSavedAvatars(incoming);
                lastSavedAvatars = json;
                schedule();
            }
        }
        if (!('xRoleCacheClearedAt' in changes) && 'xRoleEasterEggIdentity' in changes) {
            const incoming = changes.xRoleEasterEggIdentity.newValue, json = JSON.stringify(incoming) || '';
            if (json !== lastSavedIdentities) {
                reconcile = true;
                if (!Array.isArray(incoming)) { clearGeneration++; easterEggIdentities.clear(); }
                else mergeSavedIdentities(incoming);
                lastSavedIdentities = json;
                schedule();
            }
        }
        // All three caches share one debounced write. Reconcile only after the
        // entire storage event: another tab's avatar or identity update must not
        // cancel biographies still waiting to be written (or vice versa).
        if (reconcile && (
            JSON.stringify(cache.snapshot()) !== (lastSaved || '[]') ||
            JSON.stringify(companyAvatars.snapshot()) !== (lastSavedAvatars || '[]') ||
            JSON.stringify(easterEggIdentities.snapshot()) !== (lastSavedIdentities || '[]')
        )) persist();
    };
    const storageEvents = context.run(() => typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined);
    if (storageEvents) {
        context.run(() => storageEvents.addListener(storageListener));
        lifecycle.add(() => context.cleanup(() => storageEvents.removeListener(storageListener)));
    }
    // Cached bios are optional. Their storage failure must not discard a saved
    // pause preference, and unknown settings must never enable collection.
    // X starts timeline requests before DOMContentLoaded. As soon as preferences
    // are known, enable the MAIN tap and accept projected bios; optional cache
    // I/O and DOM readiness must not lose an otherwise observable first page.
    const startingSettingsRevision = settingsRevision;
    const settingsTask = context.runAsync(() => readSettings(context)).then(value => {
        if (value && settingsRevision === startingSettingsRevision) settings = value;
    }, () => {
        if (settingsRevision === startingSettingsRevision) settings = { ...DEFAULT_SETTINGS, enabled: false };
    }).then(() => {
        if (lifecycle.disposed || !contextActive()) return;
        preferencesReady = true; diagnostic(settings.enabled ? 'active' : 'paused'); sendEnabled(); hydrateCache();
    });
    function hydrateCache(): void {
        if (!preferencesReady || !settings.consentGranted || hydrationStarted) return;
        hydrationStarted = true;
        const hydrationGeneration = clearGeneration;
        void context.runAsync(() => storage?.get(['xRoleCache', 'xRoleCompanyAvatars', 'xRoleEasterEggIdentity', 'xRoleCacheClearedAt'])).then(savedCache => {
            if (!settings.consentGranted || !savedCache || lifecycle.disposed || hydrationGeneration !== clearGeneration || !contextActive()) return;
            rememberClear(savedCache.xRoleCacheClearedAt);
            // mergeSaved preserves newer in-session observations, including bios
            // read from visible DOM while optional storage hydration was pending.
            mergeSaved(savedCache.xRoleCache); mergeSavedAvatars(savedCache.xRoleCompanyAvatars); mergeSavedIdentities(savedCache.xRoleEasterEggIdentity);
            lastSaved = JSON.stringify(savedCache.xRoleCache) || ''; lastSavedAvatars = JSON.stringify(savedCache.xRoleCompanyAvatars) || ''; lastSavedIdentities = JSON.stringify(savedCache.xRoleEasterEggIdentity) || '';
            if ((Array.isArray(savedCache.xRoleCache) && JSON.stringify(cache.snapshot()) !== lastSaved) ||
                (Array.isArray(savedCache.xRoleCompanyAvatars) && JSON.stringify(companyAvatars.snapshot()) !== lastSavedAvatars) ||
                (Array.isArray(savedCache.xRoleEasterEggIdentity) && JSON.stringify(easterEggIdentities.snapshot()) !== lastSavedIdentities)) persist();
            schedule();
        }).catch(() => { /* Optional cache failure cannot block or alter preferences. */ }).finally(() => { startingClasses = undefined; });
    }
    // Validated preferences remain mandatory; cached bios never gate rendering.
    await settingsTask;
    if (lifecycle.disposed) return shutdown;
    loaded = true;
    if (!document.body) await new Promise<void>(resolve => {
        lifecycle.listen(document, 'DOMContentLoaded', () => resolve(), { once: true });
        lifecycle.add(resolve); // Shutdown must also release startup's DOM wait.
    });
    if (lifecycle.disposed) return shutdown;
    diagnostic(settings.enabled ? 'active' : 'paused');
    const observer = new MutationObserver(records => {
        if (!settings.enabled) return;
        // Coalesce native updates. Ignore our own card and badge subtrees to avoid
        // feedback loops, and bound record inspection during large timeline swaps.
        for (const mutation of records.slice(0, 100)) {
            const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
            if (target?.closest('.x-role-badge, .x-role-details')) continue;
            if (mutation.type === 'childList' && [...mutation.addedNodes, ...mutation.removedNodes].length &&
                [...mutation.addedNodes, ...mutation.removedNodes].every(node => node instanceof Element && node.matches('.x-role-badge, .x-role-details'))) {
                const removedActiveBadge = [...mutation.removedNodes].some(node => !node.isConnected &&
                    [...badges.values()].some(record => record.badge === node));
                // Native reconciliation may delete only our inserted child. Our
                // own removals have already cleared tracking; moves stay connected.
                if (!removedActiveBadge) continue;
            }
            schedule(); break;
        }
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href','class','style','hidden','aria-hidden','data-testid','data-app-version','data-href','data-post-avatar','data-anchor-to-hovered-child','data-slot','alt','dir','role','id'] });
    lifecycle.add(() => observer.disconnect());
    const expiryTimer = setInterval(schedule, 60_000);
    lifecycle.add(() => clearInterval(expiryTimer));
    lifecycle.listen(window, 'popstate', schedule);
    scan();
    return shutdown;
}

if (typeof document !== 'undefined') void startContent();
