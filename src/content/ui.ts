/** Compact badge and details behavior adapted from X-Posed (MIT; see THIRD-PARTY-NOTICES.txt).
 * Only local observations and selected public company avatars are rendered.
 */
import { COMPANIES, resolveCompany, type BioObservation, type Company } from '../core/index';
import type { Settings } from '../shared/settings';
import { applyBadgeAppearance } from '../shared/badge-appearance.js';
import { createLifecycle } from '../shared/lifecycle.js';
import type { OwnerPresentation } from './dom';
import { ExtensionContext } from '../shared/context';
import { formatRoleLabel } from '../shared/role-label';
import { isCompanyAvatarUrl } from '../shared/company-avatar';
import type { EasterEggPresentation } from '../shared/easter-egg';

const companies = new Map(COMPANIES.map(company => [company.id, company]));
export type BadgeData = { observation: BioObservation; settings: Settings; presentation?: OwnerPresentation; companyAvatars?: Readonly<Record<string, string>>; easterEgg?: EasterEggPresentation };
const HOVER_INTENT_MS = 300;
const LEAVE_GRACE_MS = 120;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag); node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}
function closeIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.7');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', 'M6 6l12 12M6 18L18 6');
    svg.append(path); return svg;
}
function companyLabel(company: Company): string {
    const handle = company.handles[0];
    return handle && company.name.toLowerCase() !== `@${handle.toLowerCase()}` ? `${company.name} (@${handle})` : company.name;
}
type RoleGroup = { role: string; companies: Company[] };
function roleGroups(observation: BioObservation): RoleGroup[] {
    const groups: RoleGroup[] = [];
    for (const affiliation of observation.affiliations) {
        const company = resolveCompany(affiliation); if (!company) continue;
        const role = affiliation.role ? formatRoleLabel(affiliation.role) : '';
        const previous = groups.at(-1);
        if (previous && previous.role === role) previous.companies.push(company);
        else groups.push({ role, companies: [company] });
    }
    return groups;
}
function companyMark(company: Company, avatars: BadgeData['companyAvatars'], context: ExtensionContext, compact = true): HTMLElement {
    // Only a selected, already-observed exact-company avatar may become an image.
    // Registry logos are deliberately ignored, including for well-known companies.
    const src = avatars && Object.hasOwn(avatars, company.id) ? avatars[company.id] : undefined;
    const valid = isCompanyAvatarUrl(src);
    const fallbackClass = compact ? 'x-role-company-text' : 'x-role-company-mark';
    const fallback = compact ? company.name : company.initials;
    const mark = el('span', valid ? 'x-role-company-mark' : fallbackClass, valid ? undefined : fallback);
    mark.setAttribute('aria-hidden', 'true');
    if (valid) {
        const img = el('img', 'x-role-company-avatar'); img.alt = '';
        img.decoding = 'async'; img.draggable = false;
        img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => {
            if (!context.active || !mark.isConnected || img.parentElement !== mark) return;
            mark.className = fallbackClass; mark.replaceChildren(); mark.textContent = fallback;
        }, { once: true });
        img.src = src;
        mark.replaceChildren(img);
    }
    return mark;
}

export function updateBadge(badge: HTMLElement, data: BadgeData, context = new ExtensionContext(() => {})): void {
    if (!context.active) return;
    const { observation, settings } = data;
    applyBadgeAppearance(badge);
    badge.dataset.handle = observation.handle;
    let button = badge.querySelector<HTMLButtonElement>('.x-badge-details');
    if (!button) {
        button = el('button', 'x-badge-details'); button.type = 'button';
        button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-controls', 'x-role-details');
        button.setAttribute('aria-expanded', 'false'); badge.append(button);
    }
    const labels: string[] = [];
    const pieces: Node[] = [];
    for (const affiliation of roleGroups(observation)) {
        const group = el('span', 'x-role-affiliation');
        for (const company of affiliation.companies) {
            group.append(companyMark(company, data.companyAvatars, context));
            if (!context.active) return;
        }
        if (settings.showRole && affiliation.role) group.append(el('span', 'x-role-role', affiliation.role));
        const names = affiliation.companies.map(companyLabel).join(' and ');
        labels.push(data.easterEgg ? `${affiliation.role}; Companies: ${names}` : `${affiliation.role ? `${affiliation.role} at ` : ''}${names}`);
        if (pieces.length) pieces.push(el('span', 'x-sep'));
        pieces.push(group);
    }
    button.setAttribute('aria-label', `Affiliation details for @${observation.handle}: ${labels.join('; ')}. ${data.easterEgg ? 'Unverified' : 'Self-described, unverified'}.`);
    button.replaceChildren(...pieces);
}

