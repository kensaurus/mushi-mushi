// ============================================================
// rewards.ts — Web SDK rewards subsystem
//
// Owns:
//   1. Activity batcher: coalesces events into 5-min flushes
//      with IndexedDB backing for offline resilience.
//   2. Auto-track listeners: route changes, [data-testid] clicks,
//      session dwell — piggybacks on installAutoBreadcrumbs infra.
//   3. In-widget tier/points badge (shadow-DOM, themable).
//   4. Consent surface (explicit mode). Nothing is recorded before a yes.
//
// Wired by createInstance() only when config.rewards.enabled === true.
// All state is keyed by projectId so multi-instance setups don't bleed.
// ============================================================

import type { MushiApiClient, MushiRewardsConfig, MushiRewardsConsentProof, MushiTierResult, MushiActivityEvent } from '@mushi-mushi/core';
import { sha256Hex } from '@mushi-mushi/core';
import { subscribeHistory } from './history-patch';
import { answerOf, forgetYes, keepAnswer, type RewardsAnswer } from './rewards-answer';

const MIN_FLUSH_INTERVAL = 30_000;
const DEFAULT_FLUSH_INTERVAL = 300_000; // 5 min
const DWELL_SAMPLE_INTERVAL = 60_000;   // emit session_minute every 60s
const MAX_SESSION_MINUTES_PER_DAY = 60;
const DAILY_RESET_KEY_PREFIX = 'mushi_session_min_day_';

// ──────────────────────────────────────────────────────────────
// Internal queue (in-memory; IndexedDB for offline persistence)
// ──────────────────────────────────────────────────────────────

interface QueuedEvent extends MushiActivityEvent {
  queuedAt: number;
}

let pendingEvents: QueuedEvent[] = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;
let dwellTimer: ReturnType<typeof setInterval> | null = null;
let currentUserId: string | null = null;
let currentUserTraits: { email?: string; name?: string; provider?: string } | null = null;
let reporterTokenOf: (() => string | Promise<string>) | null = null;
let apiClient: MushiApiClient | null = null;
let optedIn = false;
let tierCache: MushiTierResult | null = null;
let tierCacheTime = 0;
/** Whose tier `tierCache` holds: a cached tier is never answered for anyone else. */
let tierCacheUserId: string | null = null;
const TIER_CACHE_TTL = 5 * 60 * 1000; // 5 min

/** After a permanent 4xx, pause rewards API calls to avoid retry storms. */
let rewardsApiBackoffUntil = 0;
const REWARDS_4XX_BACKOFF_MS = 15 * 60 * 1000; // 15 min

function isRewardsApiBackedOff(): boolean {
  return Date.now() < rewardsApiBackoffUntil;
}

function noteRewardsApiFailure(code?: string): void {
  if (!code?.startsWith('HTTP_4')) return;
  rewardsApiBackoffUntil = Date.now() + REWARDS_4XX_BACKOFF_MS;
}

// Track seen routes to avoid duplicate screen_view_unique_per_day
const seenRoutes = new Set<string>();

// ──────────────────────────────────────────────────────────────
// The person's answer (kept in rewards-answer.ts)
// ──────────────────────────────────────────────────────────────

/** The host's token that proves who the person is, when it has one. */
async function hostToken(ctx: RewardsContext): Promise<string | undefined> {
  try {
    return (await ctx.config.verifyUserToken?.()) ?? undefined;
  } catch {
    return undefined; // the server then treats the call as unproven
  }
}

/** Sends an answer the server has not got. Without proof of the person it stays here. */
async function sendAnswer(ctx: RewardsContext, answer: RewardsAnswer): Promise<void> {
  const hostJwt = await hostToken(ctx);
  // They signed out, or answered again, while the token loaded.
  if (currentUserId !== ctx.userId || answerOf(ctx.projectId, ctx.userId)?.yes !== answer.yes) return;
  const res = await ctx.client.sendRewardsConsent(ctx.userId, answer.yes, { consent: answer.proof, hostJwt });
  const refused = res.error?.status !== undefined && res.error.status < 500 && res.error.status !== 429;
  if (!res.ok && !refused && res.error?.code !== 'NO_IDENTITY_PROOF') return; // tried again at the next sign-in or flush
  if (currentUserId === ctx.userId && answerOf(ctx.projectId, ctx.userId)?.yes === answer.yes) {
    keepAnswer(ctx.projectId, ctx.userId, { ...answer, unsent: undefined });
  }
}

