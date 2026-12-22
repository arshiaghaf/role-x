import { CACHE_CLEARED_EVENT } from '../shared/cache-fence';
import { PASSIVE_LIMITS, readPublicData, type PublicProfile } from './profiles';
import { COMPANY_AVATAR_CANDIDATES_EVENT, MAX_COMPANY_AVATARS, type PublicCompanyAvatar } from '../shared/company-avatar';
import type { PublicEasterEggIdentity } from '../shared/easter-egg';

export { PASSIVE_LIMITS, readProfiles, readPublicData, type PublicProfile, type PublicData } from './profiles';
export type { PublicCompanyAvatar } from '../shared/company-avatar';
export type { PublicEasterEggIdentity } from '../shared/easter-egg';

export const PASSIVE_EVENTS = Object.freeze({
  enabled: 'x-role:enabled',
  profiles: 'x-role:profiles',
  ready: 'x-role:ready',
});

type PassiveWindow = Pick<Window, 'addEventListener' | 'removeEventListener' | 'dispatchEvent'> & {
  Response: typeof Response;
  XMLHttpRequest: typeof XMLHttpRequest;
  CustomEvent: typeof CustomEvent;
};

const installations = new WeakMap<object, () => void>();

type GraphqlResponseKind = 'classic' | 'public';
const guestProfileAndPostOperations = new Set(['UserByScreenName', 'UserByRestId', 'UserTweets', 'TweetResultByRestId']);
const classicPageOperations = new Set([
  ...guestProfileAndPostOperations,
  // Already-loaded home, public profile tabs, public post detail and search
  // responses. An operation outside this set cannot authorize a body tap.
  'HomeTimeline', 'HomeLatestTimeline', 'UserTweetsAndReplies', 'UserMedia', 'TweetDetail', 'SearchTimeline',
]);

/** Use only an already supplied HTTPS X response URL, never request inputs. */
function graphqlResponseKind(value: unknown): GraphqlResponseKind | undefined {
  if (typeof value !== 'string' || value.length > 8192) return undefined;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash) return undefined;
    if (url.origin === 'https://x.com' || url.origin === 'https://www.x.com') {
      const operation = /^\/i\/api\/graphql\/[A-Za-z0-9_-]+\/([A-Za-z0-9_]+)$/.exec(url.pathname)?.[1];
      if (operation && classicPageOperations.has(operation)) return 'classic';
    }
    if (url.origin === 'https://api.x.com') {
      // X's rebuilt client uses this host without the /i/api prefix. Limit the
      // new surface to known guest-readable profile and post operations, not
      // signed-in feeds, private features, account lookups, or mutations.
      const operation = /^\/graphql\/[A-Za-z0-9_-]+\/([A-Za-z0-9_]+)$/.exec(url.pathname)?.[1];
      if (operation && guestProfileAndPostOperations.has(operation)) return 'public';
    }
  } catch { /* Malformed URLs are ignored. */ }
  return undefined;
}

export function isGraphqlResponseUrl(value: unknown): boolean {
  return graphqlResponseKind(value) !== undefined;
}

/**
 * MAIN-world passive body taps. Fetch and XHR request arguments are untouched.
 * Native readers run first and return their original result/promise, with native
 * failures unchanged. Known classic page XHRs also use the native completion
 * getter when the host's getter tap is unavailable. No body is cloned or fetched.
 */
