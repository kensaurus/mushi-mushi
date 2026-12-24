/**
 * FILE: packages/core/src/session-tracker.ts
 * PURPOSE: Lightweight session-lifecycle tracking for the Mushi SDK.
 *
 * Emits best-effort events to /v1/sdk/session so the console can show per-
 * project activity analytics (DAU/WAU, page views, identified vs. anonymous
 * user split, top routes). Mirrors the postDiscoveryEvent pattern: 1 retry,
 * no offline queue, fire-and-forget after visibility-change.
 *
 * Privacy:
 *   - Passes the same gate as product events (analytics-gate.ts): nothing is
 *     sent when `analytics.enabled` is false, under DNT / GPC, in automation
 *     or crawler browsers, or before consent is granted. A later
 *     setConsent('granted') starts the session; 'denied' stops it mid-page.
 *   - No PII by default. `reporter_token_hash` is the same opaque device
 *     fingerprint already used in reports. `user_id_hash` is only set when
 *     the host app identifies the user.
 *   - Routes are sent as the pathname only and the referrer as its origin, so
 *     query strings (reset tokens, emails in links) never leave the page.
 *   - Respects the SDK-level `trackSessions: false` opt-out option.
 *   - A host may add fields to each request (`payloadExtra`): the web SDK adds
 *     its per-session rage-click total, a number only.
 *
 * SPA page views:
 *   The history patch below decides push-vs-replace at wrap time (comparing
 *   against `history.pushState` inside the wrapper never matches, because by
 *   then that property is the wrapper). Hosts that already own a history
 *   patch (`@mushi-mushi/web`'s shared one) pass `patchHistory: false` and
 *   call `trackPageView()` themselves — a second wrapper assigned to
 *   `history.pushState` silently discards this one, which is how the web SDK
 *   recorded zero SPA page views across >1,000 sessions per project.
 */

import { getSessionId, rotateSessionId } from './session';
import { analyticsBlockReason, onAnalyticsConsentChange, resolveAnalyticsConsent } from './analytics-gate';
import type { MushiAnalyticsConfig, MushiApiClient, MushiSessionEventPayload } from './types';

// ─── Constants ───────────────────────────────────────────────────────────────

/**
 * Longest a visible session goes without a request. The server keeps
 * `last_seen_at` from every event kind, and an open session's duration is
 * `last_seen_at - started_at`, so a heartbeat only has to follow 60s of
 * silence; it is skipped while other events keep `last_seen_at` fresh, and
 * paused while the tab is hidden (session_end already recorded the hide).
 */
const HEARTBEAT_INTERVAL_MS = 60_000; // 1 minute

/**
 * Shortest `analytics.idleTimeoutMs` honoured: a heartbeat goes out once a minute, so a shorter
 * idle timeout could not stop anything sooner. Positive values below it are raised to it.
 */
const MIN_IDLE_TIMEOUT_MS = 60_000;

/**
 * `analytics.idleTimeoutMs` as the tracker uses it: 0 (never stop) when unset, not a finite
 * number, or not above 0; otherwise at least MIN_IDLE_TIMEOUT_MS.
 */
function normalizeIdleTimeout(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.max(MIN_IDLE_TIMEOUT_MS, value);
}

/** What counts as someone using the page. */
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart'] as const;

// ─── State ───────────────────────────────────────────────────────────────────

let _client: MushiApiClient | null = null;
let _sdkVersion: string | undefined;
let _userIdHash: string | null = null;
let _reporterToken: string | null = null;
let _pageViewCount = 0;
let _heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
/** Pathname of the last page view sent; a navigation that keeps it is not a new page. */
let _lastRoute: string | null = null;
/** True once session_end went out for the current hidden period. */
let _endSent = false;
let _initialized = false;
/** True while the gate allows sending; flips with consent. */
let _active = false;
let _started = false;
let _unsubscribeConsent: (() => void) | null = null;
/** Last user input on the page (ms epoch). */
let _lastInputAt = 0;
/** Last session request sent (ms epoch): the server's last_seen_at for this session. */
let _lastSentAt = 0;
/** True after the idle timeout stopped the heartbeat, until the next input. */
let _idleStopped = false;
/**
 * `analytics.idleTimeoutMs`, normalized. 0 (the default) never stops a visible tab: the
 * behaviour before the option existed. A positive value is the idle stop and session rule
 * described on scheduleHeartbeat and resumeSession (30 minutes is the common choice).
 */
let _idleTimeoutMs = 0;
let _extra: SessionTrackerOptions['payloadExtra'];

// ─── Helpers ─────────────────────────────────────────────────────────────────

function now(): string {
  return new Date().toISOString();
}