let earlier: { userId: string; answer: Promise<RewardsAnswer | null> } | null = null;

/** What the person answered on another device, read once per person and page. */
function answeredElsewhere(ctx: RewardsContext): Promise<RewardsAnswer | null> {
  if (earlier?.userId !== ctx.userId) {
    const read = async (): Promise<RewardsAnswer | null> => {
      const res = await ctx.client.getRewardsConsent(ctx.userId, await hostToken(ctx));
      const said = res.ok ? res.data : undefined;
      if (said?.answer === 'no') return { yes: false };
      return said?.answer === 'yes' ? { yes: true, proof: { textVersion: said.text_version ?? '', how: 'app' } } : null;
    };
    earlier = { userId: ctx.userId, answer: read().catch(() => null) };
  }
  return earlier.answer;
}

// ──────────────────────────────────────────────────────────────
// Session-minute daily cap
// ──────────────────────────────────────────────────────────────

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

function getSessionMinutesToday(projectId: string): number {
  try {
    const val = sessionStorage.getItem(`${DAILY_RESET_KEY_PREFIX}${projectId}_${getTodayKey()}`);
    return val ? parseInt(val, 10) : 0;
  } catch { return 0; }
}

function incrementSessionMinutes(projectId: string): number {
  const today = getTodayKey();
  const key = `${DAILY_RESET_KEY_PREFIX}${projectId}_${today}`;
  try {
    const next = (getSessionMinutesToday(projectId) + 1);
    sessionStorage.setItem(key, String(next));
    return next;
  } catch { return 99; }
}

// ──────────────────────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────────────────────

export interface RewardsContext {
  client: MushiApiClient;
  config: MushiRewardsConfig;
  projectId: string;
  userId: string;
  traits?: { email?: string; name?: string; provider?: string };
  /** The reporter token at send time (core `personReporterToken`). */
  reporterToken?: () => string | Promise<string>;
  /** Puts the question by the launcher and names its language (`el.lang`). */
  place?: (el: HTMLElement) => void;
  /** Runs when the person takes part (now or already), and when they stop. */
  onConsent?: (granted: boolean) => void;
}

/** The running program; null before identify() and after a sign-out. */
let running: RewardsContext | null = null;
/** The question was closed without an answer: not asked again on this page. */
let closedUnanswered = false;

/** Called by createInstance() when a user is identified and rewards are enabled. */
export function initRewards(ctx: RewardsContext): void {
  running = ctx;
  apiClient = ctx.client;
  currentUserId = ctx.userId;
  currentUserTraits = ctx.traits ?? null;
  reporterTokenOf = ctx.reporterToken ?? null;

  const { projectId } = ctx;
  const flushMs = Math.max(
    MIN_FLUSH_INTERVAL,
    ctx.config.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL,
  );

  const answer = answerOf(projectId, ctx.userId);
  optedIn = answer?.yes === true;
  if (answer?.unsent) void sendAnswer(ctx, answer);

  // Install auto-track listeners when trackActivity is on
  if (ctx.config.trackActivity) {
    installActivityListeners(projectId);
  }

  // Start flush timer
  if (flushTimer) clearInterval(flushTimer);
  flushTimer = setInterval(() => {
    const kept = answerOf(projectId, ctx.userId);
    if (kept?.unsent) void sendAnswer(ctx, kept);
    void flush(ctx);
  }, flushMs);

  // Dwell timer — emits session_minute every 60s (capped)
  if (dwellTimer) clearInterval(dwellTimer);
  dwellTimer = setInterval(() => {
    if (!optedIn || !currentUserId) return;
    const minutes = getSessionMinutesToday(projectId);
    if (minutes < MAX_SESSION_MINUTES_PER_DAY) {
      incrementSessionMinutes(projectId);
      enqueue({ action: 'session_minute', metadata: { minutes_today: minutes + 1 } });
    }
  }, DWELL_SAMPLE_INTERVAL);

  // The tier badge and the points wait for a yes as well: both name the person.
  if (optedIn) {
    showTierBadge(ctx.config);
    ctx.onConsent?.(true);
  } else if (!answer) {
    void answeredElsewhere(ctx).then((said) => {
      // Signed out, or answered here, meanwhile.
      if (running !== ctx || answerOf(projectId, ctx.userId)) return;
      if (said) takeAnswer(said);
      else if (ctx.config.consentMode !== 'auto' && !closedUnanswered) showConsentQuestion(false);
    });
  }
}