export function installPassive(scope: PassiveWindow = window): () => void {
  const installed = installations.get(scope);
  if (installed) return installed;
  let enabled = false;
  let configured = false;
  let generation = 0;
  let disposed = false;
  let companyCandidates = new Set<string>();
  type RecentField = { value: string; at: number };
  const recent = new Map<string, { profile?: RecentField; company?: RecentField; identity?: RecentField }>();
  interface XhrObservation {
    xhr: XMLHttpRequest;
    generation: number;
    failed: boolean;
    tapped: boolean;
    detach: () => void;
  }
  const xhrRequests = new WeakMap<object, XhrObservation>();
  const pendingXhr = new Set<XhrObservation>();
  let observedXhr = new WeakMap<object, { value: unknown; generation: number }>();
  const restore: (() => void)[] = [];

  const emit = (type: string, detail?: string) => {
    try { scope.dispatchEvent(new scope.CustomEvent(type, { detail })); } catch { /* Host keeps running. */ }
  };
  const resetObservation = () => {
    generation++;
    recent.clear();
    companyCandidates.clear();
    observedXhr = new WeakMap();
    for (const request of pendingXhr) request.detach();
  };
  const onEnabled: EventListener = event => {
    let next = false;
    try {
      const detail: unknown = (event as CustomEvent<unknown>).detail;
      if (typeof detail === 'string' && detail.length <= 128) {
        next = JSON.parse(detail)?.enabled === true;
      }
    } catch { /* Malformed settings fail closed. */ }
    // Initial in-flight requests may finish after the first validated preference.
    // An explicit pause, including an invalid setting, fences every older request.
    if (!next) resetObservation();
    else if (configured && !enabled) generation++;
    configured = true;
    enabled = next;
  };
  scope.addEventListener(PASSIVE_EVENTS.enabled, onEnabled);
  // A storage clear invalidates pending reads, but must not turn an unknown
  // startup preference into a pause or resume an explicitly paused page.
  scope.addEventListener(CACHE_CLEARED_EVENT, resetObservation);
  const onCompanyCandidates: EventListener = event => {
    if (!enabled || disposed) return;
    companyCandidates = new Set();
    try {
      const detail: unknown = (event as CustomEvent<unknown>).detail;
      if (typeof detail !== 'string' || detail.length > MAX_COMPANY_AVATARS * 18 + 1) return;
      const names: unknown = JSON.parse(detail);
      if (!Array.isArray(names) || names.length > MAX_COMPANY_AVATARS ||
          !names.every(name => typeof name === 'string' && /^[a-z0-9_]{1,15}$/.test(name))) return;
      companyCandidates = new Set(names);
    } catch { /* Unknown candidate scope stays empty. */ }
  };
  scope.addEventListener(COMPANY_AVATAR_CANDIDATES_EVENT, onCompanyCandidates);

  function observe(data: unknown, epoch: number, kind: GraphqlResponseKind): void {
    if (!enabled || disposed || epoch !== generation) return;
    // On the new endpoint, only walk an explicit JSON GraphQL data envelope.
    // A response with renamed/unsupported fields must not invent role evidence.
    if (kind === 'public') {
      if (data === null || typeof data !== 'object' || Array.isArray(data)) return;
      data = Object.getOwnPropertyDescriptor(data, 'data')?.value;
    }
    const candidates = companyCandidates;
    const { profiles, companies, identities = [] } = readPublicData(data, candidates);
    const accounts = new Map<string, { profile?: PublicProfile; company?: PublicCompanyAvatar; identity?: PublicEasterEggIdentity }>();
    for (const profile of profiles) accounts.set(profile.handle, { profile });
    for (const company of companies) accounts.set(company.handle, { ...accounts.get(company.handle), company });
    for (const identity of identities) accounts.set(identity.handle, { ...accounts.get(identity.handle), identity });
    let batchProfiles: PublicProfile[] = [];
    let batchCompanies: PublicCompanyAvatar[] = [];
    let batchIdentities: PublicEasterEggIdentity[] = [];
    let batchAccounts = 0;
    const payload = (p = batchProfiles, c = batchCompanies, i = batchIdentities) => JSON.stringify({ profiles: p,
      ...(c.length ? { companies: c } : {}), ...(i.length ? { identities: i } : {}) });
    const flush = () => {
      if (batchAccounts && enabled && !disposed && generation === epoch) emit(PASSIVE_EVENTS.profiles, payload());
      batchProfiles = [];
      batchCompanies = [];
      batchIdentities = [];
      batchAccounts = 0;
    };
    const now = Date.now();
    for (const [name, account] of accounts) {
      if (!enabled || disposed || epoch !== generation) return;
      const previous = recent.get(name);
      const profileValue = account.profile && JSON.stringify(account.profile);
      const identityOnlyCompany = account.company?.accountId !== undefined &&
        account.company.verifiedType === undefined && account.company.avatarUrl === undefined &&
        candidates.has(name);
      const companyValue = account.company && !identityOnlyCompany ? JSON.stringify(account.company) : undefined;
      const identityValue = account.identity && JSON.stringify(account.identity);
      const changed = (value: string | undefined, field: RecentField | undefined) => value !== undefined &&
        (field?.value !== value || now - field.at >= PASSIVE_LIMITS.dedupMs);
      const profile = changed(profileValue, previous?.profile) ? account.profile : undefined;
      const company = identityOnlyCompany || changed(companyValue, previous?.company) ? account.company : undefined;
      const identity = changed(identityValue, previous?.identity) ? account.identity : undefined;
      if (!profile && !company && !identity) continue;
      const nextProfiles = () => profile ? [...batchProfiles, profile] : batchProfiles;
      const nextCompanies = () => company ? [...batchCompanies, company] : batchCompanies;
      const nextIdentities = () => identity ? [...batchIdentities, identity] : batchIdentities;
      if (batchAccounts >= PASSIVE_LIMITS.maxBatchProfiles || payload(nextProfiles(), nextCompanies(), nextIdentities()).length > PASSIVE_LIMITS.maxRelayChars) flush();
      if (!enabled || disposed || epoch !== generation) return;
      if (payload(nextProfiles(), nextCompanies(), nextIdentities()).length > PASSIVE_LIMITS.maxRelayChars) continue;
      if (profile) batchProfiles.push(profile);
      if (company) batchCompanies.push(company);
      if (identity) batchIdentities.push(identity);
      batchAccounts++;
      if (!profile && !(company && companyValue) && !identity) continue;
      recent.delete(name);
      recent.set(name, { ...previous,
        ...(profile ? { profile: { value: profileValue!, at: now } } : {}),
        ...(company ? { company: { value: companyValue!, at: now } } : {}),
        ...(identity ? { identity: { value: identityValue!, at: now } } : {}),
      });
      if (recent.size > PASSIVE_LIMITS.maxDedupEntries) recent.delete(recent.keys().next().value!);
    }
    flush();
  }

  function observeText(text: unknown, epoch: number, kind: GraphqlResponseKind): void {
    if (typeof text !== 'string' || text.length > PASSIVE_LIMITS.maxResponseChars ||
        !enabled || disposed || epoch !== generation) return;
    // Only this bounded compatibility path needs another parse; response.json()
    // and XHR responseType=json reuse the transport's already parsed object.
    try { observe(JSON.parse(text), epoch, kind); } catch { /* Non-JSON bodies are ignored. */ }
  }

  // Install each hook independently: a hardened/frozen host prototype is allowed.
  for (const name of ['json', 'text'] as const) {
    try {
      const prototype = scope.Response.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
      if (!descriptor || typeof descriptor.value !== 'function') continue;
      const native = descriptor.value as (this: Response) => Promise<unknown>;
      const wrapper = function (this: Response, ...args: unknown[]): Promise<unknown> {
        const result = Reflect.apply(native, this, args) as Promise<unknown>;
        try {
          // Like an initial in-flight XHR, a reader already pending when the
          // first preference arrives can complete afterward. Its callback drops
          // completed unknown/paused data immediately; it never buffers a body.
          if ((enabled || !configured) && !disposed && this.status >= 200 && this.status < 300) {
            const kind = graphqlResponseKind(this.url);
            if (!kind) return result;
            const epoch = generation;
            void result.then(data => {
              if (name === 'json') observe(data, epoch, kind);
              else observeText(data, epoch, kind);
            }).catch(() => { /* Observer and native rejections remain owned by host. */ });
          }
        } catch { /* Observing must not change the native promise or exception. */ }
        return result;
      };
      Object.defineProperty(prototype, name, { ...descriptor, value: wrapper });
      restore.push(() => {
        if (Object.getOwnPropertyDescriptor(prototype, name)?.value === wrapper) {
          Object.defineProperty(prototype, name, descriptor);
        }
      });
    } catch { /* Leave this reader native if it cannot be wrapped. */ }
  }

  type XhrField = 'response' | 'responseText' | 'responseType' | 'responseURL' | 'readyState' | 'status';
  const nativeXhrGetters = new Map<XhrField, (this: XMLHttpRequest) => unknown>();
  let xhrPrototype: XMLHttpRequest | undefined;
  try {
    xhrPrototype = scope.XMLHttpRequest.prototype;
    for (const key of ['response', 'responseText', 'responseType', 'responseURL', 'readyState', 'status'] as const) {
      const getter = Object.getOwnPropertyDescriptor(xhrPrototype, key)?.get;
      if (getter) nativeXhrGetters.set(key, getter);
    }
  } catch { /* A realm without XHR can still use Response readers. */ }
  const readXhr = (xhr: XMLHttpRequest, key: XhrField) => {
    const getter = nativeXhrGetters.get(key);
    return getter ? Reflect.apply(getter, xhr, []) : Reflect.get(xhr, key);
  };
  const qualifiedXhrKind = (xhr: XMLHttpRequest, request?: XhrObservation): GraphqlResponseKind | undefined => {
    if (!enabled || disposed || (request && (request.failed || request.generation !== generation)) ||
        readXhr(xhr, 'readyState') !== 4) return undefined;
    const status = Number(readXhr(xhr, 'status'));
    return status >= 200 && status < 300 ? graphqlResponseKind(readXhr(xhr, 'responseURL')) : undefined;
  };
  function observeXhr(xhr: XMLHttpRequest, value: unknown): void {
    const request = xhrRequests.get(xhr);
    const kind = qualifiedXhrKind(xhr, request);
    if (!kind) return;
    if (request) {
      if (request.tapped) return;
      request.tapped = true;
    } else {
      const previous = observedXhr.get(xhr);
      if (previous && previous.value === value && previous.generation === generation) return;
      observedXhr.set(xhr, { value, generation });
    }
    if (typeof value === 'string') observeText(value, generation, kind);
    else observe(value, generation, kind);
  }

  // Host libraries can cache native getters or shadow them on an XHR instance.
  // A send-time completion listener reaches those ordinary timeline responses
  // using the original native getters. It never inspects request arguments,
  // headers or credentials, and never creates a request or buffers a paused body.
  try {
    const prototype = xhrPrototype!;
    const nativeAdd = prototype.addEventListener;
    const nativeRemove = prototype.removeEventListener;
    const sendDescriptor = Object.getOwnPropertyDescriptor(prototype, 'send');
    const nativeSend: unknown = sendDescriptor?.value;
    if (sendDescriptor && typeof nativeSend === 'function' && typeof nativeAdd === 'function' && typeof nativeRemove === 'function') {
      const wrapper = function (this: XMLHttpRequest, ...args: unknown[]): unknown {
        const previous = xhrRequests.get(this);
        let request: XhrObservation | undefined;
        try {
          const xhr = this;
          const complete: EventListener = () => {
            const current = request!;
            current.detach();
            try {
              // Preserve the classic transport fallback. The new cross-origin
              // path is strictly host-read-only, even on a completed request.
              if (xhrRequests.get(xhr) !== current || current.tapped || qualifiedXhrKind(xhr, current) !== 'classic') return;
              const type = readXhr(xhr, 'responseType');
              const key = type === 'json' ? 'response' : type === '' || type === 'text' ? 'responseText' : undefined;
              const getter = key && nativeXhrGetters.get(key);
              if (getter) observeXhr(xhr, Reflect.apply(getter, xhr, []));
            } catch { /* A failed or unavailable body is unobserved. */ }
          };
          const failed: EventListener = () => { request!.failed = true; request!.detach(); };
          request = {
            xhr, generation, failed: false, tapped: false,
            detach: () => {
              pendingXhr.delete(request!);
              for (const [name, listener] of [['loadend', complete], ['abort', failed], ['error', failed], ['timeout', failed]] as const) {
                try { Reflect.apply(nativeRemove, xhr, [name, listener]); } catch { /* Native send owns brand errors. */ }
              }
            },
          };
          xhrRequests.set(xhr, request);
          // Before preferences arrive, track completion without reading a body.
          // During a known pause, a generation tombstone is sufficient.
          if (enabled || !configured) {
            pendingXhr.add(request);
            for (const [name, listener] of [['loadend', complete], ['abort', failed], ['error', failed], ['timeout', failed]] as const) {
              Reflect.apply(nativeAdd, xhr, [name, listener]);
            }
            while (pendingXhr.size > PASSIVE_LIMITS.maxPendingXhr) pendingXhr.values().next().value!.detach();
          }
        } catch {
          request?.detach();
        }
        try {
          const result: unknown = Reflect.apply(nativeSend, this, args);
          previous?.detach();
          return result;
        } catch (error) {
          request?.detach();
          if (request && xhrRequests.get(this) === request) {
            if (previous) xhrRequests.set(this, previous);
            else xhrRequests.delete(this);
          }
          throw error;
        }
      };
      Object.defineProperty(prototype, 'send', { ...sendDescriptor, value: wrapper });
      restore.push(() => {
        if (Object.getOwnPropertyDescriptor(prototype, 'send')?.value === wrapper) Object.defineProperty(prototype, 'send', sendDescriptor);
      });
    }
    const openDescriptor = Object.getOwnPropertyDescriptor(prototype, 'open');
    const nativeOpen: unknown = openDescriptor?.value;
    if (openDescriptor && typeof nativeOpen === 'function') {
      const wrapper = function (this: XMLHttpRequest, ...args: unknown[]): unknown {
        const previous = xhrRequests.get(this);
        // Native open can synchronously abort the previous request. Fence its
        // events immediately, restoring observation if native validation throws.
        xhrRequests.delete(this);
        try {
          const result: unknown = Reflect.apply(nativeOpen, this, args);
          previous?.detach();
          observedXhr.delete(this);
          return result;
        } catch (error) {
          if (previous && !xhrRequests.has(this)) xhrRequests.set(this, previous);
          throw error;
        }
      };
      Object.defineProperty(prototype, 'open', { ...openDescriptor, value: wrapper });
      restore.push(() => {
        if (Object.getOwnPropertyDescriptor(prototype, 'open')?.value === wrapper) Object.defineProperty(prototype, 'open', openDescriptor);
      });
    }
  } catch { /* A hardened XHR prototype may permit only the reader taps. */ }

  for (const name of ['response', 'responseText'] as const) {
    try {
      const prototype = scope.XMLHttpRequest.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
      const native = descriptor?.get;
      if (!descriptor || !native) continue;
      const wrapper = function (this: XMLHttpRequest): unknown {
        const value: unknown = Reflect.apply(native, this, []);
        try {
          observeXhr(this, value);
        } catch { /* Native getter value/throws are never replaced by our observer. */ }
        return value;
      };
      Object.defineProperty(prototype, name, { ...descriptor, get: wrapper });
      restore.push(() => {
        if (Object.getOwnPropertyDescriptor(prototype, name)?.get === wrapper) {
          Object.defineProperty(prototype, name, descriptor);
        }
      });
    } catch { /* Leave this getter native if it cannot be wrapped. */ }
  }

  const cleanup = () => {
    disposed = true;
    enabled = false;
    generation++;
    recent.clear();
    observedXhr = new WeakMap();
    for (const request of pendingXhr) request.detach();
    scope.removeEventListener(PASSIVE_EVENTS.enabled, onEnabled);
    scope.removeEventListener(CACHE_CLEARED_EVENT, resetObservation);
    scope.removeEventListener(COMPANY_AVATAR_CANDIDATES_EVENT, onCompanyCandidates);
    companyCandidates.clear();
    for (const reset of restore.reverse()) {
      try { reset(); } catch { /* A later host patch can own the property now. */ }
    }
    installations.delete(scope);
  };
  installations.set(scope, cleanup);
  emit(PASSIVE_EVENTS.ready);
  return cleanup;
}