function currentRoute(): string {
  if (typeof window === 'undefined') return '';
  return window.location.pathname;
}

function referrerOrigin(): string | null {
  if (typeof document === 'undefined' || !document.referrer) return null;
  try {
    return new URL(document.referrer).origin;
  } catch {
    return null;
  }
}

function userAgent(): string | null {
  if (typeof navigator === 'undefined') return null;
  return navigator.userAgent ?? null;
}

/** `reporter_token_hash` is an old wire name: the value is the raw token, hashed by the server. */
function buildPayload(
  kind: MushiSessionEventPayload['kind'],
  extra?: Partial<MushiSessionEventPayload>,
): MushiSessionEventPayload {
  return {
    kind,
    session_id: getSessionId(),
    ts: now(),
    page_view_count: _pageViewCount,
    reporter_token_hash: _reporterToken,
    user_id_hash: _userIdHash,
    user_agent: userAgent(),
    sdk_version: _sdkVersion,
    ...extra,
    ..._extra?.(kind),
  };
}

function send(payload: MushiSessionEventPayload): void {
  if (!_client || !_active) return;
  // Fire-and-forget — best-effort; errors don't propagate to the host app.
  _client.postSessionEvent(payload).catch(() => { /* intentionally silent */ });
  _lastSentAt = Date.now();
  scheduleHeartbeat();
}

function clearHeartbeat(): void {
  clearTimeout(_heartbeatTimer);
}

/**
 * (Re)arm the heartbeat 60s after the latest request, only while visible.
 * With an idle timeout set, a heartbeat due after that long without input stops instead of
 * sending, so an open, forgotten tab stops counting. Without one it never stops.
 */
function scheduleHeartbeat(): void {
  clearHeartbeat();
  if (!_active || _idleStopped || globalThis.document?.visibilityState === 'hidden') return;
  _heartbeatTimer = setTimeout(() => {
    if (_idleTimeoutMs > 0 && Date.now() - _lastInputAt >= _idleTimeoutMs) {
      _idleStopped = true;
      return;
    }
    send(buildPayload('session_heartbeat', { route: currentRoute() }));
  }, HEARTBEAT_INTERVAL_MS);
}

/**
 * The tab is in use again: after an idle stop, back from hidden, or restored from the
 * back/forward cache. Only with an idle timeout set. One rule for every path: the same session
 * when its last request went out less than the idle timeout ago, otherwise a new session (new
 * id, session_start).
 */
function resumeSession(): void {
  _idleStopped = false;
  _endSent = false;
  if (!_active) return;
  if (Date.now() - _lastSentAt < _idleTimeoutMs) {
    scheduleHeartbeat();
    return;
  }
  startAnew();
}

/** A new visit from here on: new id, session_start for the page that is open. */
function startAnew(): void {
  rotateSessionId();
  if (_userIdHash) visitIsSomeoneElses(_userIdHash);
  _pageViewCount = 1;
  _lastRoute = currentRoute();
  _endSent = false;
  send(buildPayload('session_start', { route: _lastRoute }));
}

/** sessionStorage: which signed-in person this tab's visit is of, kept over a full page load. */
const VISIT_PERSON_KEY = 'mushi_visit_person';

/**
 * True when this tab's visit already is of another signed-in person. A visit without a person
 * yet becomes theirs: signing in after an anonymous start stays one visit. Kept is a part of the
 * hash the requests carry, beside the visit it belongs to, so a new visit starts without one.
 */
function visitIsSomeoneElses(userIdHash: string): boolean {
  try {
    const visit = `${getSessionId()} `;
    const theirs = `${visit}${userIdHash.slice(0, 16)}`;
    const kept = sessionStorage.getItem(VISIT_PERSON_KEY);
    if (kept?.startsWith(visit)) return kept !== theirs;
    sessionStorage.setItem(VISIT_PERSON_KEY, theirs);
  } catch {
    // No storage: the visit cannot be told apart, as before.
  }
  return false;
}

/** The signed-in person's requests go into a visit of their own. */
function claimVisit(): void {
  if (_active && _userIdHash && visitIsSomeoneElses(_userIdHash)) startAnew();
}

// Module-level for the same reason as onHide below: a re-init adds the same function once.
function onUserInput(): void {
  // Listeners outlive destroy; a later init without an idle timeout must not resume anything.
  if (_idleTimeoutMs === 0) return;
  _lastInputAt = Date.now();
  if (!_idleStopped || !_active || globalThis.document?.visibilityState === 'hidden') return;
  resumeSession();
}

