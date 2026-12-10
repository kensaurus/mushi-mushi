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
 *   - Rage clicks (when the host counts them, `analytics.rageCounts`) are a
 *     number per session held in memory: no element, text, address or
 *     position. session_start says 0 (this session counts them), and the
 *     running total rides on a heartbeat or session_end once it is above 0;
 *     no request is ever sent for a rage click.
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

/** Most rage clicks one session reports; the server's column has the same bound. */
const MAX_RAGE_CLICKS = 10_000;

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
/** Rage clicks in the current session; null when this page does not count them. */
let _rageClicks: number | null = null;
/** The total the last heartbeat or session_end carried. */
let _rageSent = 0;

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

function buildPayload(
  kind: MushiSessionEventPayload['kind'],
  extra?: Partial<MushiSessionEventPayload>,
): MushiSessionEventPayload {
  return {
    kind,
    session_id: getSessionId(),
    ts: now(),
    page_view_count: _pageViewCount,
    // Wire name kept for older servers; the value is the raw token (hashed server-side).
    reporter_token_hash: _reporterToken,
    user_id_hash: _userIdHash,
    user_agent: userAgent(),
    sdk_version: _sdkVersion,
    ...extra,
  };
}

/** A new session: its rage count starts at 0, and session_start says it counts them. */
function startPayload(extra: Partial<MushiSessionEventPayload>): MushiSessionEventPayload {
  if (_rageClicks !== null) {
    _rageClicks = 0;
    _rageSent = 0;
    return buildPayload('session_start', { ...extra, rage_clicks: 0 });
  }
  return buildPayload('session_start', extra);
}

/**
 * The running rage total for a heartbeat (only when it grew since it was last sent) or a
 * session_end (whenever above 0). A total, never a delta: the server keeps the latest, so a
 * second hide or a lost request cannot double-count.
 */
function rageTotal(always: boolean): Partial<MushiSessionEventPayload> {
  if (!_rageClicks || (!always && _rageClicks === _rageSent)) return {};
  _rageSent = _rageClicks;
  return { rage_clicks: _rageClicks };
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
    send(buildPayload('session_heartbeat', { route: currentRoute(), ...rageTotal(false) }));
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
  rotateSessionId();
  _pageViewCount = 1;
  _lastRoute = currentRoute();
  _endSent = false;
  send(startPayload({ route: _lastRoute }));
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
  send(buildPayload('session_end', { route: currentRoute(), ...rageTotal(true) }));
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
    send(startPayload({ route: _lastRoute, referrer: referrerOrigin() }));
  } else {
    scheduleHeartbeat();
  }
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
   * True when the host runs a rage-click detector that calls `noteRageClick()` (the web SDK
   * does, unless `analytics.rageCounts` is false). Only then does session_start say this
   * session counts rage clicks; without a detector a 0 would be a false zero.
   */
  countRageClicks?: boolean;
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
  _rageClicks = opts.countRageClicks === true && opts.analytics?.rageCounts !== false ? 0 : null;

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
 * Count one rage click in the current session (the host's detector calls it). In memory only:
 * the total goes out with the session's next heartbeat or session_end, never on its own.
 */
export function noteRageClick(): void {
  if (_rageClicks === null || !_active) return;
  _rageClicks = Math.min(MAX_RAGE_CLICKS, _rageClicks + 1);
}

/** Set the identity heartbeats carry: a SHA-256 hex of the host user id, never the raw id. */
export function updateSessionIdentity(userIdHash: string | null): void {
  // The server links a signed-in user on the first page_view after sign-in
  // (heartbeats never verify), so let the next navigation through even when
  // it keeps the pathname.
  if (userIdHash && userIdHash !== _userIdHash) _lastRoute = null;
  _userIdHash = userIdHash;
}

/** Tear down timers (e.g. in tests or SSR environments). */
export function destroySessionTracker(): void {
  deactivate();
  _unsubscribeConsent?.();
  _unsubscribeConsent = null;
  _initialized = false;
  _started = false;
  _lastRoute = null;
  _endSent = false;
  _idleStopped = false;
  _lastInputAt = 0;
  _lastSentAt = 0;
  _idleTimeoutMs = 0;
  _rageClicks = null;
  _rageSent = 0;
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