export class RoleDetails {
    private context: ExtensionContext;
    private readonly lifecycle = createLifecycle();
    private readonly data = new WeakMap<HTMLElement, BadgeData>();
    private readonly attached = new WeakSet<HTMLElement>();
    private readonly badgeEvents = new AbortController();
    private readonly card = el('section', 'x-role-details');
    private readonly header = el('div', 'x-posed-card-header');
    private readonly title = el('h2', 'x-posed-name x-role-details-title');
    private readonly body = el('div', 'x-posed-card-body');
    private readonly close = el('button', 'x-posed-card-close');
    private anchor: HTMLElement | null = null;
    private pinned = false;
    private intent: { badge: HTMLElement; timer: ReturnType<typeof setTimeout>; bounds: DOMRect } | undefined;
    private hideTimer: ReturnType<typeof setTimeout> | undefined;
    private positionFrame = 0;
    private rendered = '';
    constructor(context?: ExtensionContext) {
        this.context = context || new ExtensionContext(() => this.destroy());
        this.card.id = 'x-role-details'; this.card.hidden = true;
        this.card.setAttribute('role', 'dialog'); this.card.setAttribute('aria-modal', 'false');
        this.card.setAttribute('aria-labelledby', 'x-role-details-title');
        this.title.id = 'x-role-details-title';
        this.close.type = 'button'; this.close.setAttribute('aria-label', 'Close affiliation details'); this.close.append(closeIcon());
        this.body.tabIndex = 0; this.body.setAttribute('role', 'region'); this.body.setAttribute('aria-label', 'Affiliation information');
        this.card.append(this.header, this.body);
        this.lifecycle.listen(this.close, 'click', () => this.hide(true));
        this.lifecycle.listen(this.card, 'mouseenter', () => { this.cancelIntent(); this.cancelHide(); });
        this.lifecycle.listen(this.card, 'mouseleave', () => this.hideSoon());
        this.lifecycle.listen(this.card, 'focusin', () => { this.cancelIntent(); this.cancelHide(); });
        this.lifecycle.listen(this.card, 'focusout', () => this.focusOut());
        this.lifecycle.listen(document, 'pointerdown', (event: PointerEvent) => {
            this.cancelIntent();
            if (this.anchor && !this.card.contains(event.target as Node) && !this.anchor.contains(event.target as Node)) this.hide();
        }, true);
        this.lifecycle.listen(document, 'keydown', (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                this.cancelIntent();
                if (this.anchor) {
                    const ownedFocus = this.card.contains(document.activeElement) || this.anchor.contains(document.activeElement);
                    if (ownedFocus) { event.preventDefault(); event.stopPropagation(); }
                    this.hide(this.card.contains(document.activeElement));
                }
            }
        }, true);
        this.lifecycle.listen(document, 'visibilitychange', () => { if (document.hidden) this.hide(); });
        const reposition = () => {
            this.cancelIntent();
            if (this.anchor && !this.positionFrame) this.positionFrame = requestAnimationFrame(() => { this.positionFrame = 0; this.position(); });
        };
        this.lifecycle.listen(window, 'scroll', reposition, true);
        this.lifecycle.listen(window, 'resize', reposition);
        this.lifecycle.listen(window, 'blur', () => { this.cancelIntent(); this.hideSoon(); });
    }
    attach(badge: HTMLElement, data: BadgeData): void {
        if (!this.context.active) return;
        this.data.set(badge, data);
        if (this.attached.has(badge)) { if (this.anchor === badge) { this.render(); this.position(); } return; }
        this.attached.add(badge);
        badge.dataset.xRoleAttached = 'true';
        // A badge can live inside an accessible native row. Keep activation
        // keys from reaching that row without cancelling the button's native
        // Enter/Space click behavior. Tab and other navigation keys still bubble.
        for (const type of ['keydown', 'keyup'] as const) badge.addEventListener(type, event => {
            if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
        }, { signal: this.badgeEvents.signal });
        badge.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation(); this.cancelIntent();
            if (this.anchor === badge && this.pinned) this.hide();
            else { this.show(badge, true); if (event.detail === 0) this.close.focus({ preventScroll: true }); }
        }, { signal: this.badgeEvents.signal });
        badge.addEventListener('mouseenter', () => {
            this.cancelIntent();
            if (matchMedia('(hover: none)').matches) return;
            if (this.anchor === badge) { this.cancelHide(); return; }
            if (this.pinned || this.card.contains(document.activeElement) || this.anchor?.contains(document.activeElement) || !this.visible(badge)) return;
            this.cancelHide();
            const intent = { badge, bounds: badge.getBoundingClientRect(), timer: setTimeout(() => {
                if (this.intent !== intent) return;
                this.intent = undefined;
                const rect = badge.getBoundingClientRect();
                if (matchMedia('(hover: none)').matches ||
                    !this.visible(badge) || !badge.matches(':hover') || this.pinned || this.card.contains(document.activeElement) ||
                    this.anchor?.contains(document.activeElement) || (['left', 'top', 'width', 'height'] as const).some(key =>
                        Math.abs(rect[key] - intent.bounds[key]) > 1)) { this.hideSoon(); return; }
                this.show(badge, false);
            }, HOVER_INTENT_MS) };
            this.intent = intent;
        }, { signal: this.badgeEvents.signal });
        badge.addEventListener('mouseleave', () => { if (this.intent?.badge === badge) this.cancelIntent(); this.hideSoon(); }, { signal: this.badgeEvents.signal });
        badge.addEventListener('focusin', () => { this.cancelIntent(); this.cancelHide(); }, { signal: this.badgeEvents.signal });
        badge.addEventListener('focusout', () => this.focusOut(), { signal: this.badgeEvents.signal });
    }
    private cancelIntent(): void { if (this.intent) clearTimeout(this.intent.timer); this.intent = undefined; }
    private visible(badge: HTMLElement): boolean {
        if (!badge.isConnected || document.hidden || !badge.getClientRects().length || badge.closest('[hidden], [aria-hidden="true"]')) return false;
        const style = getComputedStyle(badge), rect = badge.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0 &&
            rect.bottom > 0 && rect.right > 0 && rect.left < innerWidth && rect.top < innerHeight;
    }
    private focusOut(): void {
        const anchor = this.anchor;
        queueMicrotask(() => { if (anchor && this.anchor === anchor && !anchor.contains(document.activeElement) && !this.card.contains(document.activeElement)) this.hide(); });
    }
    private cancelHide(): void { clearTimeout(this.hideTimer); }
    private hideSoon(): void {
        this.cancelHide();
        if (!this.pinned && !this.intent) this.hideTimer = setTimeout(() => { if (!this.card.contains(document.activeElement) && !this.anchor?.contains(document.activeElement)) this.hide(); }, LEAVE_GRACE_MS);
    }
    private show(badge: HTMLElement, pinned: boolean): void {
        if (!this.context.active) return;
        this.cancelHide();
        if (this.anchor !== badge) this.anchor?.querySelector('button')?.setAttribute('aria-expanded', 'false');
        this.anchor = badge; this.pinned = pinned;
        if (!this.card.isConnected) document.body.append(this.card);
        this.card.hidden = false; this.card.classList.add('x-role-details-visible');
        badge.querySelector('button')?.setAttribute('aria-expanded', 'true');
        this.render(); if (this.context.active) this.position();
    }
    private render(): void {
        if (!this.context.active || !this.anchor) return;
        const data = this.data.get(this.anchor); if (!data) return;
        const fingerprint = JSON.stringify([data.observation, data.presentation, data.companyAvatars, data.easterEgg]);
        if (fingerprint === this.rendered) return;
        // Moving the persistent close control into the rebuilt header causes a
        // native focusout. Restore only its existing focus before that queued
        // dismissal checks whether the reader has left the card.
        const restoreCloseFocus = document.activeElement === this.close;
        this.rendered = fingerprint;
        const observation = data.observation;
        this.title.textContent = data.presentation?.displayName || `@${observation.handle}`;
        const nameLine = el('div', 'x-posed-name-line'); nameLine.append(this.title);
        const handleLine = el('div', 'x-posed-handle-line'); handleLine.append(el('span', 'x-posed-handle', `@${observation.handle}`));
        const titleWrap = el('div', 'x-posed-title'); titleWrap.append(nameLine, handleLine);
        const actions = el('div', 'x-posed-header-actions'); actions.append(this.close);
        this.header.removeAttribute('data-has-avatar');
        const headerNodes: Node[] = [];
        if (data.presentation?.avatarUrl) {
            const avatar = el('img', 'x-posed-card-avatar'); avatar.alt = ''; avatar.width = 48; avatar.height = 48;
            avatar.decoding = 'async'; avatar.draggable = false;
            if (data.presentation.avatarCrossOrigin !== undefined && data.presentation.avatarCrossOrigin !== null)
                avatar.crossOrigin = data.presentation.avatarCrossOrigin;
            avatar.referrerPolicy = data.presentation.avatarReferrerPolicy || '';
            avatar.addEventListener('error', () => {
                if (!this.context.active || avatar.parentElement !== this.header || !this.card.isConnected) return;
                avatar.remove(); this.header.removeAttribute('data-has-avatar');
            }, { once: true });
            avatar.src = data.presentation.avatarUrl; this.header.dataset.hasAvatar = 'true'; headerNodes.push(avatar);
        }
        this.header.replaceChildren(...headerNodes, titleWrap, actions);
        const list = el('div', 'x-posed-card-signals');
        const signal = (label: string, value: Node | string) => {
            const row = el('div', 'x-posed-row x-posed-row--primary');
            const left = el('div', 'x-posed-row-left'); left.append(el('span', 'x-posed-row-label', label));
            const right = el('div', 'x-posed-row-right'); right.append(value); row.append(left, right); return row;
        };
        for (const affiliation of roleGroups(observation)) {
            const values = el('span', 'x-role-company-list');
            for (const company of affiliation.companies) {
                const copy = el('span', 'x-role-company-copy'); copy.append(el('span', 'x-role-company-name', company.name));
                if (!companies.has(company.id) && company.handles[0] && company.name.toLowerCase() !== `@${company.handles[0].toLowerCase()}`)
                    copy.append(el('span', 'x-role-company-handle', `@${company.handles[0]}`));
                const value = el('span', 'x-role-signal-value'); value.append(companyMark(company, data.companyAvatars, this.context, false), copy);
                if (!this.context.active) return;
                values.append(value);
            }
            list.append(signal(affiliation.companies.length > 1 ? 'Companies' : 'Company', values));
            if (affiliation.role) list.append(signal('Role', el('span', 'x-role-company-role', affiliation.role)));
        }
        const observed = el('p', 'x-role-observed');
        const time = el('time', '', new Date(observation.observedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
        time.dateTime = new Date(observation.observedAt).toISOString();
        observed.append('Observed ', time);
        const observationMeta = el('div', 'x-role-observation-meta');
        observationMeta.append(observed, el('span', 'x-role-status', data.easterEgg ? 'Unverified' : 'Self-described · Unverified'));
        this.body.replaceChildren(list, observationMeta);
        if (restoreCloseFocus) this.close.focus({ preventScroll: true });
    }
    private position(): void {
        if (!this.context.active) return;
        if (!this.anchor || !this.visible(this.anchor)) { this.hide(); return; }
        if (matchMedia('(hover: none)').matches) { this.card.style.removeProperty('left'); this.card.style.removeProperty('top'); return; }
        const rect = this.anchor.getBoundingClientRect();
        const cardRect = this.card.getBoundingClientRect(); const margin = 10;
        let left = rect.right + margin, top = rect.top - 6;
        if (left + cardRect.width > innerWidth - margin) left = rect.left - cardRect.width - margin;
        if (left < margin) top = rect.bottom + margin;
        left = Math.max(margin, Math.min(left, innerWidth - cardRect.width - margin));
        if (top + cardRect.height > innerHeight - margin) top = rect.top - cardRect.height - margin;
        top = Math.max(margin, Math.min(top, innerHeight - cardRect.height - margin));
        this.card.style.left = `${Math.round(left)}px`; this.card.style.top = `${Math.round(top)}px`;
    }
    validate(): void { if (this.anchor && !this.visible(this.anchor)) this.hide(); if (this.intent && !this.visible(this.intent.badge)) this.cancelIntent(); }
    hide(restoreFocus = false): void {
        this.cancelIntent(); this.cancelHide();
        const button = this.anchor?.querySelector<HTMLButtonElement>('button');
        button?.setAttribute('aria-expanded', 'false');
        this.card.hidden = true; this.card.classList.remove('x-role-details-visible'); this.anchor = null; this.pinned = false;
        if (restoreFocus && button?.isConnected) button.focus({ preventScroll: true });
    }
    destroy(): void { this.hide(); this.badgeEvents.abort(); this.lifecycle.dispose(); cancelAnimationFrame(this.positionFrame); this.card.remove(); }
}