function recordPageView(route: string): void {
  if (!_active) return;
  // A navigation after an idle stop belongs to the session it resumes (or starts).
  if (_idleStopped) {
    _lastInputAt = Date.now();
    resumeSession();
  }
  // pushState / popstate that keep the pathname (a sheet that pushes a
  // history entry for the back button, a query or #fragment change) are not
  // a new page: the server strips query and hash, so they were duplicate
  // views of the route being read, one POST each.
  if (route === _lastRoute) return;
  _lastRoute = route;
  _pageViewCount += 1;
  send(buildPayload('page_view', { route }));
}

/** One session_end per hidden period: a hide followed by pagehide is one exit. */
function sendSessionEnd(): void {
  if (_endSent || !_active) return;
  // An idle-stopped session already ended at its last heartbeat. A session_end now would
  // move last_seen_at to this moment and count the whole idle stretch as time on the page.
  if (_idleStopped) return;
  _endSent = true;
  send(buildPayload('session_end', { route: currentRoute() }));
  // The page is going away (or hidden): nothing to keep alive until it is back.
  clearHeartbeat();
}

/** Begin (or resume after a re-grant) sending: session_start plus heartbeats. */
function activate(): void {
  if (_active || !_initialized) return;
  _active = true;
  _lastInputAt = Date.now();
  _idleStopped = false;
  if (!_started) {
    _started = true;
    _pageViewCount = 1;
    _lastRoute = currentRoute();
    send(buildPayload('session_start', { route: _lastRoute, referrer: referrerOrigin() }));
  } else {
    scheduleHeartbeat();
  }
  // Someone may have signed in while nothing could be sent.
  claimVisit();
}

// Module-level so a destroy → re-init on the same page re-adds the SAME
// functions, which addEventListener ignores: one session_end per hide, not
// one per init. After destroy they stay attached but send() is a no-op.
function onHide(): void {
  if (document.visibilityState === 'hidden') {
    sendSessionEnd();
  } else if (_idleTimeoutMs === 0) {
    // Back from hidden: the next hide is a new exit, and the heartbeat resumes.
    _endSent = false;
    scheduleHeartbeat();
  } else {
    // Back from hidden: someone switched to the tab. The next hide is a new exit, and the
    // session carries on or starts anew by the same idle-timeout rule as an idle stop.
    _lastInputAt = Date.now();
    resumeSession();
  }
}

function onPagehide(): void {
  sendSessionEnd();
}

/**
 * Restored from the back/forward cache: the same session carries on, or, with an idle timeout
 * set, the same idle-timeout rule decides the session.
 */
function onPageshow(event: PageTransitionEvent): void {
  if (!event.persisted) return;
  if (_idleTimeoutMs === 0) {
    _endSent = false;
    scheduleHeartbeat();
    return;
  }
  _lastInputAt = Date.now();
  resumeSession();
}

/** Stop sending immediately (consent denied). Listeners stay but go quiet. */
function deactivate(): void {
  _active = false;
  clearHeartbeat();
}

// ─── Public API ──────────────────────────────────────────────────────────────

export interface SessionTrackerOptions {
  client: MushiApiClient;
  sdkVersion?: string;
  /** The raw per-project reporter token; the server stores only its sha256. */
  reporterToken?: string | null;
  /** @deprecated Renamed to `reporterToken` (it always carried the raw token, never a hash). */
  reporterTokenHash?: string | null;
  userIdHash?: string | null;
  /**
   * Install the built-in `history.pushState` / `popstate` patch that emits
   * `page_view` events. Default `true`. Pass `false` when the host already
   * owns a history patch and will call `trackPageView()` itself — stacking a
   * second wrapper on `history.pushState` is exactly how this tracker's page
   * views got overwritten and silently dropped in `@mushi-mushi/web`.
   */
  patchHistory?: boolean;
  /** Project the stored analytics consent is keyed on (the SDK passes its projectId). */
  projectId?: string;
  /** The SDK's `analytics` block: sessions pass the same gate as product events. */
  analytics?: MushiAnalyticsConfig;
  /**
   * Fields to add to each request, by kind, built when it is sent (so only requests that pass
   * the gate carry them). The web SDK adds its rage-click total here (`rage_clicks`); a
   * `session_start` call is the start of a new session, after an idle stop too.
   */
  payloadExtra?: (kind: MushiSessionEventPayload['kind']) => Partial<MushiSessionEventPayload> | undefined;
}

/**
 * Initialise the session tracker. Call once at SDK init for web environments.
 * Subsequent calls on the same page are no-ops (idempotent).
 *
 * Emits, once the analytics gate allows it: session_start, a heartbeat after
 * each minute without another request while the tab is visible (and, with
 * `analytics.idleTimeoutMs` set, someone used the page within it), one
 * session_end per hide (visibilitychange/pagehide), and page_view when a
 * history API navigation changes the pathname. Under `consent: 'required'`
 * nothing is sent until setConsent('granted').
 */