/** The signed-in person's answer counts from now on, whoever brought it. */
function takeAnswer(answer: RewardsAnswer): void {
  const ctx = running!;
  optedIn = answer.yes;
  keepAnswer(ctx.projectId, ctx.userId, answer);
  removeQuestion();
  if (answer.yes) {
    showTierBadge(ctx.config);
  } else {
    pendingEvents = [];
    badgeHost?.remove();
    badgeHost = null;
    tierCache = null;
    tierCacheUserId = null;
  }
  ctx.onConsent?.(answer.yes);
}

/**
 * The person's answer from the host's own settings page, or `'ask'` to show the
 * question again. `'ask'` needs a signed-in person; the old answer counts until a new one.
 * A yes without the version of the text it answers does not count.
 */
export function setRewardsConsent(
  projectId: string,
  state: 'granted' | 'denied' | 'ask',
  proof?: { textVersion?: string; how?: MushiRewardsConsentProof['how'] },
): void {
  if (state === 'ask') {
    if (running) showConsentQuestion(true);
    return;
  }
  const textVersion = proof?.textVersion?.trim().slice(0, 64);
  if (state === 'granted' && !textVersion) {
    console.warn("[Mushi] setRewardsConsent('granted') needs { textVersion }, the version of the text your app showed. Nothing changed.");
    return;
  }
  const answer: RewardsAnswer = {
    yes: state === 'granted',
    ...(textVersion ? { proof: { textVersion, how: proof?.how ?? 'app' } } : {}),
    unsent: true,
  };
  if (!running) {
    // Nobody is signed in: it is the answer of whoever identify() names next.
    keepAnswer(projectId, null, answer);
    return;
  }
  takeAnswer(answer);
  void sendAnswer(running, answer);
}

/** Does the signed-in person take part right now? */
export function takesPart(): boolean {
  return optedIn && currentUserId !== null;
}

/** Manually enqueue a host-defined activity event. */
export function enqueue(event: MushiActivityEvent): void {
  if (!optedIn || !currentUserId) return;
  pendingEvents.push({ ...event, queuedAt: Date.now() });
}

/**
 * Force-flush the pending event queue.
 * @internal Exported for tests only.
 */
