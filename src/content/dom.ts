/** Placement adapted from X-Posed's ui.js / shared/utils.js (MIT; see THIRD-PARTY-NOTICES.txt). */
export const NAME_SELECTOR = '[data-testid="User-Name"], [data-testid="UserName"]';
const HOVER_SELECTOR = '[data-testid="HoverCard"], [data-testid="hoverCard"]';
const CARD_SELECTOR = `[data-testid="UserCell"], ${HOVER_SELECTOR}`;
const RESERVED = new Set(['home','explore','notifications','messages','search','settings','i','compose','intent','tos','privacy']);
export type Identity = { element: HTMLElement; handle: string; userCell: boolean };
export type Insertion = { target: HTMLElement; ref: ChildNode | null };
export type OwnerPresentation = {
    displayName?: string;
    avatarUrl?: string;
    avatarCrossOrigin?: HTMLImageElement['crossOrigin'];
    avatarReferrerPolicy?: HTMLImageElement['referrerPolicy'];
};

/** Read only the public bio's visible text, without inventing clause boundaries.
 * X renders inline @mentions inside DIV wrappers. innerText inserts newlines for
 * those wrappers, which can detach an employer from the preceding role phrase.
 */
export function visibleBioText(description: HTMLElement): string | undefined {
    const maximumLength = 4096;
    const ignored = 'script, style, noscript, template, .x-role-badge, .x-info-badge, .x-role-details, .x-posed-hovercard';
    const hidden = (element: Element): boolean => {
        if (element.hasAttribute('hidden') || element.getAttribute('aria-hidden')?.toLowerCase() === 'true' || element.matches(ignored)) return true;
        const style = element.ownerDocument.defaultView?.getComputedStyle(element);
        return style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse' || style?.contentVisibility === 'hidden' || style?.opacity === '0';
    };
    // display:none on an ancestor is not reflected by the child's computed
    // display value. Do not harvest a bio from a hidden native container.
    for (let parent: Element | null = description; parent; parent = parent.parentElement) if (hidden(parent)) return undefined;
    const chunks: string[] = [];
    let length = 0;
    let visited = 0;
    const pending: Node[] = [description];
    while (pending.length) {
        // Bound work independently of text size for malformed deeply nested DOM.
        if (++visited > 20_000) return undefined;
        const node = pending.pop()!;
        let text = '';
        if (node.nodeType === 3) text = node.textContent || '';
        else if (node.nodeType === 1) {
            const element = node as Element;
            if (hidden(element)) continue;
            if (element.tagName === 'BR') text = '\n';
            else if (element.tagName === 'IMG') {
                const alt = element.getAttribute('alt') || '';
                // X's emoji images contribute their public emoji, while an
                // arbitrary decorative image's prose alt is not bio evidence.
                if (/^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\u200d\uFE0F\u20E3\d#*])+$/u.test(alt)) text = alt;
            } else {
                for (let index = node.childNodes.length - 1; index >= 0; index--) pending.push(node.childNodes[index]);
            }
        }
        length += text.length;
        if (length > maximumLength) return undefined;
        if (text) chunks.push(text);
    }
    return chunks.join('');
}

function pathHandle(link: Element): string | null {
    const href = link.getAttribute('href') || '';
    // Absolute URLs are accepted only for the actual X hosts.
    let path = href;
    if (/^https?:/.test(href)) {
        try { const url = new URL(href); if (!['x.com','www.x.com','twitter.com','www.twitter.com'].includes(url.hostname)) return null; path = url.pathname; } catch { return null; }
    }
    return profilePathHandle(path);
}

function profilePathHandle(path: string): string | null {
    const match = path.match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
    return match && !RESERVED.has(match[1].toLowerCase()) ? match[1].toLowerCase() : null;
}

function visiblyRendered(element: HTMLElement): boolean {
    if (!element.getClientRects().length) return false;
    for (let parent: Element | null = element; parent; parent = parent.parentElement) {
        if (parent.hasAttribute('hidden') || parent.getAttribute('aria-hidden')?.toLowerCase() === 'true') return false;
        const style = parent.ownerDocument.defaultView?.getComputedStyle(parent);
        if (style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse' || style?.contentVisibility === 'hidden' || style?.opacity === '0') return false;
    }
    return true;
}

function visibleIdentityField(node: HTMLElement, root: HTMLElement): boolean {
    if (!visiblyRendered(node) || node.closest('[data-testid="UserDescription"], [data-testid="tweetText"], .x-role-badge, .x-info-badge, .x-role-details')) return false;
    // Whole native UserCells may be buttons. Nested Follow/help controls are
    // separate from their identity, even when their text looks like a handle.
    for (let parent: HTMLElement | null = node; parent && parent !== root; parent = parent.parentElement)
        if (parent.matches('button, [role="button"], [role="menuitem"], [role="tooltip"], [data-testid="userFollowIndicator"]')) return false;
    return true;
}

function exactOwnerLink(card: HTMLElement, handle: string): HTMLAnchorElement | undefined {
    return [...card.querySelectorAll<HTMLAnchorElement>('a[href]')].find(link =>
        pathHandle(link) === handle && visibleIdentityField(link, card) && visibleBioText(link)?.trim().toLowerCase() === `@${handle}`);
}

/** Native avatar IDs corroborate a visible linked handle, never identify alone. */
function nativeCardOwner(card: HTMLElement): string | null {
    const avatars = [...card.querySelectorAll<HTMLElement>('[data-testid^="UserAvatar-Container-"]')];
    if (!avatars.length || avatars.length > 10) return null;
    const handles = new Set<string>();
    for (const avatar of avatars) {
        if (avatar.closest('.x-role-badge, .x-role-details') || !visiblyRendered(avatar)) continue;
        const handle = avatar.getAttribute('data-testid')?.match(/^UserAvatar-Container-([A-Za-z0-9_]{1,15})$/)?.[1].toLowerCase();
        if (!handle || RESERVED.has(handle)) return null;
        handles.add(handle);
    }
    if (handles.size !== 1) return null;
    const handle = [...handles][0];
    return exactOwnerLink(card, handle) ? handle : null;
}

/** Recognize the native card's single bio field, not arbitrary card prose. */
function nativeCardBio(card: HTMLElement): HTMLElement | null {
    if (card.querySelector('[data-testid="UserDescription"]')) return null;
    const handle = nativeCardOwner(card);
    if (!handle) return null;
    const ownerLink = exactOwnerLink(card, handle)!;
    const nodes = [...card.querySelectorAll<HTMLElement>('[dir="auto"]')];
    if (nodes.length > 100) return null;
    const helpIds = new Set<string>();
    for (const control of [card, ...card.querySelectorAll<HTMLElement>('[aria-describedby], [aria-labelledby]')]) {
        for (const attribute of ['aria-describedby', 'aria-labelledby'])
            for (const id of (control.getAttribute(attribute) || '').split(/\s+/)) if (id) helpIds.add(id);
    }
    const candidates = nodes.filter(node => {
        if (!visiblyRendered(node) || node.closest('.x-role-badge, .x-role-details') || helpIds.has(node.id)) return false;
        // UserCell itself may be a native BUTTON; only nested controls are
        // excluded. Bio links inside this field are expected and preserved.
        for (let parent: HTMLElement | null = node; parent && parent !== card; parent = parent.parentElement)
            if (parent.matches('a, button, [role="button"], [role="menuitem"], [role="tooltip"]')) return false;
        if (node.contains(ownerLink) || node.querySelector('button, [role="button"], [data-testid^="UserAvatar-Container-"]')) return false;
        if ([...node.querySelectorAll<HTMLElement>('[dir="auto"]')].some(visiblyRendered)) return false;
        if ([...node.querySelectorAll('a[href]')].some(link => pathHandle(link) === handle)) return false;
        const column = node.parentElement;
        if (!column || column === card) return false;
        // The bio must be a sibling after the header which owns the visible
        // handle. A name, help tooltip, or unrelated prose region cannot qualify.
        const siblings = [...column.children];
        const header = siblings.find(child => child !== node && child.contains(ownerLink));
        if (!header || siblings.indexOf(header) >= siblings.indexOf(node)) return false;
        const ownerLinks = [...header.querySelectorAll('a[href]')].filter(link => pathHandle(link) === handle);
        if (!header.querySelector('button, [role="button"]') && ownerLinks.length < 2) return false;
        const text = visibleBioText(node);
        return text !== undefined && !!text.trim();
    });
    return candidates.length === 1 ? candidates[0] : null;
}

/** X's rebuilt web app has no legacy test IDs on profile or post headers.
 * See X-Posed issue #85 and its signed-in x-layout fixtures (MIT, adf7b13).
 * Adapt its published structural observations without relying on X-Posed's
 * generated markers, altering native nodes, or falling back to nearby prose.
 */
const MODERN_ROW = '[role="link"][data-href]';
const MODERN_AUTHOR = '.x-middot-group';
const MODERN_TRIGGER = '[data-anchor-to-hovered-child]';
const MODERN_BIO = 'div[dir="auto"].whitespace-pre-wrap';
type ModernOwner = {
    identity: Identity;
    slot: () => Insertion | null;
    name: HTMLElement;
    avatar?: HTMLImageElement;
    bio?: HTMLElement;
};
const modernOwners = new WeakMap<Identity, ModernOwner>();

function statusHandle(value: string | null): string | null {
    const match = value?.match(/^\/([A-Za-z0-9_]{1,15})\/status\/[1-9][0-9]{0,19}\/?$/);
    return match && !RESERVED.has(match[1].toLowerCase()) ? match[1].toLowerCase() : null;
}

function modernHandleNode(scope: HTMLElement, handle: string, linked: boolean): HTMLElement | null {
    const nodes = [...scope.querySelectorAll<HTMLElement>('span[dir="ltr"]')].filter(node =>
        /^@[A-Za-z0-9_]{1,15}$/.test(visibleBioText(node)?.trim() || '') && visibleIdentityField(node, scope) &&
        (linked || !node.closest('a[href], [role="link"], [role="dialog"]')) && !node.closest(MODERN_BIO));
    if (nodes.length !== 1) return null;
    const node = nodes[0], link = node.closest('a[href]');
    return visibleBioText(node)?.trim().toLowerCase() === `@${handle}` &&
        (!link || (scope.contains(link) && pathHandle(link) === handle)) ? node : null;
}

function modernName(scope: HTMLElement, handle: string): HTMLElement | null {
    const nodes = [...scope.querySelectorAll<HTMLElement>('a[href] div[dir="auto"]')].filter(node => {
        const anchor = node.closest('a[href]');
        const text = visibleBioText(node)?.trim();
        return anchor && scope.contains(anchor) && pathHandle(anchor) === handle &&
            visibleIdentityField(node, scope) && !node.closest(MODERN_BIO) && text && text.length <= 100;
    });
    return nodes.length === 1 ? nodes[0] : null;
}

function modernSlotAfter(node: HTMLElement, boundary: HTMLElement): Insertion | null {
    const anchor = node.closest<HTMLElement>(`a[href], ${MODERN_TRIGGER}`);
    const leaf = anchor && boundary.contains(anchor) ? anchor : node;
    const target = leaf.parentElement;
    if (!target || !boundary.contains(target) || target.closest(`a[href], ${MODERN_TRIGGER}`)) return null;
    return { target, ref: leaf.nextSibling };
}

function modernPostOwner(group: HTMLElement, standaloneTrigger?: HTMLElement): ModernOwner | null {
    const post = group.closest<HTMLElement>('article');
    if (!post || post.hasAttribute('data-testid') || !visibleIdentityField(group, post)) return null;
    const authorGroups = [...post.querySelectorAll(MODERN_AUTHOR)].filter(node => node.closest('article') === post);
    if (authorGroups.length !== (standaloneTrigger ? 0 : 1)) return null;
    const row = post.closest(MODERN_ROW);
    const outerPost = post.parentElement?.closest('article');
    if (standaloneTrigger && (row || outerPost)) return null;
    const ownRow = row && row.closest('article') === outerPost &&
        (!outerPost || row.matches('[data-slot="embedded-tweet-frame"]')) ? row : null;
    const focalLinks = !ownRow && !outerPost ?
        [...post.querySelectorAll('a[aria-hidden="true"][href*="/status/"]')]
            .filter(link => link.closest('article') === post && !link.closest('[data-slot="embedded-tweet-frame"]')) : [];
    // Logged-out focal pages expose a hidden native permalink; signed-in
    // focal pages can instead expose the timestamp after the top-level text.
    // Neither may match a link in post text or a quoted post.
    let href = ownRow?.getAttribute('data-href') || null;
    if (!href && !outerPost) {
        if (focalLinks.length === 1) href = focalLinks[0].getAttribute('href');
        else if (standaloneTrigger && !row && !focalLinks.length &&
            post.parentElement?.matches('[data-navigation-stop][tabindex="-1"]')) {
            const timestamps = [...post.querySelectorAll<HTMLElement>(':scope > a[href], :scope > span > a[href]')]
                .filter(link => statusHandle(link.getAttribute('href')) && visibleIdentityField(link, post));
            const triggers = [...post.querySelectorAll(MODERN_TRIGGER)].filter(node => node.closest('article') === post);
            if (timestamps.length === 1 && triggers.length === 1) href = timestamps[0].getAttribute('href');
        }
        if (href !== location.pathname) href = null;
    }
    const handle = statusHandle(href);
    if (!handle) return null;
    const trigger = standaloneTrigger || group.querySelector<HTMLElement>(`:scope > ${MODERN_TRIGGER}`);
    const scope = trigger || group, handleNode = modernHandleNode(scope, handle, true), name = modernName(scope, handle);
    if (!handleNode || !name) return null;
    const avatars = [...new Set([
        ...post.querySelectorAll<HTMLImageElement>('[data-post-avatar="true"] a[href] img'),
        ...trigger?.querySelectorAll<HTMLImageElement>('a[href] img[alt^="@"]') || [],
    ])].filter(image => image.closest('article') === post);
    if (avatars.length > 1 || avatars.some(image =>
        image.alt.toLowerCase() !== `@${handle}` || pathHandle(image.closest('a[href]')!) !== handle)) return null;
    return {
        identity: { element: group, handle, userCell: false }, name, avatar: avatars[0],
        slot: () => modernSlotAfter(trigger || handleNode, group),
    };
}

function uniqueRouteOwner(): ModernOwner | null {
    const handle = profilePathHandle(location.pathname);
    if (!handle) return null;
    const matches: ModernOwner[] = [];
    for (const name of [...document.querySelectorAll<HTMLElement>('main h1[dir="auto"]')].slice(0, 100)) {
        if (!visiblyRendered(name) || name.closest('article, [role="dialog"], [role="link"], a[href], .sr-only')) continue;
        for (let block = name.parentElement, depth = 0; block && depth < 4; block = block.parentElement, depth++) {
            if (block.localName === 'main' || block.querySelector('article') || block.querySelectorAll('h1').length !== 1) break;
            const handleNode = modernHandleNode(block, handle, false);
            if (!handleNode) continue;
            const boundary = block;
            matches.push({ identity: { element: boundary, handle, userCell: false }, name, slot: () => modernSlotAfter(handleNode, boundary) });
            break;
        }
    }
    return matches.length === 1 ? matches[0] : null;
}

function modernPeopleOwner(row: HTMLElement): ModernOwner | null {
    if (row.closest('article, [role="dialog"]') || row.parentElement?.closest(MODERN_ROW) || row.querySelector(MODERN_ROW) || !visiblyRendered(row)) return null;
    const handle = profilePathHandle(row.getAttribute('data-href') || '');
    if (!handle) return null;
    const handleNode = modernHandleNode(row, handle, true), name = modernName(row, handle);
    const handleLink = handleNode?.closest('a[href]');
    if (!handleNode || !name || !handleLink || !row.contains(handleLink)) return null;
    const avatars = [...row.querySelectorAll<HTMLImageElement>('a[href] img[alt]')].filter(image =>
        /^@[A-Za-z0-9_]{1,15}$/.test(image.alt));
    const image = avatars.length === 1 ? avatars[0] : undefined;
    const avatar = image?.alt.toLowerCase() === `@${handle}` &&
        pathHandle(image.closest('a[href]')!) === handle ? image : undefined;
    let header = handleLink.parentElement;
    while (header && header !== row && !header.contains(name)) header = header.parentElement;
    if (!header || header === row) return null;
    const nameBlock = header;
    const slot = () => modernSlotAfter(nameBlock, row);
    const fields = avatar ? [...row.querySelectorAll<HTMLElement>(MODERN_BIO)].filter(node => {
        if (!visiblyRendered(node) || node.closest('a[href], button, [role="button"], [role="tooltip"]') ||
            node.querySelector('button, [role="button"], [role="tooltip"], article, img:not([alt])') ||
            node.querySelector(MODERN_BIO) || !visibleBioText(node)?.trim()) return false;
        // Deliberately narrow: a native biography follows the header in the
        // same column. A generic profile sidebar, tooltip or post cannot qualify.
        const previous = node.previousElementSibling;
        return previous && previous.contains(header) && !node.contains(handleNode);
    }) : [];
    return { identity: { element: row, handle, userCell: true }, name, avatar, slot, bio: fields.length === 1 ? fields[0] : undefined };
}

function collectModernOwners(): ModernOwner[] {
    if (!document.documentElement?.hasAttribute('data-app-version')) return [];
    const result: ModernOwner[] = [];
    const profile = uniqueRouteOwner();
    if (profile) result.push(profile);
    let inspected = 0;
    for (const candidate of document.querySelectorAll<HTMLElement>(`${MODERN_AUTHOR}, ${MODERN_ROW}, ${MODERN_TRIGGER}`)) {
        if (++inspected > 4000 || result.length >= 1000) break;
        let owner: ModernOwner | null = null;
        if (candidate.matches(MODERN_AUTHOR)) owner = modernPostOwner(candidate);
        else if (candidate.matches(MODERN_ROW)) owner = modernPeopleOwner(candidate);
        else if (candidate.parentElement && !candidate.parentElement.matches(MODERN_AUTHOR)) {
            owner = modernPostOwner(candidate.parentElement, candidate);
        }
        if (owner) result.push(owner);
    }
    return result;
}

/** Explicit public bios, plus strictly recognized native card bio fields. */
export function collectVisibleBios(root: ParentNode = document, identities: readonly Identity[] = []): HTMLElement[] {
    const result: HTMLElement[] = [];
    for (const description of root.querySelectorAll<HTMLElement>('[data-testid="UserDescription"]')) {
        if (result.length >= 500) break;
        if (visiblyRendered(description)) result.push(description);
    }
    for (const identity of identities) {
        if (result.length >= 500) break;
        const description = modernOwners.get(identity)?.bio;
        if (description) result.push(description);
    }
    let inspected = 0;
    for (const card of root.querySelectorAll<HTMLElement>(CARD_SELECTOR)) {
        if (++inspected > 500 || result.length >= 500) break;
        const description = nativeCardBio(card);
        if (description) result.push(description);
    }
    return result;
}

export function identityHandle(element: HTMLElement): string | null {
    // Only an exact visible handle in the identity area may identify its owner.
    // A company mention in a biography or post body is never an identity.
    const boundary = element.closest<HTMLElement>(CARD_SELECTOR) || element;
    if (!visibleIdentityField(element, boundary)) return null;
    if (element.matches(CARD_SELECTOR) && element.querySelector('[data-testid^="UserAvatar-Container-"]')) return nativeCardOwner(element);
    const linked = new Set<string>();
    const unlinked = new Set<string>();
    const links = [...element.querySelectorAll<HTMLAnchorElement>('a[href]')]
        .filter(link => visibleIdentityField(link, element) && !!visibleBioText(link)?.trim()).map(pathHandle).filter(Boolean);
    for (const node of element.querySelectorAll<HTMLElement>('a, span')) {
        if (!visibleIdentityField(node, element)) continue;
        const match = visibleBioText(node)?.trim().match(/^@([A-Za-z0-9_]{1,15})$/);
        if (!match || RESERVED.has(match[1].toLowerCase())) continue;
        const handle = match[1].toLowerCase();
        const link = node.closest('a[href]');
        if (link && element.contains(link) && pathHandle(link) !== handle) continue;
        // An unlinked profile handle must agree with its own profile link, if any.
        if (!link && links.length && !links.includes(handle)) continue;
        if (link && element.contains(link)) linked.add(handle);
        else unlinked.add(handle);
    }
    if (linked.size) return linked.size === 1 ? [...linked][0] : null;
    // Display names can themselves look like handles. Without a matching native
    // profile link, multiple exact @handles are ambiguous: do not guess an owner.
    return unlinked.size === 1 ? [...unlinked][0] : null;
}

export function collectIdentities(): Identity[] {
    const result: Identity[] = [];
    const seen = new Set<HTMLElement>();
    const add = (element: HTMLElement, userCell = false) => {
        if (seen.has(element)) return;
        const handle = identityHandle(element);
        if (handle) { seen.add(element); result.push({ element, handle, userCell }); }
    };
    for (const element of document.querySelectorAll<HTMLElement>(NAME_SELECTOR)) {
        if (result.length >= 1000) break;
        // Avoid a second badge when UserName wraps another identity marker.
        if ([...element.querySelectorAll<HTMLElement>(NAME_SELECTOR)].some(node => visibleIdentityField(node, element))) continue;
        add(element, !!element.closest('[data-testid="UserCell"]'));
    }
    for (const cell of document.querySelectorAll<HTMLElement>('[data-testid="UserCell"]')) {
        if (result.length >= 1000) break;
        if (![...cell.querySelectorAll<HTMLElement>(NAME_SELECTOR)].some(node => visibleIdentityField(node, cell))) add(cell, true);
    }
    for (const hover of document.querySelectorAll<HTMLElement>(HOVER_SELECTOR)) {
        if (result.length >= 1000) break;
        if (![...hover.querySelectorAll<HTMLElement>(`${NAME_SELECTOR}, [data-testid="UserCell"]`)].some(node => visibleIdentityField(node, hover))) add(hover);
    }
    for (const owner of collectModernOwners()) {
        if (result.length >= 1000) break;
        if (seen.has(owner.identity.element) || [...owner.identity.element.querySelectorAll<HTMLElement>(NAME_SELECTOR)].some(node => seen.has(node))) continue;
        modernOwners.set(owner.identity, owner);
        result.push(owner.identity);
    }
    return result;
}

export function findInsertionPoint(identity: Identity): Insertion | null {
    const { element, handle, userCell } = identity;
    const badgeSelector = '.x-role-badge, .x-info-badge, .x-flag-shimmer';
    const mark = (node: HTMLElement, className: string) => {
        if (!node.classList.contains(className)) node.classList.add(className);
    };
    const afterLegacy = (point: Insertion): Insertion => {
        const legacy = [...point.target.children].filter(node => node.matches('.x-info-badge, .x-flag-shimmer')).at(-1);
        return legacy ? { target: point.target, ref: legacy.nextSibling } : point;
    };
    const modern = modernOwners.get(identity);
    if (modern) {
        const point = modern.slot();
        return point ? afterLegacy(point) : null;
    }
    // Upstream's explicit profile branch puts the badge in the display-name row.
    // Keep it outside native links (including verification/affiliate links).
    const profileHeader = !userCell && !element.closest('article, [data-testid="tweet"]') && !element.querySelector('time') &&
        (element.querySelector('[data-testid="userFollowIndicator"]') !== null ||
            (element.getAttribute('data-testid') === 'UserName' && element.className.includes('r-14gqq1x')));
    if (profileHeader) {
        const nameRow = [...element.querySelectorAll<HTMLElement>('div[dir="ltr"]')].find(row =>
            visibleIdentityField(row, element) && !row.closest('a, .x-role-badge') && !!visibleBioText(row)?.trim() &&
            !visibleBioText(row)!.trim().includes(`@${handle}`));
        if (nameRow) return afterLegacy({ target: nameRow, ref: null });
    }
    const handleNodes = [...element.querySelectorAll<HTMLElement>('a, span')].filter(node =>
        visibleIdentityField(node, element) && visibleBioText(node)?.trim().toLowerCase() === `@${handle}`);
    const handleNode = handleNodes.find(node => node.tagName === 'A') || handleNodes.at(-1);
    if (handleNode) {
        const link = handleNode.closest<HTMLAnchorElement>('a[href]');
        if (link && element.contains(link) && link.parentElement) {
            const row = link.parentElement;
            const dedicatedRow = row !== element && link.textContent?.trim().toLowerCase() === `@${handle}` &&
                !link.querySelector('img, svg') && [...row.childNodes].every(node => node === link ||
                    (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim()) ||
                    (node instanceof Element && node.matches(badgeSelector)));
            if (dedicatedRow && (userCell || row.querySelector(badgeSelector) || row.classList.contains('x-role-shared-row'))) {
                // Native suggestion rows are columns until explicitly marked.
                // Accept both independent badge owners without altering either.
                mark(row, 'x-role-shared-row'); mark(link, 'x-role-handle-link');
                return afterLegacy({ target: row, ref: link.nextSibling });
            }
            // Preserve X-Posed timeline placement after the dedicated handle wrapper.
            // The details button always stays outside native profile links.
            if (!userCell && row !== element && row.parentElement && element.contains(row.parentElement)) {
                const metadata = row.parentElement;
                const safeMetadata = [...metadata.childNodes].every(node => node === row ||
                    (node.nodeType === Node.TEXT_NODE && (!node.textContent?.trim() || node.textContent.trim() === '·')) ||
                    (node instanceof Element && (node.matches(badgeSelector) ||
                        (node.textContent?.trim() === '·' && !node.querySelector('a, button, [role="button"]')) ||
                        ((node.matches('time') || !!node.querySelector('time')) && !node.querySelector('button, [role="button"]')))));
                if (dedicatedRow && safeMetadata) {
                    mark(metadata, 'x-role-shared-meta'); mark(row, 'x-role-handle-slot'); mark(link, 'x-role-handle-link');
                }
                return afterLegacy({ target: metadata, ref: row.nextSibling });
            }
            return afterLegacy({ target: row, ref: link.nextSibling });
        }
        const parent = handleNode.parentElement;
        if (parent) return { target: parent, ref: handleNode.nextSibling };
    }
    return null;
}

/** Ephemeral presentation from the owner's visibly loaded native UI only. */
export function ownerPresentation(identity: Identity): OwnerPresentation {
    const { element, handle } = identity;
    const text = (node: Node): string => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
        if (!(node instanceof HTMLElement) || !visibleIdentityField(node, element) || node.matches('svg, button, [data-testid="userFollowIndicator"]')) return '';
        if (node instanceof HTMLImageElement) return node.alt || '';
        return [...node.childNodes].map(text).join('');
    };
    const candidates = [...element.querySelectorAll<HTMLElement>('div[dir="ltr"], a[href], :scope > div:first-child')].filter(node =>
        visibleIdentityField(node, element) && (node.tagName !== 'A' || pathHandle(node) === handle));
    const names = candidates.map(text).map(value => value.trim()).filter(value =>
        value && value.length <= 100 && !value.includes(`@${handle}`));
    const result: OwnerPresentation = {};
    if (names.length && names.every(name => name === names[0])) result.displayName = names[0];
    const modern = modernOwners.get(identity);
    if (modern) {
        const displayName = visibleBioText(modern.name)?.trim();
        const presentation: OwnerPresentation = displayName && displayName.length <= 100 ? { displayName } : {};
        const image = modern.avatar;
        if (image?.getClientRects().length && image.complete && image.naturalWidth > 0 &&
            /^https?:/.test(image.currentSrc || image.src)) {
            presentation.avatarUrl = image.currentSrc || image.src;
            presentation.avatarCrossOrigin = image.crossOrigin;
            presentation.avatarReferrerPolicy = image.referrerPolicy;
        }
        return presentation;
    }
    const scopes: HTMLElement[] = [];
    const nativeScope = element.closest<HTMLElement>('[data-testid="UserCell"], [data-testid="HoverCard"], [data-testid="hoverCard"], article, [data-testid="tweet"]');
    if (nativeScope) scopes.push(nativeScope);
    else {
        let parent = element.parentElement;
        for (let depth = 0; parent && depth < 6; depth++, parent = parent.parentElement) {
            if (parent.matches('main, body, [data-testid="primaryColumn"]') || parent.querySelector('article, [data-testid="tweet"]')) break;
            scopes.push(parent);
        }
    }
    const visibleAvatar = (image: HTMLImageElement) => {
        if (!image.isConnected || !image.getClientRects().length) return false;
        // Native avatars are decorative links with aria-hidden=true even while
        // visibly displayed. Test physical visibility, not screen-reader exposure.
        for (let node: HTMLElement | null = image; node; node = node.parentElement) {
            if (node.hasAttribute?.('hidden')) return false;
            const style = getComputedStyle(node);
            if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
        }
        return true;
    };
    const avatarOwner = (image: HTMLImageElement) => {
        const nativeAvatar = image.closest('[data-testid^="UserAvatar-Container-"]');
        if (nativeAvatar) return nativeAvatar.getAttribute('data-testid')?.toLowerCase() === `useravatar-container-${handle}`;
        if (image.closest(`${NAME_SELECTOR}, [data-testid="UserDescription"], [data-testid="tweetText"]`)) return false;
        const link = image.closest('a[href]');
        if (!link) return false;
        if (pathHandle(link) === handle) return true;
        try {
            const url = new URL(link.getAttribute('href') || '', 'https://x.com');
            return ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'].includes(url.hostname) && url.pathname.toLowerCase() === `/${handle}/photo`;
        } catch { return false; }
    };
    for (const scope of scopes) {
        const avatars = [...scope.querySelectorAll<HTMLImageElement>('img')].filter(image =>
            !image.closest('.x-role-badge, .x-role-details') && visibleAvatar(image) &&
            image.complete && image.naturalWidth > 0 && avatarOwner(image));
        if (avatars.length > 1) break;
        if (avatars.length !== 1) continue;
        const avatar = avatars[0], src = avatar.currentSrc || avatar.src;
        try {
            if (['https:', 'http:'].includes(new URL(src).protocol)) {
                result.avatarUrl = src;
                // Keep the original request's mode and referrer policy. Changing
                // these can bypass its image-cache entry or change credentials.
                result.avatarCrossOrigin = avatar.crossOrigin;
                result.avatarReferrerPolicy = avatar.referrerPolicy;
            }
        } catch { /* No guessed image URL. */ }
        break;
    }
    return result;
}

export function visibleBioOwner(description: HTMLElement, identities: Identity[]): Identity | null {
    if (description.closest('[data-testid="tweet"], article, [data-testid="tweetText"], [hidden], [aria-hidden="true"]')) return null;
    if (!description.getClientRects().length) return null;
    const style = getComputedStyle(description);
    if (style.display === 'none' || style.visibility === 'hidden') return null;
    const modern = identities.filter(item => modernOwners.get(item)?.bio === description);
    if (modern.length) return modern.length === 1 ? modern[0] : null;
    const cell = description.closest('[data-testid="UserCell"]');
    const hover = description.closest(HOVER_SELECTOR);
    if (cell || hover) {
        const card = (cell || hover)! as HTMLElement;
        if (description.getAttribute('data-testid') !== 'UserDescription' && nativeCardBio(card) !== description) return null;
        const candidates = identities.filter(item => card.contains(item.element));
        return candidates.length === 1 ? candidates[0] : null;
    }
    // A profile bio is a sibling of UserName. Stop before a broad timeline region;
    // exactly one profile identity must belong to the smallest shared ancestor.
    let parent = description.parentElement;
    for (let depth = 0; parent && depth < 6; depth++, parent = parent.parentElement) {
        if (parent.matches('main, body, [data-testid="primaryColumn"]')) break;
        if (parent.querySelector('article, [data-testid="tweet"]')) break;
        const candidates = identities.filter(item => parent!.contains(item.element));
        if (candidates.length > 1) return null;
        if (candidates.length === 1 && !candidates[0].element.closest('[data-testid="tweet"], article')) return candidates[0];
        // A local native identity is an ownership boundary even while hidden or
        // ambiguous. Its bio must never be lent to a neighboring profile farther up.
        if (parent.querySelector(NAME_SELECTOR)) return null;
    }
    return null;
}