export function initSessionTracker(opts: SessionTrackerOptions): void {
  if (_initialized || typeof window === 'undefined') return;
  // Disabled, DNT / GPC or automation: stay fully inert for this page.
  if (analyticsBlockReason(opts.analytics) !== null) return;
  _initialized = true;

  _client = opts.client;
  _sdkVersion = opts.sdkVersion;
  _reporterToken = opts.reporterToken ?? opts.reporterTokenHash ?? null;
  _userIdHash = opts.userIdHash ?? null;
  _idleTimeoutMs = normalizeIdleTimeout(opts.analytics?.idleTimeoutMs);
  _extra = opts.payloadExtra;

  // session_end on visibility-change to hidden / pagehide
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onHide, { passive: true });
  }
  window.addEventListener('pagehide', onPagehide, { passive: true });
  window.addEventListener('pageshow', onPageshow, { passive: true });
  // Input only matters to the idle stop; without one, listen to nothing extra.
  if (_idleTimeoutMs > 0) {
    for (const type of INPUT_EVENTS) {
      window.addEventListener(type, onUserInput, { passive: true, capture: true });
    }
  }

  // page_view on History API navigation (SPA route changes) — unless the
  // host owns the history patch and reports page views via trackPageView().
  if (opts.patchHistory !== false) {
    patchHistoryForPageViews();
  }

  _unsubscribeConsent = onAnalyticsConsentChange((state) => {
    if (state === 'granted') activate();
    else deactivate();
  });
  if (resolveAnalyticsConsent(opts.projectId ?? '', opts.analytics) === 'granted') activate();
}

/**
 * Record a page view manually — call from framework router hooks where the
 * history patch may fire too early (e.g. React Router v7 loader transitions),
 * or from a host that initialised with `patchHistory: false`. A call whose
 * pathname matches the last page view is ignored: it is the same page.
 */
export function trackPageView(route?: string): void {
  if (!_initialized || !_client) return;
  recordPageView(route ?? currentRoute());
}

/**
 * Set the identity heartbeats carry: a SHA-256 hex of the host user id, never the raw id.
 * `undefined` keeps the user and changes only the reporter token.
 */
export function updateSessionIdentity(userIdHash: string | null | undefined, reporterToken?: string): void {
  // A new person on this browser: their session is not tied to the last one's reports.
  if (reporterToken) _reporterToken = reporterToken;
  if (userIdHash === undefined) return;
  // The server links a signed-in user on the first page_view after sign-in
  // (heartbeats never verify), so let the next navigation through even when
  // it keeps the pathname.
  if (userIdHash && userIdHash !== _userIdHash) _lastRoute = null;
  _userIdHash = userIdHash;
  // Another person than the one this visit is of: their pages are a visit of their own.
  claimVisit();
}

/** Tear down timers (e.g. in tests or SSR environments). */
export function destroySessionTracker(): void {
  deactivate();
  _unsubscribeConsent?.();
  _unsubscribeConsent = null;
  if (_initialized) {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('pagehide', onPagehide);
    window.removeEventListener('pageshow', onPageshow);
    for (const type of INPUT_EVENTS) window.removeEventListener(type, onUserInput, { capture: true });
  }
  _initialized = false;
  _started = false;
  _lastRoute = null;
  _endSent = false;
  _idleStopped = false;
  _lastInputAt = 0;
  _lastSentAt = 0;
  _idleTimeoutMs = 0;
  _extra = undefined;
  _client = null;
}

// ─── History patch (SPA page views) ─────────────────────────────────────────

let _historyPatched = false;

function patchHistoryForPageViews(): void {
  if (_historyPatched || typeof history === 'undefined') return;
  _historyPatched = true;

  // pushState navigation = new page view; replaceState = same page, skip.
  // Decided at wrap time: comparing against `history.pushState` inside the
  // wrapper never matches, because by then that property is the wrapper.
  const wrap = (original: History['pushState'] | History['replaceState'], countsAsPageView: boolean) =>
    function (this: History, ...args: Parameters<typeof original>) {
      const result = original.apply(this, args);
      if (countsAsPageView) recordPageView(currentRoute());
      return result;
    };

  history.pushState = wrap(history.pushState, true);
  history.replaceState = wrap(history.replaceState, false);

  // popstate (back/forward)
  window.addEventListener('popstate', () => {
    recordPageView(currentRoute());
  }, { passive: true });
}