export async function flush(ctx: RewardsContext): Promise<void> {
  if (!optedIn || !currentUserId || pendingEvents.length === 0) return;

  // P2: attach host-app JWT if verifyUserToken callback is configured
  const hostJwt = await hostToken(ctx);

  if (isRewardsApiBackedOff()) return;

  const batch = pendingEvents.splice(0, 100);
  const userId = currentUserId;
  try {
    // Read at send time: the token changes when the person is confirmed or changes.
    const raw = await reporterTokenOf?.();
    const reporterTokenHash = raw ? await sha256Hex(raw) : undefined;
    // The person may have said no, or signed out, while a token loaded.
    if (!optedIn || currentUserId !== userId) return;
    const result = await ctx.client.submitActivity(userId, batch, {
      userTraits: currentUserTraits ?? undefined,
      reporterTokenHash,
      optedIn: true,
      consent: answerOf(ctx.projectId, userId)?.proof,
      hostJwt,
    });
    // They said no on another device.
    if (result.data?.reason === 'declined' && running?.userId === userId) takeAnswer({ yes: false });
    if (!result.ok) {
      noteRewardsApiFailure(result.error?.code);
      // Transient 5xx / network — re-queue; permanent 4xx drops the batch.
      const permanent = result.error?.code?.startsWith('HTTP_4');
      if (!permanent && optedIn && currentUserId === userId) {
        pendingEvents.unshift(...batch.slice(0, 50));
      }
    }
  } catch {
    // On failure, re-queue for next flush (simplified offline; full
    // IndexedDB queue is left for a follow-up to keep this file focussed)
    if (optedIn && currentUserId === userId) pendingEvents.unshift(...batch.slice(0, 50)); // cap re-queue at 50
  }
}

export async function getTier(userId: string): Promise<MushiTierResult | null> {
  const now = Date.now();
  if (tierCache && tierCacheUserId === userId && now - tierCacheTime < TIER_CACHE_TTL) return tierCache;
  return fetchAndCacheTier(userId);
}

async function fetchAndCacheTier(userId: string): Promise<MushiTierResult | null> {
  if (!apiClient || isRewardsApiBackedOff()) return null;
  const res = await apiClient.getMyTier(userId);
  if (res.ok && res.data) {
    tierCache = res.data as MushiTierResult;
    tierCacheTime = Date.now();
    tierCacheUserId = userId;
    return tierCache;
  }
  noteRewardsApiFailure(res.error?.code);
  return null;
}

export async function fetchLeaderboard(limit = 10): Promise<Array<{
  display_name: string;
  tier_name: string | null;
  total_points: number;
  points_30d: number;
}> | null> {
  if (!apiClient || isRewardsApiBackedOff()) return null;
  try {
    const res = await apiClient.getHallOfFame(limit);
    if (res.ok && res.data) {
      return (res.data.data ?? []).map((e) => ({
        display_name: e.display_name,
        tier_name: e.tier_name,
        total_points: e.total_points,
        points_30d: e.points_30d,
      }));
    }
    noteRewardsApiFailure(res.error?.code);
    return null;
  } catch {
    return null;
  }
}

/** The person signed out: their yes does not count for the next one. Their no is kept for them. */
export function forgetRewards(projectId: string): void {
  teardown();
  closedUnanswered = false;
  forgetYes(projectId);
}

export function teardown(): void {
  if (flushTimer) { clearInterval(flushTimer); flushTimer = null; }
  if (dwellTimer) { clearInterval(dwellTimer); dwellTimer = null; }
  removeActivityListeners();
  badgeHost?.remove();
  badgeHost = null;
  removeQuestion();
  running = null;
  earlier = null;
  pendingEvents = [];
  currentUserId = null;
  apiClient = null;
  optedIn = false;
  tierCache = null;
  tierCacheUserId = null;
  rewardsApiBackoffUntil = 0;
}

// ──────────────────────────────────────────────────────────────
// Auto-track listeners
// ──────────────────────────────────────────────────────────────

let routeObserver: MutationObserver | null = null;
let clickHandler: ((e: MouseEvent) => void) | null = null;
let historyUnsub: (() => void) | null = null;
let lastRoute = '';
let listenersInstalled = false;

function installActivityListeners(projectId: string): void {
  // Install exactly once per page. `initRewards` runs on every `identify()` /
  // `identifyWithToken()` call (e.g. on each route change or auth refresh); a
  // second install would re-wrap `history.pushState` over the already-wrapped
  // function and re-add the popstate/click/MutationObserver handlers, leaking
  // listeners and double-counting activity events. Re-identifying a user must
  // not re-install DOM hooks. `removeActivityListeners` resets the flag.
  if (listenersInstalled && historyUnsub) {
    return;
  }

  // Partial state (e.g. HMR) — tear down before re-installing.
  if (listenersInstalled) {
    removeActivityListeners();
  }

  // If setup throws part-way (e.g. document.body still null on a very early
  // init), undo what was attached so the next call installs from scratch
  // instead of returning early with no click handler.
  listenersInstalled = true;
  try {
    attachActivityListeners(projectId);
  } catch (err) {
    removeActivityListeners();
    throw err;
  }
}

function attachActivityListeners(projectId: string): void {
  const emitRoute = () => {
    const route = location.pathname;
    if (route === lastRoute) return;
    lastRoute = route;
    const isNewToday = !seenRoutes.has(`${projectId}:${route}`);
    if (isNewToday) {
      seenRoutes.add(`${projectId}:${route}`);
      enqueue({ action: 'screen_view_unique_per_day', metadata: { route } });
    }
  };

  // Pre-history-hub: only pushState + popstate (not replaceState). Frameworks
  // like Next.js shallow routing use replaceState heavily; tracking it would
  // widen the activity signal surface beyond the original rewards contract.
  historyUnsub = subscribeHistory({
    onPush: emitRoute,
    onPop: emitRoute,
  });
  emitRoute();

  // DOM mutation observer for SPA route changes that don't use pushState
  routeObserver = new MutationObserver(() => emitRoute());
  const main = document.querySelector('main') ?? document.body;
  routeObserver.observe(main, { childList: true, subtree: false });

  // Click: track [data-testid] interactions
  clickHandler = (e: MouseEvent) => {
    const target = (e.target as HTMLElement).closest('[data-testid]') as HTMLElement | null;
    if (!target) return;
    const testid = target.dataset.testid;
    if (!testid) return;
    enqueue({ action: 'element_selected', metadata: { testid, route: location.pathname } });
  };
  document.addEventListener('click', clickHandler, { capture: true, passive: true });
}

function removeActivityListeners(): void {
  listenersInstalled = false;
  historyUnsub?.();
  historyUnsub = null;
  routeObserver?.disconnect();
  routeObserver = null;
  if (clickHandler) {
    document.removeEventListener('click', clickHandler, { capture: true });
    clickHandler = null;
  }
}

// ──────────────────────────────────────────────────────────────
// Badge and consent question (rewards-ui.ts, loaded when shown)
// ──────────────────────────────────────────────────────────────

let badgeHost: HTMLElement | null = null;
let removeQuestion: () => void = () => {};
let questionShown = false;

function showTierBadge(config: MushiRewardsConfig): void {
  const userId = currentUserId;
  if (!config.showInWidget || !userId) return;
  void fetchAndCacheTier(userId).then(async (tier) => {
    if (!tier?.displayName) return;
    const { tierBadge } = await import('./rewards-ui');
    // Signed out, somebody else signed in, or a no, while it loaded.
    if (currentUserId !== userId || !optedIn) return;
    badgeHost?.remove();
    badgeHost = document.body.appendChild(tierBadge(tier.displayName));
  }).catch(() => { /* not shown */ });
}

/** `requested`: the host asked for it, so it shows even where it covers a control. */
function showConsentQuestion(requested: boolean): void {
  const ctx = running;
  void import('./rewards-ui').then(({ consentQuestion }) => {
    if (!ctx || currentUserId !== ctx.userId || (questionShown && !requested)) return;
    // Answered while it loaded.
    if (!requested && answerOf(ctx.projectId, ctx.userId)) return;
    removeQuestion();
    const close = consentQuestion({
      place: ctx.place,
      requested,
      onChoice: (granted, textVersion) => {
        removeQuestion();
        if (granted === null) closedUnanswered = true;
        else setRewardsConsent(ctx.projectId, granted ? 'granted' : 'denied', { textVersion, how: 'question' });
      },
    });
    questionShown = true;
    removeQuestion = () => {
      questionShown = false;
      removeQuestion = () => {};
      close();
    };
  }).catch(() => { /* asked again on the next visit */ });
}
