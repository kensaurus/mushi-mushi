import { compressScreenshotDataUrl } from './capture/compress-screenshot';
import type { NotSentKind, WidgetSubmitOutcome } from './widget-helpers';
import { isNotSentOutcome, shouldShowSdkFreshness } from './widget-helpers';
import {
  type MushiConfig,
  type MushiInitConfig,
  type MushiReport,
  type MushiReportCategory,
  type MushiRuntimeSdkConfig,
  type MushiSdkVersionInfo,
  type MushiEventType,
  type MushiEventHandler,
  type MushiSDKInstance,
  type MushiDiagnosticsResult,
  type MushiReporterReport,
  type MushiReporterComment,
  type MushiHallOfFameEntry,
  type MushiTesterReputation,
  type MushiPageContext,
  DEFAULT_API_ENDPOINT,
  MUSHI_INTERNAL_INIT_MARKER,
  createApiClient,
  createPreFilter,
  claimReporterToken,
  endReporterRun,
  createOfflineQueue,
  captureEnvironment,
  getReporterToken,
  onReporterTokenDropped,
  personReporterToken,
  reporterConfirmed,
  reporterSettled,
  resetReporterToken,
  unconfirmReporter,
  getDeviceFingerprintHash,
  getSessionId,
  createRateLimiter,
  createPiiScrubber,
  createLogger,
  noopLogger,
  createBreadcrumbBuffer,
  type BreadcrumbBuffer,
  normaliseThrown,
  newUuid,
  resolveEnvConfig,
  diagnoseEnvConfig,
  parseIdentityToken,
  expandPreset,
  validateConfig,
  shouldDropCapturedError,
  markPageUnloading,
  flushLastOutboundOnUnload,
  type MushiReportFeeling,
  dntActive,
  resolveAnalyticsConsent,
} from '@mushi-mushi/core';
// Its own entry: the core bundle has a size limit, and apps without a provider skip it.
import { collectDiagnostics, type MushiDiagnosticsProvider } from '@mushi-mushi/core/diagnostics';

import { MushiWidget } from './widget';
import { createKeptDraft } from './kept-draft';
import { getLocale } from './i18n';
import { answerToastAt, deviceHasReports, markDeviceHasReports, recordAnswerSeen, recordToastShown, toastAllowed } from './reporter-inbox';
import { reporterChannels, createReporterUpdateHub, subscribeBrowserPush } from '@mushi-mushi/core/reporter-channels';
import { reporterToastNews } from '@mushi-mushi/core/reporter-ui';
import { mergeRuntimeConfig } from './runtime-merge';
import { exposeMarketingRecorder } from './marketing-recorder';
import {
  initRewards,
  forgetRewards,
  setRewardsConsent,
  takesPart,
  teardown as teardownRewards,
  enqueue as enqueueActivity,
  getTier as getRewardsTier,
  fetchLeaderboard,
  type RewardsContext,
} from './rewards';
import { noWithReport } from './rewards-answer';
import {
  createConsoleCapture,
  createNetworkCapture,
  createScreenshotCapture,
  createPerformanceCapture,
  visitVitals,
  createElementSelector,
  publicText,
  createTimelineCapture,
  createDiscoveryCapture,
  type DiscoveryCapture,
} from './capture';
import { createReplayCapture, type ReplayCapture } from './capture/replay';
import type { ScreenshotFailureReason } from './capture/screenshot';
import { privateSelector as privateAreasOf } from './capture/private';
import { tabShareMaskSelectors } from './capture/mask-inputs';
// Rare paths load on demand (code-split in the ESM build): markup and tab
// share only cost bytes for reporters who use them. Compression stays static —
// it runs at submit, where an offline chunk fetch would drop the screenshot.
import type { AnnotationSession, AnnotationTool } from './capture/screenshot-annotation';
import { captureSentryContext, tagSentryScope } from './sentry';
import { installRageClickDetector, scriptUrlFromStack, setupProactiveTriggers, type ProactiveTriggerCleanup } from './proactive-triggers';
import { createProactiveManager, type ProactiveManager } from './proactive-manager';
import { readCaptureMode } from './capture-mode';
import { clicksOfEarlierPages, createRageCounter, keepClicks } from './rage-count';
import { MUSHI_SDK_PACKAGE, MUSHI_SDK_VERSION } from './version';
import { clearWidgetPause, pausedForVersion, readWidgetPause, writeWidgetPause } from './widget-pause';
import { subscribeHistory, uninstallHistoryPatchForce } from './history-patch';
import {
  initSessionTracker,
  onAnalyticsConsentChange,
  updateSessionIdentity,
  destroySessionTracker,
  trackPageView,
  initEventTracker,
  trackEvent,
  setEventConsent,
  updateEventIdentity,
  destroyEventTracker,
  getEventAnonymousId,
  flushEvents,
  sha256Hex,
} from '@mushi-mushi/core';

/** A report the offline queue could not keep (it could not be encrypted, or there is no room). */
const NOT_SAVED = { code: 'NOT_SAVED', message: 'The report could not be kept to send later.' };

/**
 * Resolve `reports.app_version` from SDK config and captured environment.
 * @internal Exported for tests only.
 */
export function resolveReportAppVersion(
  config: MushiConfig,
  environment?: { buildId?: string },
): string | undefined {
  if (config.appVersion) return config.appVersion;
  const vercelId = config.integrations?.vercel?.analyticsId;
  if (vercelId) return vercelId;
  return environment?.buildId;
}

let instance: MushiSDKInstance | null = null;

export class Mushi {
  private constructor() {}

  static init(config: MushiInitConfig = {}): MushiSDKInstance {
    if (instance) {
      createLogger({ scope: 'mushi', level: 'warn', format: 'pretty' })
        .warn('Already initialized — call destroy() first to reinitialize');
      return instance;
    }

    // SSR / non-DOM guard. Importing and calling init() on the server
    // (Next.js / Remix / Nuxt server components, plain Node SSR) must never
    // crash: the widget constructs DOM nodes (document.createElement,
    // attachShadow) that don't exist server-side. Return a no-op instance with
    // the full API surface; the real widget initialises on the client where
    // `document` exists. Without this, a single accidental server-side init
    // (or a "use client" boundary that still evaluates on the server) throws
    // and takes down the host page.
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return createNoopInstance();
    }

    // Merge env-var defaults under any explicit config so developers can
    // use zero-config mode: <MushiProvider> with no props reads from
    // NEXT_PUBLIC_MUSHI_* / VITE_MUSHI_* / MUSHI_* automatically.
    const resolved: MushiInitConfig = { ...resolveEnvConfig(), ...config };

    if (!resolved.projectId || !resolved.apiKey) {
      // Diagnose WHY env resolution failed (wrong prefix, var not exposed to
      // the client bundle) instead of a generic "is required" — a
      // mis-prefixed variable otherwise looks identical to no variable at all.
      const diagnostics = diagnoseEnvConfig();
      throw new Error(
        diagnostics.message ??
          '[mushi] projectId and apiKey are required — set NEXT_PUBLIC_MUSHI_* / VITE_MUSHI_* / MUSHI_* or pass them explicitly',
      );
    }

    if (resolved.enabled === false) {
      return createNoopInstance();
    }

    // ADR 0122: the app's owner (or the Mushi operator) turned the widget off
    // and this device saw it in the last 24 h. Mount nothing; re-read the
    // config so a lifted pause mounts on the next page load.
    if (shouldUseRuntimeConfig(resolved as MushiConfig) && readWidgetPause(resolved.projectId)) {
      recheckWidgetPause(resolved as MushiConfig);
      return createNoopInstance();
    }

    // Both credentials were checked above.
    instance = createInstance(resolved as MushiConfig);
    return instance;
  }

  static getInstance(): MushiSDKInstance | null {
    return instance;
  }

  static destroy(): void {
    instance?.destroy();
    instance = null;
  }

  static diagnose(): Promise<MushiDiagnosticsResult> {
    return instance?.diagnose() ?? diagnoseWithoutInstance();
  }
}

function createInstance(config: MushiConfig): MushiSDKInstance {
  validateConfig(config);
  const bootstrapConfig = expandPreset(config);
  const projectId = bootstrapConfig.projectId;
  /** Every person-scoped call: waits for a sign-in being checked, so it never reads the last person's token. */
  const reporterTokenForProject = () => personReporterToken(projectId);
  let activeConfig: MushiConfig = bootstrapConfig;
  const log = (config.debug ?? false)
    ? createLogger({ scope: 'mushi', level: 'debug', format: 'pretty' })
    : noopLogger;

  // Signed end-user identity JWT (set via identifyWithToken); forwarded on the
  // X-Mushi-User-Token header and verified server-side. Null when anonymous.
  let userToken: string | null = null;
  // Latest page-context snapshot published by the host (assistant + reports).
  let currentPageContext: MushiPageContext | null = null;

  // "Count visits" was off at the last visit: count nothing until a fresh config says it is on.
  const countingWasOff = shouldUseRuntimeConfig(bootstrapConfig)
    && readCachedRuntimeConfig(bootstrapConfig.projectId)?.countVisits === false;

  const apiClient = createApiClient({
    projectId: bootstrapConfig.projectId,
    apiKey: bootstrapConfig.apiKey,
    ...(countingWasOff ? { countVisits: false } : {}),
    ...(bootstrapConfig.apiEndpoint ? { apiEndpoint: bootstrapConfig.apiEndpoint } : {}),
    ...(typeof bootstrapConfig.timeout === 'number' ? { timeout: bootstrapConfig.timeout } : {}),
    ...(typeof bootstrapConfig.maxRetries === 'number' ? { maxRetries: bootstrapConfig.maxRetries } : {}),
    ...(bootstrapConfig.circuitBreaker ? { circuitBreaker: bootstrapConfig.circuitBreaker } : {}),
    ...(bootstrapConfig.tunnel ? { tunnel: bootstrapConfig.tunnel } : {}),
    getUserToken: () => userToken,
    getUserId: () => userInfo?.id,
    sdkPackage: MUSHI_SDK_PACKAGE,
    sdkVersion: MUSHI_SDK_VERSION,
  });

  // Mushi's own screenshot of this page (Screens): the sheet never opens or shows. Read once,
  // before sessions start: a capture page runs no rage-click detector (below), so its session
  // must not say it counts rage clicks.
  const captureMode = readCaptureMode();
  // Rage clicks per session (analytics.rageCounts, default on; rage-count.ts): a count only,
  // sent with the session's own requests. The detector runs even when the rage-click prompt is
  // off, so the count does not depend on the prompt or on its fatigue rules.
  const rageCount = bootstrapConfig.analytics?.rageCounts !== false
    && bootstrapConfig.trackSessions !== false
    && !captureMode
    && typeof document !== 'undefined'
    ? createRageCounter()
    : null;
  let rageClickCounter: (() => void) | null = null;
  // Consent denied mid-page: count nothing until it is granted again.
  const unsubRageConsent = rageCount ? onAnalyticsConsentChange((state) => rageCount.pause(state !== 'granted')) : null;

  // Session tracking — opt-out via trackSessions:false in MushiConfig. It
  // passes the same analytics gate as Mushi.track() (enabled, DNT / GPC,
  // bots, consent), so under consent:'required' nothing is sent until
  // setConsent('granted'), whichever tracker initialises first.
  let unsubPageViewHistory: (() => void) | null = null;
  let sessionTrackingStarted = false;
  let anySession = false;
  let pageVitals = false;
  function startSessionTracking() {
    if (sessionTrackingStarted) return;
    sessionTrackingStarted = true;
    // Page vitals ride on the same requests as the rage count, only on the page a session began
    // with: a later page load, or a session started after an idle stop, would write its own
    // numbers over them.
    // patchHistory: false — this package owns the history patch (history-patch.ts):
    // installAutoBreadcrumbs() captures History.prototype.pushState (the
    // native) and assigns its own wrapper to history.pushState, which
    // silently discarded core's page-view wrapper — so no SPA page view
    // was ever recorded from this SDK. Report views through the shared
    // patch instead of stacking a second wrapper.
    initSessionTracker({
      client: apiClient,
      sdkVersion: MUSHI_SDK_VERSION,
      reporterToken: getReporterToken(bootstrapConfig.projectId) ?? null,
      projectId: bootstrapConfig.projectId,
      analytics: bootstrapConfig.analytics,
      payloadExtra(kind) {
        const rage = rageCount?.extra(kind);
        if (kind === 'session_start') {
          const earlier = clicksOfEarlierPages();
          pageVitals = !anySession && earlier === null;
          anySession = true;
          keepClicks(rage?.rage_clicks ?? earlier ?? 0);
        }
        return {
          ...rage,
          ...(pageVitals && (kind === 'session_heartbeat' || kind === 'session_end') && perfCap ? visitVitals(perfCap.getMetrics()) : {}),
        };
      },
      patchHistory: false,
    });
    try {
      unsubPageViewHistory = subscribeHistory({
        onPush: () => trackPageView(),
        onPop: () => trackPageView(),
      });
    } catch {
      // History API unavailable (sandboxed iframe) — heartbeats still flow.
    }
  }
  // `trackSessions: 'on-demand'` (Journey optimizer, ADR 0058): nothing is
  // sent unless this tab opted in (?mushi_journeys=1) or the console's
  // recording window, read from the runtime config below, samples this device.
  // The deciding code is its own chunk, loaded only in that mode, so apps on
  // the default pay no bytes for it (core bundle budget, 2026-11-13).
  const trackSessionsMode = bootstrapConfig.trackSessions;
  const journeyRecording = trackSessionsMode === 'on-demand' ? import('./journey-recording') : null;
  const journeyTabOptIn = journeyRecording?.then((m) => m.readTabOptIn(bootstrapConfig.projectId));
  function maybeStartSessionTracking(recording?: MushiRuntimeSdkConfig['journeys'] | null) {
    if (sessionTrackingStarted || trackSessionsMode === false) return;
    if (!journeyRecording) {
      startSessionTracking();
      return;
    }
    void Promise.all([journeyRecording, journeyTabOptIn])
      .then(([m, tabOptIn]) => {
        if (sessionTrackingStarted) return;
        const record = m.journeyRecordingDecision({
          mode: trackSessionsMode,
          tabOptIn: tabOptIn === true,
          window: recording,
          draw: recording ? m.deviceDraw(bootstrapConfig.projectId) : 1,
          now: Date.now(),
        });
        if (record) startSessionTracking();
      })
      .catch(() => {
        // The chunk failed to load: on-demand stays off, which is its default.
      });
  }
  if (!countingWasOff) maybeStartSessionTracking(null);

  const preFilter = createPreFilter(bootstrapConfig.preFilter);
  const offlineQueue = createOfflineQueue(bootstrapConfig.offline, bootstrapConfig.projectId);
  const rateLimiter = createRateLimiter({ maxBurst: 10, refillRate: 1, refillIntervalMs: 5_000 });
  const piiScrubber = createPiiScrubber();

  // Product analytics (Mushi.track()) — keyed on the tracker's own random
  // per-project id, not the reporter token (a credential for the end user's
  // report threads). DNT/GPC and consent are handled inside the tracker.
  // Opt-out via analytics.enabled:false. Reserved UTM/referrer props are
  // attached by the tracker's caller (landing/docs) via trackEvent opts.
  initEventTracker({
    client: apiClient,
    projectId: bootstrapConfig.projectId,
    sdkVersion: MUSHI_SDK_VERSION,
    config: bootstrapConfig.analytics,
    scrub: (s) => piiScrubber.scrub(s),
    getSessionId,
  });

  // Apply the same scrubber that runs over `description` to the
  // observability surfaces (breadcrumbs, tags, sentry context) right
  // before they leave the SDK. The buffer/sentry layers are kept
  // pristine so `getBreadcrumbs()` returns the host's own values; this
  // pass only mutates the snapshot that goes on the wire.
  function scrubBreadcrumbsForWire<T extends { message?: string; data?: Record<string, unknown> }>(
    crumbs: T[],
  ): T[] {
    return crumbs.map((c) => {
      const next: T = { ...c };
      if (typeof c.message === 'string') {
        next.message = piiScrubber.scrub(c.message);
      }
      if (c.data && typeof c.data === 'object') next.data = scrubTagsForWire(c.data);
      return next;
    });
  }
  /**
   * Console entries were previously the one observability surface that
   * reached the wire unscrubbed — `console.log(jwt)` during dev shipped the
   * token verbatim inside a bug report. Same wire-only policy as breadcrumbs:
   * the in-memory buffer keeps the host's raw values.
   */
  function scrubConsoleForWire<T extends { message: string; stack?: string }>(
    logs: T[] | undefined,
  ): T[] | undefined {
    if (!logs) return logs;
    return logs.map((entry) => ({
      ...entry,
      message: piiScrubber.scrub(entry.message),
      ...(entry.stack ? { stack: piiScrubber.scrub(entry.stack) } : {}),
    }));
  }
  function scrubTagsForWire<V>(tags: Record<string, V> | undefined): Record<string, V | string> | undefined {
    if (!tags) return undefined;
    const out: Record<string, V | string> = {};
    for (const [k, v] of Object.entries(tags)) {
      out[k] = typeof v === 'string' ? piiScrubber.scrub(v) : v;
    }
    return out;
  }
  function scrubSentryForWire(ctx: ReturnType<typeof captureSentryContext> | undefined) {
    return ctx && {
      ...ctx,
      ...(ctx.breadcrumbs ? { breadcrumbs: scrubBreadcrumbsForWire(ctx.breadcrumbs) } : {}),
      ...(ctx.tags ? { tags: scrubTagsForWire(ctx.tags) } : {}),
    };
  }

  let consoleCap: ReturnType<typeof createConsoleCapture> | null = null;
  let networkCap: ReturnType<typeof createNetworkCapture> | null = null;
  let perfCap: ReturnType<typeof createPerformanceCapture> | null = null;
  let screenshotCap: ReturnType<typeof createScreenshotCapture> | null = null;
  let elementSelector: ReturnType<typeof createElementSelector> | null = null;
  let discoveryCap: DiscoveryCapture | null = null;
  /** The answer given on this page: it holds where the browser keeps no storage. */
  let consentHere: 'granted' | 'denied' | null = null;
  /** Areas whose text never leaves the page, for every capture path (capture/private.ts). */
  const privateSelector = () => privateAreasOf(activeConfig.privacy);
  const clickText = (el: Element) => publicText(el, 80, privateSelector(), piiScrubber.scrub);
  const timelineCap = createTimelineCapture(clickText);
  let replayCap: ReplayCapture | null = null;
  // Monotonic token guarding the async `createReplayCapture()` resolution.
  // Two quick `updateConfig` calls (or a flip to 'off' mid-create) can resolve
  // out of order; we only install the capture whose token is still current.
  let replayGeneration = 0;
  let widget!: MushiWidget;

  // ── Community / tester session ─────────────────────────────────────────
  // The JWT is stored per-origin in localStorage so magic-link re-auth is
  // required when the tester uses the SDK on a different domain (cross-origin
  // isolation). The identity is unified server-side via `tester_id`.
  const TESTER_JWT_KEY = `mushi:tester-jwt:${bootstrapConfig.projectId}`;
  /** A stored community session waits for its person to sign in again. */
  let testerHeldBack = false;
  function readTesterJwt(): string | null {
    // The community session is the last person's until they sign in again here.
    if (!reporterConfirmed(projectId)) return null;
    try { return typeof localStorage !== 'undefined' ? localStorage.getItem(TESTER_JWT_KEY) : null; }
    catch { return null; }
  }
  function clearTesterJwt(): void {
    try { if (typeof localStorage !== 'undefined') localStorage.removeItem(TESTER_JWT_KEY); }
    catch { /* storage unavailable */ }
  }

  async function loadTesterSession(jwt: string): Promise<void> {
    const statusResult = await apiClient.getTesterStatus(jwt);
    if (!statusResult.ok || !statusResult.data) {
      clearTesterJwt();
      return;
    }
    const status = statusResult.data as {
      is_tester: boolean;
      tester_id?: string | null;
      public_handle?: string | null;
      display_name?: string | null;
    };
    // Fail closed: require a verified tester identity from the server. Never
    // derive the id from the JWT — that leaked token bytes into UI/state and
    // was unstable across token refresh.
    if (!status.is_tester || !status.tester_id) { clearTesterJwt(); return; }
    widget.setTesterSession(jwt, {
      id: status.tester_id,
      public_handle: status.public_handle ?? null,
      display_name: status.display_name ?? null,
    });
    const repResult = await apiClient.getMyReputation(jwt);
    if (repResult.ok && repResult.data) {
      const repData = repResult.data as { reputation?: MushiTesterReputation };
      if (repData.reputation) widget.setTesterReputation(repData.reputation);
    }
  }

  function syncCaptureModules() {
    if (activeConfig.capture?.console !== false) {
      consoleCap ??= createConsoleCapture();
    } else {
      consoleCap?.destroy();
      consoleCap = null;
    }

    if (activeConfig.capture?.network !== false) {
      const networkOptions = {
        apiEndpoint: resolveApiEndpoint(activeConfig),
        ignoreUrls: activeConfig.capture?.ignoreUrls,
        tracePropagation: activeConfig.capture?.tracePropagation,
        sessionId: getSessionId(),
      };
      if (networkCap) {
        networkCap.updateOptions(networkOptions);
      } else {
        networkCap = createNetworkCapture(networkOptions);
      }
    } else {
      networkCap?.destroy();
      networkCap = null;
    }

    if (activeConfig.capture?.performance !== false) {
      perfCap ??= createPerformanceCapture();
    } else {
      perfCap?.destroy();
      perfCap = null;
    }

    if (activeConfig.capture?.screenshot !== 'off') {
      // onFailed surfaces capture failures (canvas taint, CSP) in the widget UI —
      // an invisible failure looks identical to a broken button.
      const screenshotOptions = {
        privacy: activeConfig.privacy,
        onFailed: (reason: ScreenshotFailureReason) => widget.setScreenshotError(true, reason),
      };
      if (activeConfig.capture?.screenshotProvider) {
        // When a custom provider is set the built-in DOM capturer is bypassed
        // entirely. We still allow the built-in as a fallback if the provider
        // throws, so lazily create it only when needed (null here).
        screenshotCap = null;
      } else if (screenshotCap) {
        screenshotCap.updateOptions(screenshotOptions);
      } else {
        screenshotCap = createScreenshotCapture(screenshotOptions);
      }
    } else {
      screenshotCap = null;
    }
    if (!screenshotCap && !activeConfig.capture?.screenshotProvider) pendingScreenshot = null;
    widget.setAllowScreenshotRemove(activeConfig.privacy?.allowUserRemoveScreenshot !== false);

    if (activeConfig.capture?.elementSelector !== false) {
      // The element's text follows the screenshot's privacy rules: none from
      // inside a redacted, masked or blocked area, the rest PII-scrubbed.
      const copy = () => getLocale(activeConfig.widget?.locale === 'auto' ? undefined : activeConfig.widget?.locale);
      elementSelector ??= createElementSelector(privateSelector, piiScrubber.scrub, () => copy().step3.elementSelectorHint, () => copy().panel.pointAt);
    } else {
      elementSelector?.deactivate();
      elementSelector = null;
      pendingElement = null;
    }

    // Tell the widget which attachment tools are actually usable so the
    // details step hides (rather than renders dead) buttons. A rendered
    // button whose handler silently early-returns is indistinguishable
    // from a bug to the reporter.
    widget.setCaptureAvailability({
      screenshot:
        (!!screenshotCap || !!activeConfig.capture?.screenshotProvider) &&
        activeConfig.capture?.screenshot !== 'off',
      element: !!elementSelector,
    });

    // Mushi v2.1: passive inventory discovery. Default OFF — only stand
    // up when the host explicitly opts in. We deliberately re-create the
    // capturer when the config changes (rather than mutating it) so the
    // route-template list and throttle window are picked up cleanly.
    const discoveryRaw = activeConfig.capture?.discoverInventory;
    const discoveryConfig =
      discoveryRaw === true
        ? {}
        : discoveryRaw && typeof discoveryRaw === 'object'
          ? discoveryRaw
          : null;
    const discoveryEnabled =
      discoveryConfig != null && discoveryConfig.enabled !== false;
    if (discoveryEnabled) {
      discoveryCap?.destroy();
      discoveryCap = createDiscoveryCapture({
        config: discoveryConfig!,
        getRecentNetworkPaths: () => {
          if (!networkCap) return [];
          return networkCap
            .getEntries()
            .map((e) => {
              try {
                const u = new URL(e.url, typeof window !== 'undefined' ? window.location.href : 'http://localhost');
                // Only same-origin or otherwise meaningful paths — skip
                // tracking pixels and the Mushi ingest endpoint itself.
                if (u.host && typeof window !== 'undefined' && u.host !== window.location.host) return null;
                return u.pathname;
              } catch {
                return null;
              }
            })
            .filter((p): p is string => p != null && p.length > 0 && p.length < 200);
        },
        getUserId: () => userInfo?.id ?? null,
        getSessionId,
        privateSelector,
        // The browser's signals and the analytics consent, as for visits. Not
        // `analytics.enabled`: page inventory has its own switch.
        allowed: () =>
          (activeConfig.analytics?.respectDoNotTrack === false || !dntActive()) &&
          (consentHere ?? resolveAnalyticsConsent(projectId, activeConfig.analytics)) === 'granted',
        scrub: piiScrubber.scrub,
        onEvent: (event) => {
          // Best-effort; never throw, never block.
          void apiClient
            .postDiscoveryEvent({
              ...event,
              sdk_version: MUSHI_SDK_VERSION,
            })
            .catch((err) => {
              log.debug('discovery emit failed', { err: String(err) });
            });
        },
      });
    } else {
      discoveryCap?.destroy();
      discoveryCap = null;
    }

    const replayMode = activeConfig.capture?.replay ?? 'off';
    // Session-level replay sampling: make the decision once per session init,
    // not per-report, so the replay buffer is either fully on or fully off
    // for this user. This also avoids loading the rrweb chunk for sampled-out
    // sessions, which reduces bundle cost for those users.
    const replaySampleRate = activeConfig.replaySampleRate ?? 1;
    const replaySampled = replaySampleRate >= 1 || Math.random() < replaySampleRate;
    const onErrorReplayRate = activeConfig.replaysOnErrorSampleRate ?? 0;
    const replayOnErrorSampled =
      !replaySampled && onErrorReplayRate > 0 && Math.random() < onErrorReplayRate;
    if ((replayMode === 'rrweb' || replayMode === 'lite') && (replaySampled || replayOnErrorSampled)) {
      const generation = ++replayGeneration;
      // `loadRrweb` is read from the host's own init config only: a loader is
      // code, and the console's runtime config must never be able to supply one.
      void createReplayCapture({
        enabled: true,
        mode: replayMode,
        loadRrweb: bootstrapConfig.capture?.rrweb,
        redactSelectors: [privateSelector()],
      }).then((cap) => {
        // A newer sync (config change / flip to 'off') superseded this create
        // while it was in flight — discard the stale capture rather than
        // installing it over the current one (which would leak + mis-record).
        if (generation !== replayGeneration) {
          cap.destroy();
          return;
        }
        replayCap?.destroy();
        replayCap = cap;
        // Start the rolling buffer immediately so it captures the lead-up to
        // the bug (continuous), not just the window after the widget opens —
        // by the time the user opens the widget the repro has already happened.
        // The MAX_EVENTS / maxMs ring keeps it bounded.
        replayCap.start();
      });
    } else {
      // Invalidate any in-flight create so a late resolution doesn't reinstall.
      replayGeneration++;
      replayCap?.destroy();
      replayCap = null;
    }
  }

  const listeners = new Map<MushiEventType, Set<MushiEventHandler>>();
  function emit(type: MushiEventType, data?: unknown) {
    listeners.get(type)?.forEach((handler) => handler({ type, data }));
  }

  let pendingScreenshot: string | null = null;
  /** The reporter removed the screenshot: nothing captures a new one for this report. */
  let screenshotDeclined = false;
  let pendingElement: { tagName: string; id?: string; className?: string; xpath?: string } | null = null;
  let pendingProactiveTrigger: string | null = null;
  let runtimeConfigLoaded = false;
  let reporterNotificationsEnabled = true;
  let reporterPollTimer: ReturnType<typeof setInterval> | null = null;
  let reporterPollVisibleHandler: (() => void) | null = null;
  let userInfo: { id: string; email?: string; name?: string } | null = null;
  // Signature of the last applied identify() call (userId + traits). Lets us
  // skip redundant re-identifies that would re-render the widget and refetch
  // the rewards/inbox — the common cause of "banner flashing" when a host
  // calls identify() on every focus / visibilitychange / auth re-check.
  let lastIdentifySig: string | null = null;
  const customMetadata: Record<string, unknown> = {};
  let diagnosticsProvider: MushiDiagnosticsProvider | null = null;
  // Sticky tags applied to every subsequent report. Cleared by
  // `clearTag()` (single key) or `clearTag()` with no args (all keys).
  // We coerce to scalar values at insert time so the wire format is
  // already canonical when the report serialises.
  const stickyTags: Record<string, string | number | boolean> = {};
  // Breadcrumb ring buffer — Sentry-grade observability surface that
  // works whether or not the host has Sentry installed. Auto-populated
  // by SDK lifecycle events (`init` / `report:opened` / `report:sent`),
  // route changes, console errors, and `[data-testid]` clicks. Hosts
  // can also call `Mushi.addBreadcrumb()` directly.
  const breadcrumbs: BreadcrumbBuffer = createBreadcrumbBuffer({ max: 50 });
  breadcrumbs.add({
    category: 'lifecycle',
    level: 'info',
    message: 'Mushi SDK init',
    data: { projectId: bootstrapConfig.projectId, sdkVersion: MUSHI_SDK_VERSION },
  });
  // Auto-breadcrumb teardown handles. Stored at module scope so
  // `destroy()` can detach them cleanly — leaks here would tail every
  // re-init in HMR'd dev sessions.
  let detachAutoBreadcrumbs: (() => void) | null = null;
  detachAutoBreadcrumbs = installAutoBreadcrumbs(breadcrumbs, clickText);

  /** The capture that is running, if any: only one runs at a time. */
  let screenshotRun: Promise<string | null> | null = null;
  /** Set when the host screenshotProvider was refused permission this attempt. */
  let screenshotProviderDenied = false;

  const rc = reporterChannels(apiClient);
  // onReporterUpdate and the notice share this: on the inbox-refresh cadence, and when the
  // reports of the person here open. No listener and no notice: no request.
  const updates = createReporterUpdateHub(async () => {
    const token = await reporterTokenForProject();
    return reporterConfirmed(projectId) ? token : null;
  }, () => apiClient);
  // A replaced token's push subscription would keep telling this browser about the last person's reports.
  onReporterTokenDropped(projectId, (old) => {
    void (typeof navigator !== 'undefined' && navigator.serviceWorker
      ? navigator.serviceWorker.getRegistration().then((reg) => reg?.pushManager.getSubscription())
      : Promise.resolve(null))
      .then((sub) => (sub ? rc.unsubscribePush(old, sub.endpoint) : null))
      .catch(() => { /* best effort: the server also drops a subscription that stops answering */ });
  });
  /** The poll's latest list read; the next-visit toast, which runs once at first idle, reuses it. */
  let latestInboxRead: Promise<void> | null = null;
  function syncReporterInboxQuiet(when?: 'opened' | 'polled'): void {
    latestInboxRead = widget.refreshReporterInboxQuiet();
    if (when) void showUpdateNews(when);
    else if (updates.listenerCount()) void updates.emit();
  }

  function stopReporterInboxPolling(): void {
    if (reporterPollTimer) clearInterval(reporterPollTimer);
    reporterPollTimer = null;
    if (reporterPollVisibleHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', reporterPollVisibleHandler);
    }
    reporterPollVisibleHandler = null;
  }

  /**
   * Plan 018 §4.4: every 5 minutes while the page is visible, plus once when
   * it becomes visible — and never from a device that knows of no report.
   */
  function startReporterInboxPolling(): void {
    stopReporterInboxPolling();
    if (!reporterNotificationsEnabled) return;
    const POLL_MS = 5 * 60_000;
    const tick = (when?: 'polled') => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (!deviceHasReports(projectId)) return;
      syncReporterInboxQuiet(when);
    };
    reporterPollTimer = setInterval(tick, POLL_MS, 'polled');
    if (typeof document !== 'undefined') {
      reporterPollVisibleHandler = () => {
        if (document.visibilityState === 'visible') tick('polled');
      };
      document.addEventListener('visibilitychange', reporterPollVisibleHandler);
    }
    tick();
  }

  /** What the project offers (`/v1/sdk/config` → `reporter`); null until known. */
  let reporterOffer: MushiRuntimeSdkConfig['reporter'] | null = null;

  /**
   * Opt-ins appear only for a channel the project offers AND the host allows:
   * email unless `notifications.email: false`, push only with a service worker
   * (`notifications.webPush`). The address is prefilled from identify() only
   * with `emailFromIdentity`, and the box is never pre-ticked.
   */
  function syncReporterChannels(): void {
    const n = activeConfig.notifications ?? bootstrapConfig.notifications;
    widget.setReporterChannels({
      email: Boolean(reporterOffer?.emailEnabled) && n?.email !== false,
      push: Boolean(reporterOffer?.pushEnabled && reporterOffer.vapidPublicKey) && Boolean(n?.webPush),
      emailPrefill: n?.emailFromIdentity ? userInfo?.email ?? '' : '',
    });
  }

  /** Latest "Your reports" rows, for the next-visit toast. */
  let lastReporterReports: MushiReporterReport[] = [];

  /** Newest answer shown on this page: holds when storage is full, so the poll can't repeat it. */
  let answerShownAt = '';

  /** Closed until a sign-in names the person of the stored marks: what they missed is asked for then. */
  let shut = !reporterConfirmed(projectId);
  /** The first-idle ask is still to do; once the reports opened later, that ask was it. */
  let askAtIdle = !shut;

  /** How often somebody else took over, or destroy() ran (waitForPerson). */
  let others = 0;

  /** The person is gone: nothing of theirs stays, and nothing already asked for them comes. `forget`: for good. */
  function closeNews(forget?: boolean): void {
    shut = true;
    lastReporterReports = [];
    latestInboxRead = null;
    answerShownAt = '';
    if (forget) {
      others++;
      recordAnswerSeen(projectId, '');
      markDeviceHasReports(projectId, '');
    }
    widget.removeToast();
    updates.clear();
  }

  /**
   * The toast near the launcher when this device's reports have unread news
   * (Plan 018 §4.2). A person's answer shows whenever it comes, once a page,
   * and on the next page again until its toast was opened or closed. Other
   * news shows only at first idle or when this person's reports open later,
   * one per session and one per 24 hours.
   * Hosts turn it all off with `notifications.toast: false`.
   */
  async function showUpdateNews(when?: 'opened' | 'polled'): Promise<void> {
    // Read again after the list: that is where a signed-in person's reports become known.
    const on = () => bootstrapConfig.notifications?.toast !== false && deviceHasReports(projectId);
    const polled = when === 'polled';
    const listened = () => when && updates.listenerCount();
    if (!when && !on()) return;
    const allowed = () => !polled && on() && toastAllowed(projectId);
    // A newer one may have been opened or closed in another tab.
    const seenAt = () => [answerShownAt, answerToastAt(projectId)].sort()[1]!;
    // Titles and statuses come from the list; it also lights the header badge.
    // The poll read that list moments ago: wait for it instead of asking twice.
    await (latestInboxRead ?? widget.refreshReporterInboxQuiet());
    // Ask for the feed only when it can lead to a toast.
    const wanted = allowed() || (on() && lastReporterReports.some((r) => r.unread_count && (!polled || (r.last_admin_reply_at ?? '') > seenAt())));
    if (!wanted && !listened()) return;
    const feed = await updates.emit();
    if (!wanted) return;
    // No feed: fall back to the list.
    if (!feed) {
      if (allowed() && await widget.showUpdatesToast(lastReporterReports)) recordToastShown(projectId);
      return;
    }
    // No await from here on, so two runs never show the same news.
    const news = reporterToastNews(feed, seenAt(), allowed());
    if (!news || !widget.showUpdatesFeedToast({ ...feed, ...news }, lastReporterReports, () => recordAnswerSeen(projectId, seenAt()))) return;
    answerShownAt = news.answerAt ?? answerShownAt;
    recordToastShown(projectId);
  }

  function scheduleUpdateToast(): void {
    if (!deviceHasReports(projectId)) return;
    // This device has reports: warm the Your reports chunk at idle.
    const idleWarm = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
    if (idleWarm) idleWarm(() => void widget.preloadViews(), { timeout: 8000 });
    else setTimeout(() => void widget.preloadViews(), 3000);
    const ask = () => { if (askAtIdle && !shut) void showUpdateNews(); };
    if (idleWarm) idleWarm(ask, { timeout: 5000 });
    else setTimeout(ask, 2000);
  }

  function wireRewardsForIdentifiedUser(
    userId: string,
    traits?: { email?: string; name?: string; provider?: string },
  ): void {
    if (!activeConfig.rewards?.enabled) return;
    const rewardsCtx: RewardsContext = {
      client: apiClient,
      config: activeConfig.rewards,
      projectId,
      userId,
      traits,
      reporterToken: reporterTokenForProject,
      place: (el) => widget.placeByLauncher(el),
      onConsent: (granted) => showRewardsPoints(userId, granted),
    };
    initRewards(rewardsCtx);
  }

  /** The person's points for the widget: read once they take part, gone when they stop. */
  function showRewardsPoints(userId: string, granted: boolean): void {
    if (!granted) widget.setRewardsState(null);
    if (!granted || activeConfig.rewards?.showInWidget === false) return;
    void apiClient.getMyPoints(userId).then((res) => {
      if (!res.ok || userInfo?.id !== userId || !takesPart()) return;
      const d = res.data as {
        total_points?: number;
        tier?: { slug?: string; display_name?: string; points_threshold?: number } | null;
        next_tier?: { display_name?: string; points_threshold?: number } | null;
        report_submit_pts?: number;
      };
      widget.setRewardsState({
        tier: d.tier
          ? { slug: d.tier.slug ?? 'free', displayName: d.tier.display_name ?? 'Free', pointsThreshold: d.tier.points_threshold ?? 0 }
          : null,
        nextTier: d.next_tier
          ? { displayName: d.next_tier.display_name ?? '', pointsThreshold: d.next_tier.points_threshold ?? 0 }
          : null,
        totalPoints: d.total_points ?? 0,
        pointsForReport: d.report_submit_pts ?? 0,
      });
    }).catch(() => { /* non-fatal */ });
  }

  async function takePageScreenshot(): Promise<string | null> {
    // Closed and reopened on a slow page: the first capture still runs. Wait for it, then take this one.
    const session = panelSession;
    while (screenshotRun) await screenshotRun.catch(() => null);
    if (session !== panelSession) return null;
    const run = (screenshotRun = capturePage());
    try {
      return await run;
    } finally {
      screenshotRun = null;
    }
  }

  async function capturePage(): Promise<string | null> {
    screenshotProviderDenied = false;
    const provider = activeConfig.capture?.screenshotProvider;
    // Native / custom provider path — called before hiding panel so the host
    // has full control over timing (e.g. a Capacitor plugin that captures
    // the current WebView frame must run before the panel overlays it).
    if (provider) {
      try {
        const result = await provider();
        // Only short-circuit when the provider actually produced an image. If
        // it returns null — e.g. a web build that wired a native-only provider,
        // or a capture that failed gracefully — fall through to the built-in
        // DOM capturer instead of silently returning no screenshot. (Setting a
        // provider used to disable the built-in path entirely, so a null return
        // meant the "screenshot included automatically" promise broke.)
        // Ingest decodes a base64 data:image/ URL; anything else (a native
        // file:// URI) would be dropped server-side, so treat it as null here.
        if (result?.startsWith('data:image/')) return result;
        if (result) log.warn('screenshotProvider must resolve to a data:image/ URL; ignoring', { prefix: result.slice(0, 16) });
      } catch (err) {
        log.warn('screenshotProvider threw, falling back to built-in capturer', {
          error: err instanceof Error ? err.message : String(err),
        });
        // getDisplayMedia / native plugins reject with NotAllowedError when
        // the user or OS refuses — the one failure the reporter can fix.
        screenshotProviderDenied = err instanceof Error
          && (err.name === 'NotAllowedError' || err.name === 'SecurityError' || /permission|denied/i.test(err.message));
        // Fall through to built-in DOM capturer below.
      }
    }
    if (!screenshotCap) return null;
    // The page copy leaves the widget out (screenshot-dom.ts), so the form stays on screen: hiding it
    // made a tap on "report" look dead for seconds on a large page. Two frames let it paint first.
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    return screenshotCap.take();
  }

  /** Whether this report should get a screenshot the reporter did not ask for. */
  function automaticScreenshotWanted(): boolean {
    const mode = activeConfig.capture?.screenshot;
    const hasCapture = !!screenshotCap || !!activeConfig.capture?.screenshotProvider;
    return hasCapture && (mode === 'auto' || mode === 'on-report') && !pendingScreenshot && !screenshotDeclined;
  }

  /** The `auto` capture started when the panel opened, while it runs. */
  let openCaptureRun: Promise<void> | null = null;
  /** Bumped on every open and close, so a late capture never lands in another report. */
  let panelSession = 0;

  function captureOnOpen(): void {
    if (activeConfig.capture?.screenshot !== 'auto' || !automaticScreenshotWanted()) return;
    const session = panelSession;
    widget.setScreenshotCapturing(true);
    const run = (async () => {
      const shot = await takePageScreenshot().catch(() => null);
      // The built-in capturer reports its own failure; a host provider's empty answer just ends the spinner.
      if (!shot && !screenshotCap && session === panelSession) widget.setScreenshotCapturing(false);
      // The reporter may have closed the panel, or removed or taken one, meanwhile.
      if (session !== panelSession || pendingScreenshot || screenshotDeclined || !shot) return;
      pendingScreenshot = shot;
      widget.setScreenshotAttached(true);
      widget.setScreenshotPreview(shot);
    })();
    openCaptureRun = run;
    void run.finally(() => {
      if (openCaptureRun === run) openCaptureRun = null;
    });
  }

  /**
   * Send was pressed. `on-report` (and `auto` when the open capture failed)
   * takes the screenshot now, and answers true so the widget shows it and
   * waits for a second Send: an automatic screenshot is never sent unseen,
   * and one the reporter removed is never taken again for this report.
   */
  async function screenshotBeforeSubmit(): Promise<boolean> {
    if (openCaptureRun) {
      await openCaptureRun;
      // It landed while Send was being pressed: the reporter hasn't seen it.
      if (pendingScreenshot) return true;
    }
    if (!automaticScreenshotWanted()) return false;
    const session = panelSession;
    const shot = await takePageScreenshot().catch(() => null);
    // Closed while it was being taken: the reporter never saw it, so drop it.
    if (!shot || session !== panelSession) return false;
    pendingScreenshot = shot;
    widget.setScreenshotAttached(true);
    widget.setScreenshotPreview(shot);
    return true;
  }

  // Brand-mark ref: SHA-256 prefix of the project id, never the id itself.
  const brandRefReady: Promise<string | null> = sha256Hex(projectId)
    .then((hex) => hex.slice(0, 12))
    .catch(() => null);

  // The widget's callbacks include, in order: the growth loop (plan-gtm C §5; the tracker
  // already honours DNT/consent/enabled), community sign-in, and the Assistant tab (P5).
  widget = new MushiWidget(bootstrapConfig.widget, {
    onWarning: (message) => log.warn(message),
    draft: createKeptDraft(projectId, bootstrapConfig.offline),
    onSubmit: async ({ category, userCategory, description, intent, feeling }) => {
      log.info('Report submitted', { category, userCategory, intent, feeling });
      // Only a submit from a proactive prompt resets the dismissal streak; a
      // report the user opened themselves says nothing about the prompts.
      if (pendingProactiveTrigger) proactiveManager?.recordSubmission();
      // No capture here: onBeforeSubmit already took (and showed) any
      // automatic screenshot, and a removed one must stay removed.
      // Surface the server-confirmed id back to the widget so the success
      // step renders a real receipt. A report stopped on the device comes
      // back as `blocked` / `throttled`: the widget keeps the text and says
      // it was not sent, never "sent" or "queued".
      const outcome = await submitReport(category, description, intent, userCategory, feeling);
      // The next report starts fresh; a report kept on screen keeps the choice.
      if (!isNotSentOutcome(outcome)) screenshotDeclined = false;
      return outcome;
    },
    onBeforeSubmit: () => screenshotBeforeSubmit(),
    onOpen: () => {
      panelSession++;
      // The panel opens with no screenshot shown, so none may be pending:
      // anything left here was never seen by this reporter.
      pendingScreenshot = null;
      screenshotDeclined = false;
      captureOnOpen();
      // Idempotent safety-net: the buffer already records continuously from
      // syncCaptureModules; this only matters if a host disabled then re-enabled
      // capture between init and open.
      replayCap?.start();
      emit('widget:opened');
    },
    onBrandFooterImpression: () => {
      void brandRefReady.then((ref) => {
        trackEvent('loop_impression', { placement: 'widget' }, ref ? { reserved: { $ref: ref } } : undefined);
      });
    },
    onBrandFooterClick: () => {
      void brandRefReady.then((ref) => {
        trackEvent('loop_click', { placement: 'widget' }, ref ? { reserved: { $ref: ref } } : undefined);
        return flushEvents();
      });
    },
    onClose: () => {
      // Deliberately do NOT stop the rolling buffer here — it must keep
      // recording so the next report still has the lead-up context. Teardown
      // happens in destroy(). The ring buffer stays bounded by MAX_EVENTS/maxMs.
      if (pendingProactiveTrigger) {
        proactiveManager?.recordDismissal();
        emit('proactive:dismissed', { type: pendingProactiveTrigger });
      }
      panelSession++;
      pendingScreenshot = null;
      screenshotDeclined = false;
      pendingElement = null;
      pendingProactiveTrigger = null;
      emit('widget:closed');
    },
    onScreenshotRequest: async () => {
      const hasCapture = !!screenshotCap || !!activeConfig.capture?.screenshotProvider;
      if (!hasCapture || activeConfig.capture?.screenshot === 'off') {
        // The button should be hidden in this state (setCaptureAvailability),
        // but if a stale render still shows it, fail visibly rather than no-op.
        log.warn('Screenshot requested but capture is disabled');
        widget.setScreenshotError(true, 'unsupported');
        return;
      }
      // A second click while a capture runs is not a failure — ignore it.
      if (screenshotRun) return;
      widget.setScreenshotCapturing(true);
      const session = panelSession;
      let shot: string | null = null;
      try {
        shot = await takePageScreenshot();
      } catch (err) {
        log.warn('Screenshot capture threw', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      // Closed while it was being taken: never attach it to a later report.
      if (session !== panelSession) return;
      pendingScreenshot = shot;
      widget.setScreenshotAttached(pendingScreenshot !== null);
      widget.setScreenshotPreview(pendingScreenshot);
      // Keeps a reason the capture module already reported (taint, timeout…).
      if (pendingScreenshot === null) widget.setScreenshotError(true, screenshotProviderDenied ? 'permission' : undefined);
    },
    onScreenshotShareTabRequest: typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function'
      ? () => {
          // getDisplayMedia is called synchronously in the click — the picker
          // needs its user activation, which awaiting the lazy module would
          // lose. The panel hides so it isn't in the frame.
          const stream = navigator.mediaDevices.getDisplayMedia({
            video: { displaySurface: 'browser' },
            audio: false,
            preferCurrentTab: true,
            selfBrowserSurface: 'include',
          } as DisplayMediaStreamOptions);
          // An instant rejection (cancel, iframe without display-capture) would
          // otherwise surface as an unhandled rejection before the chunk loads;
          // grabMaskedTabFrame still awaits the original and maps the reason.
          stream.catch(() => {});
          widget.setScreenshotCapturing(true);
          const host = document.getElementById('mushi-mushi-widget');
          if (host) host.style.visibility = 'hidden';
          const session = panelSession;
          const p = activeConfig.privacy;
          import('./capture/display-capture')
            .then(
              (m) => m.grabMaskedTabFrame(stream, tabShareMaskSelectors(p)),
              (err: unknown) => {
                // Module failed to load: never leave a granted share running.
                void stream.then((s) => s.getTracks().forEach((t) => t.stop()), () => {});
                throw err;
              },
            )
            .then((dataUrl) => {
              // Closed while the tab was being shared: drop the frame.
              if (session !== panelSession) return;
              pendingScreenshot = dataUrl;
              widget.setScreenshotAttached(true);
              widget.setScreenshotPreview(dataUrl);
            })
            .catch((err: unknown) => {
              log.warn('Tab capture failed', { error: err instanceof Error ? err.name : String(err) });
              widget.setScreenshotError(true, err instanceof Error && err.name === 'NotAllowedError' ? 'permission' : 'error');
            })
            .finally(() => {
              if (host) host.style.visibility = '';
            });
        }
      : undefined,
    onScreenshotRemove: () => {
      pendingScreenshot = null;
      screenshotDeclined = true;
      widget.setScreenshotAttached(false);
    },
    onScreenshotAnnotateRequest: async (container: HTMLElement) => {
      if (!pendingScreenshot) return;
      // Re-entrancy guard: a second "Mark up" click while the editor is
      // already mounted would stack a second canvas + toolbar on top.
      if (container.childElementCount > 0) return;
      const openSession = panelSession;
      let session: AnnotationSession;
      try {
        const { createScreenshotAnnotation } = await import('./capture/screenshot-annotation');
        session = await createScreenshotAnnotation(pendingScreenshot, container);
      } catch (err) {
        log.warn('Screenshot annotation failed', {
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      // Render an interactive tool palette + "Done" control. The previous
      // implementation read `getDataUrl()` and destroyed the session in the
      // same tick, so the user never got to draw — the screenshot was just
      // silently downscaled/recompressed with zero annotations. We keep the
      // session live until the user explicitly confirms.
      const toolbar = document.createElement('div');
      toolbar.className = 'mushi-annotate-toolbar';
      const finish = (commit: boolean) => {
        // A Done from a panel that was closed meanwhile belongs to no report.
        if (commit && openSession === panelSession) {
          pendingScreenshot = session.getDataUrl();
          widget.setScreenshotAttached(true);
          // Keep the visible preview in sync with the annotated image so the
          // reporter sees exactly what will be submitted (not the pre-markup shot).
          widget.setScreenshotPreview(pendingScreenshot);
        }
        session.destroy();
        toolbar.remove();
      };
      const tools: Array<{ id: AnnotationTool; label: string }> = [
        { id: 'highlight', label: '\u270F\uFE0F Highlight' },
        { id: 'blur', label: '\uD83D\uDD12 Blur' },
        { id: 'arrow', label: '\u2197\uFE0F Arrow' },
      ];
      for (const toolDef of tools) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mushi-attach-btn';
        btn.dataset.tool = toolDef.id;
        btn.textContent = toolDef.label;
        btn.addEventListener('click', () => {
          session.setTool(toolDef.id);
          toolbar
            .querySelectorAll('button[data-tool]')
            .forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
        });
        toolbar.appendChild(btn);
      }
      // `highlight` is the session's default tool — reflect it in the UI.
      toolbar.querySelector('button[data-tool="highlight"]')?.classList.add('active');
      const doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = 'mushi-attach-btn';
      doneBtn.textContent = '\u2713 Done';
      doneBtn.addEventListener('click', () => finish(true));
      toolbar.appendChild(doneBtn);
      container.insertBefore(toolbar, container.firstChild);
    },
    onElementSelectorRequest: async () => {
      if (!elementSelector || activeConfig.capture?.elementSelector === false) {
        // Should be unreachable now that unavailable tools are hidden
        // (setCaptureAvailability), but fail visibly rather than no-op —
        // mirrors onScreenshotRequest's disabled-but-clicked guard.
        log.warn('Element selector requested but it is disabled/unavailable');
        widget.setElementError(true);
        return;
      }
      widget.setElementCapturing(true);
      widget.hidePanel();
      try {
        const el = await elementSelector.activate();
        if (el) {
          pendingElement = el;
          widget.setElementSelected(true);
        } else {
          // activate() only resolves null on an explicit Escape-press — a
          // deliberate cancel, not a failure, so this is NOT setElementError.
          widget.setElementCapturing(false);
        }
      } catch (err) {
        // Defensive: activate() never rejects today, but a future capture
        // provider might. Surface it rather than silently hiding the button
        // state, matching onScreenshotRequest's catch-and-flag behavior.
        log.warn('Element selector threw', {
          error: err instanceof Error ? err.message : String(err),
        });
        widget.setElementError(true);
      } finally {
        widget.showPanel();
      }
    },
    isReporterConfirmed: () => reporterConfirmed(projectId),
    async onReporterReportsRequest() {
      const token = await reporterTokenForProject();
      const result = await apiClient.listReporterReports(token);
      // Asked for the last person: the one here now has their own list. Not asked again from here:
      // a browser that can't store the token has a new one on every read.
      if (token !== await reporterTokenForProject()) return lastReporterReports;
      if (!result.ok) throw new Error(result.error?.message ?? 'Could not load reports');
      lastReporterReports = result.data?.reports ?? [];
      if (lastReporterReports.length) markDeviceHasReports(projectId);
      return lastReporterReports;
    },
    onReporterMarkRead: async (reportId) => void (await updates.read(reportId)),
    async onReporterReportRequest(reportId) {
      const res = await rc.getReport(reportId, await reporterTokenForProject());
      // null → the widget falls back to the comments call (servers before Plan 018 Phase 2).
      return res.ok && res.data ? { report: res.data.report as Partial<MushiReporterReport>, timeline: res.data.timeline } : null;
    },
    async onReporterEmailOptIn(email) {
      const res = await rc.setPrefs(await reporterTokenForProject(), { email, channels: { email: true } });
      if (!res.ok) throw new Error(res.error?.code ?? 'EMAIL_OPT_IN_FAILED');
    },
    async onReporterPushSubscribe() {
      const res = await sdk.subscribeReporterPush();
      if (!res.ok) throw new Error(res.reason);
    },
    async onReporterCommentsRequest(reportId) {
      const result = await apiClient.listReporterComments(reportId, await reporterTokenForProject());
      if (!result.ok) throw new Error(result.error?.message ?? 'Could not load thread');
      return result.data?.comments ?? [];
    },
    async onReporterReply(reportId, body) {
      const result = await apiClient.replyToReporterReport(reportId, await reporterTokenForProject(), body);
      if (!result.ok) throw new Error(result.error?.message ?? 'Could not send reply');
    },
    async onReporterFeedback(reportId, signal, note) {
      const result = await apiClient.replyToReporterReport(reportId, await reporterTokenForProject(), note ?? '', signal);
      if (!result.ok) throw new Error(result.error?.message ?? 'Could not send feedback');
      return result.data?.feedback ?? null;
    },
    async onReporterReopen(reportId, note) {
      const result = await apiClient.reopenReporterReport(reportId, await reporterTokenForProject(), note);
      if (!result.ok) throw new Error(result.error?.message ?? 'Could not reopen report');
      return result.data?.outcome ?? null;
    },
    async onFeatureBoardRequest() {
      const result = await apiClient.listReporterFeatureBoard(await reporterTokenForProject());
      if (!result.ok) throw new Error(result.error?.message ?? 'Could not load community ideas');
      return result.data?.tickets ?? [];
    },
    async onFeatureBoardVote(requestId) {
      const result = await apiClient.voteReporterFeatureBoard(requestId, await reporterTokenForProject());
      if (!result.ok) throw new Error(result.error?.message ?? 'Could not vote');
      return result.data ?? { voted: true, action: 'added' };
    },
    onLeaderboardOpen() {
      widget.setLeaderboard(null, true);
      void fetchLeaderboard(10).then((entries) => {
        widget.setLeaderboard(entries, false);
      });
    },

    async onGlobalLeaderboardOpen() {
      widget.setGlobalLeaderboard(null, true);
      try {
        const jwt = readTesterJwt();
        const res = await apiClient.getPublicLeaderboard(50);
        const rawEntries = res.ok
          ? (res.data as { leaderboard?: Array<{ tester_id: string; rank: number; public_handle: string | null; display_name: string | null; points_30d: number; total_points?: number; badge_slug?: string }> })?.leaderboard ?? []
          : [];
        const entries = rawEntries.map((e) => ({
          tester_id: e.tester_id,
          rank: e.rank,
          public_handle: e.public_handle,
          display_name: e.display_name,
          points_30d: e.points_30d,
          total_points: e.total_points ?? 0,
          badge: e.badge_slug,
        }));
        widget.setGlobalLeaderboard(entries, false);
        if (jwt) {
          const repRes = await apiClient.getMyReputation(jwt);
          if (repRes.ok && repRes.data) {
            const repData = repRes.data as { reputation?: MushiTesterReputation };
            if (repData.reputation) widget.setTesterReputation(repData.reputation);
          }
        }
      } catch {
        // Network error — clear loading so the spinner doesn't spin forever
        widget.setGlobalLeaderboard([], false);
      }
    },

    async onCrossAppReportsOpen() {
      const jwt = readTesterJwt();
      if (!jwt) { widget.setCrossAppReports([], false); return; }
      try {
        const res = await apiClient.getCrossAppReports(jwt);
        const reports = res.ok ? (res.data as { reports?: Parameters<typeof widget.setCrossAppReports>[0] })?.reports ?? [] : [];
        widget.setCrossAppReports(reports, false);
      } catch {
        // Network error — clear loading so the spinner doesn't spin forever
        widget.setCrossAppReports([], false);
      }
    },

    onTesterSignOut(): void {
      clearTesterJwt();
    },

    assistantEnabled: bootstrapConfig.assistant?.enabled === true,
    ...(bootstrapConfig.assistant?.label ? { assistantLabel: bootstrapConfig.assistant.label } : {}),
    ...(bootstrapConfig.assistant?.greeting ? { assistantGreeting: bootstrapConfig.assistant.greeting } : {}),
    ...(bootstrapConfig.assistant?.suggestions ? { assistantSuggestions: bootstrapConfig.assistant.suggestions } : {}),
    async onAssistantAsk(message: string, threadId: string | null) {
      const res = await apiClient.askAssistant({
        message,
        threadId,
        context: currentPageContext,
      });
      // The app has no AI key for the assistant: say so plainly instead of "no response".
      if (!res.ok && res.error?.code === 'ASSISTANT_NEEDS_KEY') {
        throw Object.assign(new Error(res.error.message), { code: 'ASSISTANT_NEEDS_KEY' });
      }
      return res.ok ? (res.data ?? null) : null;
    },
  });
  void brandRefReady.then((ref) => widget.setBrandRef(ref));
  syncCaptureModules();
  if (captureMode) widget.setCaptureMode(true);

  // Named, so destroy() can take them back.
  const mountWhenReady = () => widget.mount();
  let onPageHide: (() => void) | null = null;
  let markRunClean: (() => void) | null = null;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', mountWhenReady, { once: true });
    } else {
      widget.mount();
    }
  }

  // Restore tester session if we have a cached JWT (held back until the last person signs in again)
  testerHeldBack = !reporterConfirmed(projectId);
  const cachedJwt = readTesterJwt();
  if (cachedJwt) {
    void loadTesterSession(cachedJwt).catch(() => clearTesterJwt());
  }

  // --- Proactive triggers + fatigue prevention ---
  let proactiveTriggers: ProactiveTriggerCleanup | null = null;
  let proactiveManager: ProactiveManager | null = null;

  const proactiveCfg = activeConfig.proactive;
  const hasAnyProactive = proactiveCfg
    && (proactiveCfg.rageClick !== false
      || proactiveCfg.longTask !== false
      || proactiveCfg.apiCascade !== false
      || proactiveCfg.errorBoundary === true
      || Boolean(proactiveCfg.pageDwell)
      || Boolean(proactiveCfg.firstSession));

  if (hasAnyProactive && !captureMode && typeof document !== 'undefined') {
    proactiveManager = createProactiveManager(proactiveCfg?.cooldown);

    proactiveTriggers = setupProactiveTriggers(
      {
        onTrigger: (type, context) => {
          // Counted before any suppression below: the count is of rage clicks, not of prompts.
          if (type === 'rage_click') rageCount?.note();
          // Don't force the reporter open while offline. Proactive signals like
          // api_cascade / rageClick fire precisely during network failures and
          // error reloads; opening a modal the user can't submit from (and that
          // re-fires on every retry) is the "panel flashing on reload" bug.
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            log.debug('Proactive trigger suppressed: offline', { type });
            return;
          }
          if (!proactiveManager!.shouldShow(type)) {
            log.debug('Proactive trigger suppressed by fatigue prevention', { type });
            return;
          }
          log.info('Proactive trigger fired', { type, context });
          pendingProactiveTrigger = type;
          emit('proactive:triggered', { type, context });
          // First-session welcome bypasses the category step and just
          // pulses the bug button — the user hasn't expressed intent yet,
          // so opening the full reporter would be aggressive.
          if (type === 'first_session') {
            widget.pulseTrigger?.();
          } else {
            widget.open();
          }
        },
      },
      {
        rageClick: proactiveCfg?.rageClick,
        longTask: proactiveCfg?.longTask,
        apiCascade: proactiveCfg?.apiCascade,
        apiEndpoint: resolveApiEndpoint(activeConfig),
        errorBoundary: proactiveCfg?.errorBoundary,
        ignoreErrors: activeConfig.ignoreErrors,
        denyUrls: activeConfig.denyUrls,
        allowUrls: activeConfig.allowUrls,
        pageDwell: proactiveCfg?.pageDwell,
        firstSession: proactiveCfg?.firstSession,
        projectId: bootstrapConfig.projectId,
      },
    );

    log.debug('Proactive triggers enabled', { ...proactiveCfg });
  }
  // The rage-click prompt is off (or no prompt runs): count with a detector of its own.
  const promptCountsRage = Boolean(proactiveTriggers) && proactiveCfg?.rageClick !== false;
  if (rageCount && !promptCountsRage) {
    rageClickCounter = installRageClickDetector(rageCount.note);
  }

  offlineQueue.startAutoSync(apiClient);
  offlineQueue.flush(apiClient).then((result) => {
    if (result.sent > 0) log.info('Synced offline reports', { sent: result.sent });
  });

  function applyRuntimeConfig(runtime: MushiRuntimeSdkConfig) {
    runtimeConfigLoaded = true;
    reporterNotificationsEnabled = runtime.reporterNotificationsEnabled !== false;
    reporterOffer = runtime.enabled === false ? null : runtime.reporter ?? null;
    syncReporterChannels();
    if (runtime.enabled === false) {
      activeConfig = bootstrapConfig;
      clearCachedRuntimeConfig(config.projectId);
      syncCaptureModules();
      widget.updateConfig(activeConfig.widget);
      stopReporterInboxPolling();
      log.debug('Runtime SDK config disabled; using bootstrap config', { version: runtime.version });
      return;
    }
    // Host (MIT) config beats remote for host-wins keys even on the second merge.
    activeConfig = mergeRuntimeConfig(activeConfig, runtime, bootstrapConfig);
    syncCaptureModules();
    if (runtime.widget) widget.updateConfig(activeConfig.widget);
    if (reporterNotificationsEnabled) startReporterInboxPolling();
    else stopReporterInboxPolling();
    log.debug('Applied runtime SDK config', { version: runtime.version });
  }

  // The handle init hands out (isolatePublicApi wraps `sdk`): the widget switch
  // compares it with the live instance before it unmounts anything.
  let publicHandle: MushiSDKInstance | null = null;

  if (shouldUseRuntimeConfig(config)) {
    const cached = readCachedRuntimeConfig(config.projectId);
    // Apply cached config synchronously before first paint so the
    // console-managed trigger/banner is correct on the very first render
    // instead of flashing the bootstrap default then snapping.
    if (cached) applyRuntimeConfig(cached);
    // On demand, the recording window must reflect a stop right away, so this
    // one read skips the HTTP cache; every other app keeps the cached read.
    apiClient.getSdkConfig(trackSessionsMode === 'on-demand' ? { fresh: true } : undefined).then((result) => {
      if (result.ok && result.data) {
        // ADR 0122: the widget switch. Only a fresh config pauses (never the
        // cached copy), and a paused config is not cached.
        if (pausedForVersion(result.data.paused, MUSHI_SDK_VERSION)) {
          writeWidgetPause(config.projectId);
          log.info('Widget turned off from the Mushi console; unmounting', { version: MUSHI_SDK_VERSION });
          // Only the live instance: one already destroyed or replaced stays as it is.
          if (publicHandle && instance === publicHandle) Mushi.destroy();
          return;
        }
        clearWidgetPause(config.projectId);
        cacheRuntimeConfig(config.projectId, result.data);
        applyRuntimeConfig(result.data);
        // On-demand recording follows the fresh config only: the cached copy
        // applied above can still hold a window the owner has since stopped
        // (found in the live test, 2026-11-13). A failed fetch records nothing.
        if (result.data.enabled !== false && result.data.countVisits !== false) maybeStartSessionTracking(result.data.journeys ?? null);
      } else if (result.error) {
        log.debug('Runtime SDK config unavailable', result.error);
      }
    }).catch((err) => {
      log.debug('Runtime SDK config fetch failed', { error: err instanceof Error ? err.message : String(err) });
    });
  }

  void checkSdkFreshness();
  startReporterInboxPolling();
  scheduleUpdateToast();

  log.info('Initialized', { projectId: config.projectId });

  async function checkSdkFreshness(): Promise<void> {
    if (activeConfig.widget?.outdatedBanner === 'off') return;
    const cached = readCachedSdkVersion(MUSHI_SDK_PACKAGE);
    if (cached) applySdkFreshness(cached);
    const result = await apiClient.getLatestSdkVersion(MUSHI_SDK_PACKAGE);
    if (!result.ok || !result.data) return;
    cacheSdkVersion(MUSHI_SDK_PACKAGE, result.data);
    applySdkFreshness(result.data);
  }

  function applySdkFreshness(info: MushiSdkVersionInfo): void {
    const latest = info.latest;
    const outdated = Boolean(latest && isVersionOlder(MUSHI_SDK_VERSION, latest));
    if (!outdated && !info.deprecated) return;
    const message = info.deprecationMessage ?? (outdated ? `Update ${MUSHI_SDK_PACKAGE} to ${latest}.` : null);
    log.warn('Mushi SDK is outdated', {
      package: MUSHI_SDK_PACKAGE,
      current: MUSHI_SDK_VERSION,
      latest,
      deprecated: info.deprecated,
      message,
    });
    // A developer instruction: never shown to an app's end users (see
    // shouldShowSdkFreshness). The console warning above always fires.
    if (shouldShowSdkFreshness(
      activeConfig.widget?.outdatedBanner,
      Boolean(activeConfig.debug),
      typeof location === 'undefined' ? undefined : location,
    )) {
      widget.setSdkFreshness({
        latest,
        current: MUSHI_SDK_VERSION,
        deprecated: info.deprecated,
        message,
      });
    }
  }

  /**
   * The app's last word on a report, whoever wrote it: a person, `captureEvent` or
   * `captureException`. `beforeSend` sees every report; `beforeSendFeedback` is kept for
   * older apps and runs only when `beforeSend` is not set. Null = the app dropped it.
   * A hook that throws, or takes longer than 2 s, never swallows a report: it goes unchanged.
   */
  async function throughSendHook(from: MushiConfig, report: MushiReport): Promise<MushiReport | null> {
    const hook = from.beforeSend ?? from.beforeSendFeedback;
    if (!hook) return report;
    try {
      const answer = await Promise.race([
        Promise.resolve(hook(report)),
        new Promise<MushiReport>((resolve) => setTimeout(() => resolve(report), 2000)),
      ]);
      if (answer === null) log.info('Report dropped by the beforeSend hook', { reportId: report.id });
      // A hook that only changes the report in place returns nothing: that is no veto.
      return answer === undefined ? report : answer;
    } catch (err) {
      log.warn('beforeSend hook threw — sending unmodified report', {
        error: err instanceof Error ? err.message : String(err),
      });
      return report;
    }
  }

  /** The picture as it is sent: small enough, or null when it can't be made so. */
  const pictureForWire = async (dataUrl: string | null | undefined): Promise<string | null> =>
    dataUrl ? compressScreenshotDataUrl(dataUrl).catch(() => null) : null;

  /**
   * Progressive degradation for an oversized payload. The size guard rejects
   * before any network call, so a `PAYLOAD_TOO_LARGE` result never shrinks on
   * a plain retry — shed the heaviest optional evidence (replay buffer first,
   * then the screenshot) and try once more before giving up. Enqueuing an
   * unshrinkable report would poison the offline queue forever.
   */
  async function sendWithinLimit(report: MushiReport, nobodys?: boolean) {
    let result = await apiClient.submitReport(report, nobodys);
    let screenshotDropped = false;
    const tooLarge = () => !result.ok && (result.error?.code === 'PAYLOAD_TOO_LARGE' || result.error?.status === 413);
    if (tooLarge() && Array.isArray(report.replayEvents) && report.replayEvents.length > 0) {
      log.warn('Report too large — dropping replay buffer and retrying', { reportId: report.id });
      report = { ...report, replayEvents: undefined };
      result = await apiClient.submitReport(report, nobodys);
    }
    if (tooLarge() && report.screenshotDataUrl) {
      log.warn('Report still too large — dropping screenshot and retrying', { reportId: report.id });
      screenshotDropped = true;
      report = { ...report, screenshotDataUrl: undefined };
      result = await apiClient.submitReport(report, nobodys);
    }
    return { result, report, screenshotDropped };
  }

  /**
   * This browser remembers a person who is not confirmed yet: wait for the sign-in, 3 s at most,
   * then the report gets the key and the person of that moment. True: somebody else is here now,
   * so it stays nobody's and goes without their proof. A page that is left or hidden sends it at once: it may not come back.
   */
  async function waitForPerson(report: MushiReport): Promise<boolean> {
    const before = others;
    for (let i = 0; i < 30 && !userInfo && before === others && !reporterConfirmed(projectId) && !document.hidden; i++) {
      await new Promise((r) => {
        setTimeout(r, 100);
        document.addEventListener('visibilitychange', r, { once: true });
      });
    }
    await reporterSettled(projectId);
    if (before !== others) return true;
    report.reporterToken = getReporterToken(projectId);
    if (userInfo) Object.assign(report.metadata!, { user: userInfo }, noWithReport(projectId, userInfo.id));
    return false;
  }

  /** Keep a report for later. One a person wrote is worth asking for news about once it has gone out, maybe on a later page. */
  async function keepReport(report: MushiReport, byPerson: boolean): Promise<boolean> {
    const kept = await offlineQueue.enqueue(report);
    if (kept && byPerson) markDeviceHasReports(projectId);
    return kept;
  }

  /** A report a person wrote was sent: from now on this device asks for news. */
  function personReportSent(): void {
    markDeviceHasReports(projectId);
    syncReporterInboxQuiet();
  }

  async function submitReport(
    category: MushiReportCategory,
    description: string,
    intent?: string,
    userCategory?: string,
    feeling?: MushiReportFeeling,
  ): Promise<WidgetSubmitOutcome> {
    const notSent = (failureKind: NotSentKind): WidgetSubmitOutcome =>
      ({ reportId: null, queuedOffline: false, failureKind });
    const filterResult = preFilter.check(description);
    if (!filterResult.passed) {
      log.info('Report blocked by pre-filter', { reason: filterResult.reason });
      return notSent('blocked');
    }

    const wasm = config.preFilter?.wasmClassifier;
    if (wasm) {
      try {
        const verdict = await wasm.classify({
          description,
          category,
          url: typeof location !== 'undefined' ? location.href : undefined,
          hasScreenshot: pendingScreenshot !== null,
          hasSelectedElement: pendingElement !== null,
          hasNetworkErrors: networkCap?.getEntries()?.some((e) => e.status >= 400 || !!e.error) ?? false,
          hasConsoleErrors: consoleCap?.getEntries()?.some((e) => e.level === 'error') ?? false,
          proactiveTrigger: pendingProactiveTrigger ?? undefined,
        });
        if (verdict.verdict === 'block') {
          log.info('Report blocked by on-device classifier', {
            modelId: verdict.modelId,
            confidence: verdict.confidence,
            reason: verdict.reason,
          });
          return notSent('blocked');
        }
        log.debug('On-device classifier verdict', { ...verdict });
      } catch (err) {
        log.warn('On-device classifier threw — falling through to server', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Probabilistic sampling gate — applies only to automatically-triggered
    // (proactive) reports, never to user-initiated feedback. This mirrors
    // Sentry's `tracesSampleRate` pattern: user-clicked reports always send.
    const isAutomatic = pendingProactiveTrigger !== null;
    if (isAutomatic && config.sampleRate !== undefined && config.sampleRate < 1) {
      if (config.sampleRate <= 0 || Math.random() > config.sampleRate) {
        log.debug('Report dropped by sampleRate', { sampleRate: config.sampleRate, trigger: pendingProactiveTrigger });
        return notSent('blocked');
      }
    }

    if (!rateLimiter.tryConsume()) {
      log.warn('Report throttled — rate limit exceeded');
      return notSent('throttled');
    }

    const scrubbedDescription = piiScrubber.scrub(preFilter.truncate(description));

    const sentryCtx = config.sentry ? captureSentryContext(config.sentry) : undefined;
    const fingerprintHash = await getDeviceFingerprintHash().catch(() => null);
    const consoleLogs = activeConfig.capture?.console === false
      ? undefined
      : scrubConsoleForWire(consoleCap?.getEntries());
    const networkLogs = activeConfig.capture?.network === false ? undefined : networkCap?.getEntries();

    // Snapshot breadcrumbs *before* we add the lifecycle "submitting"
    // beat — we want the report's timeline to end with the user-action
    // event, not with our own bookkeeping. We then add the submit
    // breadcrumb so it shows up on the *next* report (typical pattern
    // in production: a user files two reports in close succession,
    // and the second carries a "previous report submitted" hint).
    const reportBreadcrumbs = scrubBreadcrumbsForWire(breadcrumbs.getAll());
    const stickyTagSnapshot = scrubTagsForWire(
      Object.keys(stickyTags).length > 0 ? { ...stickyTags } : undefined,
    );
    const sentryCtxScrubbed = scrubSentryForWire(sentryCtx);

    const screenshotForWire = await pictureForWire(pendingScreenshot);
    // Surfaced on the success receipt — a report that quietly lost its
    // screenshot must not look identical to one that kept it.
    let screenshotDropped = false;
    if (pendingScreenshot && !screenshotForWire) {
      screenshotDropped = true;
      log.warn('Screenshot dropped — could not compress under wire budget');
    }

    const capturedEnvironment = captureEnvironment();
    // Read now, when the reporter presses Send (setDiagnosticsProvider).
    const hostDiagnostics = await collectDiagnostics(diagnosticsProvider);

    // feeling: only the chosen value; nothing about how the reporter got there.
    // Breadcrumbs are top-level Sentry-grade observability fields, apart from
    // `consoleLogs` because they're the higher-signal "what just happened"
    // trail (vs. the high-volume raw console mirror), and the admin /reports
    // drawer shows them in different panes.
    // A sign-in still being checked may replace the last person's token: wait for it.
    await reporterSettled(projectId);
    const report: MushiReport = {
      id: newUuid(),
      projectId: config.projectId,
      category,
      ...(userCategory ? { userCategory } : {}),
      description: scrubbedDescription,
      userIntent: intent,
      ...(feeling ? { feeling } : {}),
      environment: capturedEnvironment,
      consoleLogs,
      networkLogs,
      performanceMetrics: activeConfig.capture?.performance === false ? undefined : perfCap?.getMetrics(),
      timeline: timelineCap.getEntries({ consoleLogs, networkLogs }),
      screenshotDataUrl: screenshotForWire ?? undefined,
      selectedElement: pendingElement ?? undefined,
      ...(replayCap
        ? { replayEvents: replayCap.flush() as MushiReport['replayEvents'] }
        : {}),
      metadata: {
        ...customMetadata,
        ...(hostDiagnostics ?? {}),
        ...(userInfo ? { user: userInfo } : {}),
        ...(sentryCtx?.release ? { sentryRelease: sentryCtx.release } : {}),
        ...noWithReport(projectId, userInfo?.id),
      },
      sessionId: getSessionId(),
      reporterToken: getReporterToken(projectId),
      ...(fingerprintHash ? { fingerprintHash } : {}),
      appVersion: resolveReportAppVersion(activeConfig, capturedEnvironment),
      sdkPackage: MUSHI_SDK_PACKAGE,
      sdkVersion: MUSHI_SDK_VERSION,
      proactiveTrigger: pendingProactiveTrigger ?? undefined,
      ...(reportBreadcrumbs.length > 0 ? { breadcrumbs: reportBreadcrumbs } : {}),
      ...(stickyTagSnapshot ? { tags: stickyTagSnapshot } : {}),
      ...(sentryCtxScrubbed ? { sentryContext: sentryCtxScrubbed } : {}),
      sentryEventId: sentryCtx?.eventId,
      sentryReplayId: sentryCtx?.replayId,
      createdAt: new Date().toISOString(),
    };

    const nobodys = await waitForPerson(report);

    breadcrumbs.add({
      category: 'lifecycle',
      level: 'info',
      message: `Mushi report submitting (${category})`,
      data: { reportId: report.id, category },
    });

    if (config.integrations?.custom) {
      const builder = {
        addMetadata(key: string, value: unknown) {
          (report.metadata as Record<string, unknown>)[key] = value;
        },
        setCategory(cat: MushiReportCategory) {
          report.category = cat;
        },
        setDescription(desc: string) {
          report.description = desc;
        },
      };
      config.integrations.custom(builder);
    }

    // Returning `null` drops the report — emits no `report:sent`/`failed`.
    const kept = await throughSendHook(config, report);
    if (!kept) return notSent('blocked');
    let finalReport = kept;

    emit('report:submitted', { reportId: finalReport.id });

    // Not stored (it could not be encrypted, or there is no room): say so, keep the text.
    const notSaved = (): WidgetSubmitOutcome => {
      emit('report:failed', { reportId: finalReport.id, error: NOT_SAVED });
      return notSent('not_saved');
    };
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      if (!(await keepReport(finalReport, true))) return notSaved();
      log.info('Offline — report queued', { reportId: finalReport.id });
      emit('report:queued', { reportId: finalReport.id });
      // Propagates back to the widget so the success step renders
      // "Queued offline" rather than implying the report already landed.
      return { reportId: null, queuedOffline: true, failureKind: 'offline', screenshotDropped };
    }

    const sent = await sendWithinLimit(finalReport, nobodys);
    const { result } = sent;
    finalReport = sent.report;
    screenshotDropped ||= sent.screenshotDropped;
    // What was picked for this report is not the next one's.
    const letGo = () => { pendingScreenshot = pendingElement = pendingProactiveTrigger = null; };
    const failed = () => {
      emit('report:failed', { reportId: finalReport.id, error: result.error });
      letGo();
    };
    if (result.ok) {
      log.info('Report sent', { reportId: result.data?.reportId });
      emit('report:sent', { reportId: result.data?.reportId });
      personReportSent();
      // If the server response includes a Cursor agent dispatch (classify-report
      // triggered a cursor_cloud fix via the autofix_agent setting), emit
      // `report:dispatched` so the host page can show a toast notification.
      if ((result.data as Record<string, unknown> | undefined)?.cursorAgentId) {
        const d = result.data as { reportId?: string; cursorAgentId?: string; fixId?: string };
        emit('report:dispatched', { reportId: d.reportId, agentId: d.cursorAgentId, fixId: d.fixId });
      }
      breadcrumbs.add({
        category: 'lifecycle',
        level: 'info',
        message: `Mushi report sent (${result.data?.reportId ?? report.id})`,
      });
      // Award points for the report submission. This is client-side so
      // the activity batch is flushed on the next tick with the correct
      // user_id already set via identify(). The server awards 50 pts by
      // default (configurable via the rewards rules dashboard).
      if (!nobodys) enqueueActivity({
        action: 'report_submit',
        metadata: { category, reportId: result.data?.reportId ?? report.id },
      });
      // Bidirectional Sentry linkage. After a successful submit we tag
      // Sentry's current scope so any subsequent Sentry events show
      // the Mushi correlation (`mushi.report_id` tag) and the issue
      // page picks up a `mushi_report` context block. Wrapped in
      // `try/catch` because Sentry's globals can be in a half-bootstrap
      // state immediately after page load.
      try {
        if (config.sentry && result.data?.reportId) {
          tagSentryScope(result.data.reportId);
        }
      } catch {
        // Swallow — never break a successful submit because Sentry's
        // scope API moved between point releases.
      }
    } else if (
      result.error?.code === 'PAYLOAD_TOO_LARGE' ||
      result.error?.code === 'SERIALIZE_FAILED' ||
      // The server will never take these, and the queue deletes them at its first try (queue.ts).
      [400, 413, 422].includes(result.error?.status ?? 0)
    ) {
      // Unshrinkable even after shedding replay + screenshot (or unserialisable
      // entirely — e.g. circular ref). Drop it rather than enqueue: a
      // re-measured multi-MB body would wedge the offline queue on every sync
      // tick (the queue classifier also treats these codes as permanent as a
      // second line of defence).
      log.warn('Report too large or not valid — dropping', {
        reportId: finalReport.id,
        error: result.error,
      });
      failed();
      breadcrumbs.add({
        category: 'lifecycle',
        level: 'error',
        message: `Mushi report dropped — too large or not valid (${finalReport.id})`,
      });
      return { reportId: null, queuedOffline: false, failureKind: 'permanent', screenshotDropped };
    } else {
      const code = result.error?.code ?? '';
      const isRateLimited = code === 'HTTP_429' || code.includes('RATE_LIMIT');
      // A revoked or changed key (UW-KEY): the report is kept in the offline queue, which retries
      // with a growing wait until the page has a valid key. It used to be dropped and shown as a
      // quota or billing problem.
      // Every server key error (INVALID_API_KEY, MISSING_API_KEY) is a 401.
      const isKeyRejected =
        result.error?.status === 401 ||
        code === 'HTTP_401' ||
        code.includes('INVALID_API_KEY');
      const isQuota =
        code === 'HTTP_403' ||
        code.includes('QUOTA') ||
        code.includes('FORBIDDEN') ||
        code === 'feature_not_in_plan';
      if (isQuota && !isKeyRejected) {
        log.warn('Report rejected — credentials/quota', { reportId: finalReport.id, error: result.error });
        failed();
        return { reportId: null, queuedOffline: false, failureKind: 'quota' };
      }
      log.warn('Report failed, queuing for retry', { reportId: finalReport.id, error: result.error });
      const queued = await keepReport(finalReport, true);
      failed();
      if (!queued) return notSent('not_saved');
      const failureKind = isKeyRejected ? 'key_rejected' : isRateLimited ? 'rate_limited' : 'retrying';
      if (failureKind === 'retrying') breadcrumbs.add({
        category: 'lifecycle',
        level: 'warning',
        message: `Mushi report queued for retry (${finalReport.id})`,
      });
      return { reportId: null, queuedOffline: true, failureKind, screenshotDropped };
    }

    letGo();
    // Returning the server-confirmed id lets the widget render the
    // two-way receipt (Receipt #abc12345 + Track on Mushi link).
    const serverId = (result.data?.reportId as string | undefined) ?? report.id;
    return { reportId: serverId, queuedOffline: false, screenshotDropped };
  }

  /** Nothing of the last person stays on this browser. `token`: the reporter token that replaced theirs. */
  function forgetPerson(token = resetReporterToken(projectId)): void {
    userToken = userInfo = lastIdentifySig = pendingScreenshot = null;
    for (const k of Object.keys(customMetadata)) if (k.startsWith('user.')) delete customMetadata[k];
    updateSessionIdentity(null, token);
    updateEventIdentity(null);
    forgetRewards(projectId);
    clearTesterJwt();
    clearRunLog();
    widget.forgetPerson();
    closeNews(true);
  }
  /** What was done, logged and loaded on this page so far: the next report is another person's. */
  function clearRunLog(): void {
    for (const buffer of [breadcrumbs, timelineCap, consoleCap, networkCap]) buffer?.clear();
    if (replayCap) {
      replayCap.destroy();
      replayCap = null;
      syncCaptureModules();
    }
  }
  /** Someone signed in on this page already (kept across identifyWithToken(null)). */
  let signedInHere = false;
  /** destroy() ran: a sign-in check still in flight must not restart anything on this instance. */
  let tornDown = false;
  /** Somebody signed in: when it is not the person this browser's reports belong to, start afresh. */
  function claimReporter(kind: 'i' | 't', id: string): void {
    const earlier = signedInHere;
    signedInHere = true;
    const token = claimReporterToken(projectId, kind, id, ({ token: changed }) => {
      // Another person than the stored marks name. Their stored rewards and tester session
      // go. What this page logged is this person's, unless someone signed in here before.
      if (changed) {
        // The last person's stored rewards consent and community session go, also after destroy().
        forgetRewards(projectId);
        clearTesterJwt();
      }
      // A check that finishes after destroy() records its mark (core) but starts nothing here.
      if (tornDown) return;
      if (changed) {
        closeNews(true);
        if (earlier) clearRunLog();
        // This person's rewards start again, asking first.
        if (userInfo) wireRewardsForIdentifiedUser(userInfo.id, { email: userInfo.email, name: userInfo.name });
      }
      reportsOpened();
    });
    if (token) forgetPerson(token);
    // Closed until the check names this person: heartbeats carry this page's own token meanwhile.
    else updateSessionIdentity(undefined, getReporterToken(projectId));
  }
  /** This person's reports opened: their token, community session and inbox come back. */
  function reportsOpened(): void {
    if (!reporterConfirmed(projectId)) return;
    widget.restoreDraft();
    updateSessionIdentity(undefined, getReporterToken(projectId));
    const jwt = testerHeldBack ? readTesterJwt() : null;
    testerHeldBack = false;
    if (jwt) void loadTesterSession(jwt).catch(() => clearTesterJwt());
    const opened = shut;
    if (shut) shut = askAtIdle = false;
    // A device that knows of no report asks nothing: reports sent elsewhere show once the list is opened.
    if (opened && deviceHasReports(projectId)) return syncReporterInboxQuiet('opened');
    if (opened && updates.listenerCount()) void updates.emit();
    if (deviceHasReports(projectId) ? widget.getIsOpen() : widget.showsReports()) void widget.refreshReporterInboxQuiet();
  }

  // The SDK's methods include: captureEvent (Wave G4), the unified API for programmatic and
  // adapter-driven reports, which skips the widget, runs the same PII scrub + rate limit +
  // offline-queue path as `submit()`, and returns the server report id; the rewards program (P1);
  // product analytics (Users & Funnels); and the Reporter API (cross-platform).
  const sdk: MushiSDKInstance = {
    report(options) {
      widget.open(options);
    },

    on(event: MushiEventType, handler: MushiEventHandler) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
      return () => listeners.get(event)?.delete(handler);
    },

    setUser(user) {
      claimReporter('i', user.id);
      userInfo = user;
    },

    setMetadata(key, value) {
      customMetadata[key] = value;
    },

    setDiagnosticsProvider(provider) {
      diagnosticsProvider = provider;
    },

    setScreen(screen) {
      timelineCap.setScreen(screen);
    },

    isOpen() {
      return widget.getIsOpen();
    },

    open() {
      widget.open();
    },

    openWith(category: MushiReportCategory | string) {
      widget.open({ category });
    },

    show() {
      widget.showTrigger();
    },

    hide() {
      widget.hideTrigger();
    },

    attachTo(selectorOrElement, options) {
      return widget.attachTo(selectorOrElement, options);
    },

    setTrigger(trigger) {
      widget.setTrigger(trigger);
    },

    openReporter() {
      widget.openReporter();
    },

    close() {
      widget.close();
    },

    updateConfig(runtimeConfig) {
      applyRuntimeConfig(runtimeConfig);
      if (runtimeConfig.enabled !== false) maybeStartSessionTracking(runtimeConfig.journeys ?? null);
    },

    diagnose() {
      return runDiagnostics({
        apiEndpoint: resolveApiEndpoint(activeConfig),
        widgetMounted: widget.getIsMounted(),
        runtimeConfigLoaded,
        captureScreenshotAvailable: screenshotCap !== null,
        captureNetworkIntercepting: networkCap !== null,
        widgetDiagnostics: widget.getWidgetDiagnostics(),
      });
    },

    destroy() {
      tornDown = true;
      others++;
      endReporterRun(projectId);
      proactiveTriggers?.destroy();
      rageClickCounter?.();
      rageClickCounter = null;
      unsubRageConsent?.();
      proactiveManager?.reset();
      destroyEventTracker();
      if (typeof document !== 'undefined') document.removeEventListener('DOMContentLoaded', mountWhenReady);
      if (onPageHide) window.removeEventListener('pagehide', onPageHide);
      // Shut down on purpose: the next init must not call this run a crash.
      markRunClean?.();
      widget.destroy();
      consoleCap?.destroy();
      networkCap?.destroy();
      perfCap?.destroy();
      elementSelector?.deactivate();
      // Teardown history subscribers in REVERSE install order (LIFO).
      // Install: timeline → discovery → breadcrumbs → rewards (identify) → proactive.
      // Teardown: rewards → breadcrumbs → discovery → timeline (proactive above).
      teardownRewards();
      detachAutoBreadcrumbs?.();
      detachAutoBreadcrumbs = null;
      discoveryCap?.destroy();
      discoveryCap = null;
      timelineCap.destroy();
      uninstallHistoryPatchForce();
      // Replay capture holds rrweb MutationObservers/listeners (or the lite
      // click listener) that keep firing after teardown if not destroyed.
      replayCap?.destroy();
      replayCap = null;
      offlineQueue.stopAutoSync();
      stopReporterInboxPolling();
      unsubPageViewHistory?.();
      unsubPageViewHistory = null;
      destroySessionTracker();
      breadcrumbs.clear();
      listeners.clear();
      instance = null;
    },

    async captureEvent(input) {
      if (!rateLimiter.tryConsume()) {
        log.warn('captureEvent throttled — rate limit exceeded');
        return null;
      }
      const description = piiScrubber.scrub(preFilter.truncate(input.description));
      const category = input.category ?? 'bug';
      // Only a person picks a type of their own: an automatic report never makes a device ask for news.
      const byPerson = !!input.userCategory;
      const sentryCtx = config.sentry ? captureSentryContext(config.sentry) : undefined;
      const captureBreadcrumbs = scrubBreadcrumbsForWire(breadcrumbs.getAll());
      // Sticky tags merge with per-call `input.tags` — call-site wins
      // when both supply the same key. Keeps adapters that already
      // pass per-event tags compatible while letting hosts set
      // app-wide defaults via `setTag()`. We then run the same
      // PII scrubber over string values so secrets a host accidentally
      // shoved into a tag (e.g. `Mushi.setTag('email', user.email)`)
      // never hit the wire.
      const mergedTags = scrubTagsForWire(
        Object.keys(stickyTags).length === 0 && !input.tags
          ? undefined
          : { ...stickyTags, ...(input.tags ?? {}) },
      );
      const sentryCtxScrubbed = scrubSentryForWire(sentryCtx);
      const capturedEnvironment = captureEnvironment();
      const timeline = timelineCap.getEntries();
      // Only now: a large picture takes a moment, and the page may have moved on by then.
      const picture = await pictureForWire(input.screenshotDataUrl);
      // A sign-in still being checked may replace the last person's token: wait for it.
      await reporterSettled(projectId);
      const report: MushiReport = {
        id: newUuid(),
        projectId: config.projectId,
        category,
        ...(byPerson ? { userCategory: input.userCategory } : {}),
        description,
        ...(picture ? { screenshotDataUrl: picture } : {}),
        environment: capturedEnvironment,
        timeline,
        metadata: {
          ...(input.metadata ?? {}),
          ...(userInfo ? { user: userInfo } : {}),
          ...(input.error ? { error: input.error } : {}),
          ...(input.severity ? { severity: input.severity } : {}),
          ...(input.component ? { component: input.component } : {}),
          ...(input.source ? { source: input.source } : { source: 'captureEvent' }),
          ...noWithReport(projectId, userInfo?.id),
        },
        ...(captureBreadcrumbs.length > 0 ? { breadcrumbs: captureBreadcrumbs } : {}),
        ...(mergedTags && Object.keys(mergedTags).length > 0 ? { tags: mergedTags } : {}),
        ...(sentryCtxScrubbed ? { sentryContext: sentryCtxScrubbed } : {}),
        sessionId: getSessionId(),
        reporterToken: getReporterToken(projectId),
        appVersion: resolveReportAppVersion(activeConfig, capturedEnvironment),
        sdkPackage: MUSHI_SDK_PACKAGE,
        sdkVersion: MUSHI_SDK_VERSION,
        sentryEventId: sentryCtx?.eventId,
        sentryReplayId: sentryCtx?.replayId,
        createdAt: new Date().toISOString(),
      };
      // An automatic report has nobody waiting for its answer: it goes at once.
      const nobodys = byPerson && await waitForPerson(report);
      const finalReport = await throughSendHook(activeConfig, report);
      if (!finalReport) return null;
      emit('report:submitted', { reportId: finalReport.id });
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (await keepReport(finalReport, byPerson)) emit('report:queued', { reportId: finalReport.id });
        else emit('report:failed', { reportId: finalReport.id, error: NOT_SAVED });
        return null;
      }
      const { result: res, report: sent } = await sendWithinLimit(finalReport, nobodys);
      if (res.ok) {
        emit('report:sent', { reportId: res.data?.reportId });
        if (byPerson) personReportSent();
        try {
          if (config.sentry && res.data?.reportId) tagSentryScope(res.data.reportId);
        } catch {
          // Swallow.
        }
        return res.data?.reportId ?? null;
      }
      await keepReport(sent, byPerson);
      emit('report:failed', { reportId: finalReport.id, error: res.error });
      return null;
    },

    async captureException(error, options) {
      const normalised = normaliseThrown(error);
      // denyUrls / allowUrls match where it threw, as for automatic capture:
      // an explicit metadata.filename, else the stack's innermost frame.
      const filename =
        typeof options?.metadata?.filename === 'string'
          ? options.metadata.filename
          : scriptUrlFromStack(normalised.stack);
      if (
        shouldDropCapturedError({
          message: normalised.message,
          filename,
          ignoreErrors: activeConfig.ignoreErrors,
          denyUrls: activeConfig.denyUrls,
          allowUrls: activeConfig.allowUrls,
        })
      ) {
        return null;
      }
      // Drop a breadcrumb at the call site so this exception shows up
      // in Mushi's own timeline even if the report itself is rate-limited
      // or rejected by the pre-filter — losing the report shouldn't lose
      // the trace.
      breadcrumbs.add({
        category: 'lifecycle',
        level: 'error',
        message: `Mushi.captureException(${normalised.name}): ${normalised.message}`,
        ...(normalised.stack ? { data: { stack: normalised.stack.slice(0, 500) } } : {}),
      });
      const description =
        options?.description?.trim() ||
        `${normalised.name}: ${normalised.message}` ||
        'Uncaught exception';
      return sdk.captureEvent({
        description,
        category: options?.category ?? 'bug',
        severity: options?.severity ?? 'high',
        ...(options?.component ? { component: options.component } : {}),
        ...(options?.tags ? { tags: options.tags } : {}),
        source: options?.source ?? 'captureException',
        error: {
          name: normalised.name,
          message: normalised.message,
          ...(normalised.stack ? { stack: normalised.stack } : {}),
        },
        metadata: {
          ...(options?.metadata ?? {}),
          ...(normalised.cause ? { cause: normalised.cause } : {}),
        },
      });
    },

    identify(userId, traits) {
      // Dedupe: re-identifying the same user with the same traits re-renders
      // the widget and refetches rewards/inbox. Hosts that call identify() on
      // every focus / visibilitychange / auth re-check would otherwise thrash
      // the API and flash the banner. Skip when nothing changed.
      const sig = `${userId}::${traits ? JSON.stringify(traits) : ''}`;
      if (sig === lastIdentifySig) return;
      claimReporter('i', userId);
      lastIdentifySig = sig;

      userInfo = { id: userId, ...(traits?.email ? { email: traits.email } : {}), ...(traits?.name ? { name: traits.name } : {}) };
      widget.setIdentifiedUser(
        (userInfo.name || userInfo.email) ? { name: userInfo.name, email: userInfo.email } : null,
      );
      syncReporterChannels();
      if (traits) {
        for (const [k, v] of Object.entries(traits)) {
          if (k !== 'email' && k !== 'name') customMetadata[`user.${k}`] = v;
        }
      }
      breadcrumbs.add({
        category: 'lifecycle',
        level: 'info',
        message: 'Mushi.identify()',
      });
      // Stitch anonymous analytics history to the person (Users & Funnels).
      updateEventIdentity(userId, traits ?? null);

      // Wire rewards program when enabled
      wireRewardsForIdentifiedUser(
        userId,
        traits
          ? {
              email: traits.email as string | undefined,
              name: traits.name as string | undefined,
              provider: traits.provider as string | undefined,
            }
          : undefined,
      );
    },

    identifyWithToken(token) {
      if (token && typeof token === 'string') {
        const claims = parseIdentityToken(token);
        if (claims?.sub) claimReporter('t', claims.sub);
        userToken = token;
        if (claims?.sub) {
          // Dedupe: when the same user re-mints a token (e.g. the host
          // refreshes it on focus / before expiry), keep the fresh token for
          // server trust (already assigned above) but skip the widget
          // re-render + rewards refetch that would flash the inbox. This is the
          // native/Capacitor analogue of the identify() storm.
          if (userInfo?.id === claims.sub) {
            breadcrumbs.add({ category: 'lifecycle', level: 'info', message: 'Mushi.identifyWithToken() refreshed' });
            return;
          }
          // Propagate identity to session tracker so subsequent heartbeats
          // carry the user_id_hash and the activity dashboard can show the
          // identified vs anonymous split. `sub` is the host's own user id
          // (often an email), so only its SHA-256 leaves the device — the
          // same hash discovery events carry. Dropped if the user changed
          // while hashing, or the instance was destroyed meanwhile.
          const sub = claims.sub;
          void sha256Hex(sub)
            .then((hash) => { if (!tornDown && userInfo?.id === sub) updateSessionIdentity(hash); })
            .catch(() => { /* no identity beats a raw one */ });
          // Hydrate display identity from the (unverified) claims so the
          // widget can greet the user; the server re-verifies for trust.
          userInfo = {
            id: claims.sub,
            ...(claims.email ? { email: claims.email } : {}),
            ...(claims.name ? { name: claims.name } : {}),
          };
          widget.setIdentifiedUser(
            (userInfo.name || userInfo.email) ? { name: userInfo.name, email: userInfo.email } : null,
          );
          wireRewardsForIdentifiedUser(userInfo.id, {
            email: userInfo.email,
            name: userInfo.name,
          });
        }
        breadcrumbs.add({ category: 'lifecycle', level: 'info', message: 'Mushi.identifyWithToken()' });
      } else {
        // A failed token refresh or a sign-out: the reports stay closed until a sign-in
        // names this person again. Nothing is forgotten, so a refresh keeps this run's log;
        // another person signing in next is a new person and forgets the last one.
        unconfirmReporter(projectId);
        userToken = userInfo = lastIdentifySig = null;
        for (const k of Object.keys(customMetadata)) if (k.startsWith('user.')) delete customMetadata[k];
        updateSessionIdentity(null);
        updateEventIdentity(null);
        teardownRewards();
        widget.closePerson();
        if (!reporterConfirmed(projectId)) closeNews();
        testerHeldBack = true;
        breadcrumbs.add({ category: 'lifecycle', level: 'info', message: 'Mushi.identifyWithToken(null)' });
      }
    },

    reset() {
      forgetPerson();
    },

    publishPageContext(context) {
      currentPageContext = context && context.route ? context : null;
    },

    openAssistant() {
      widget.openAssistantTab();
    },

    addBreadcrumb(crumb) {
      breadcrumbs.add(crumb);
    },

    getBreadcrumbs() {
      return breadcrumbs.getAll();
    },

    setTag(key, value) {
      if (typeof key !== 'string' || key.length === 0) return;
      stickyTags[key] = value;
    },

    setTags(tags) {
      if (!tags || typeof tags !== 'object') return;
      for (const [k, v] of Object.entries(tags)) {
        if (typeof k === 'string' && k.length > 0) {
          stickyTags[k] = v;
        }
      }
    },

    clearTag(key) {
      if (typeof key === 'string' && key.length > 0) {
        delete stickyTags[key];
        return;
      }
      // No-arg variant: clear every sticky tag (used in test teardown
      // and on app-level "logout" handlers).
      for (const k of Object.keys(stickyTags)) delete stickyTags[k];
    },


    async getReputation() {
      if (!userInfo?.id) return null;
      const res = await apiClient.getMyPoints(userInfo.id);
      if (!res.ok) return null;
      return {
        totalPoints: (res.data as { total_points: number }).total_points ?? 0,
        points30d: (res.data as { points_30d: number }).points_30d ?? 0,
        reputation: 1.0,
        confirmedBugs: 0,
        totalReports: 0,
      };
    },

    async getTier() {
      if (!userInfo?.id) return null;
      return getRewardsTier(userInfo.id);
    },

    recordActivity(action, metadata) {
      if (!activeConfig.rewards?.enabled) return;
      enqueueActivity({ action, metadata });
    },

    setRewardsConsent(state, opts) {
      setRewardsConsent(projectId, state, { textVersion: opts?.textVersion });
    },


    track(event, properties) {
      return trackEvent(event, properties);
    },

    setConsent(state) {
      consentHere = state;
      setEventConsent(state);
      if (state === 'granted') discoveryCap?.flushNow();
    },

    getAnonymousId() {
      return getEventAnonymousId();
    },

    pulseTrigger() {
      widget.pulseTrigger?.();
    },


    async listMyReports(): Promise<MushiReporterReport[]> {
      const result = await apiClient.listReporterReports(await reporterTokenForProject());
      if (!result.ok) return [];
      return result.data?.reports ?? [];
    },

    async listMyComments(reportId: string): Promise<MushiReporterComment[]> {
      const result = await apiClient.listReporterComments(reportId, await reporterTokenForProject());
      if (!result.ok) return [];
      return result.data?.comments ?? [];
    },

    async replyToReport(reportId: string, body: string): Promise<MushiReporterComment | null> {
      const result = await apiClient.replyToReporterReport(reportId, await reporterTokenForProject(), body);
      if (!result.ok) return null;
      return result.data?.comment ?? null;
    },

    async submitFeedbackSignal(reportId: string, signal: string, note?: string): Promise<Record<string, unknown> | null> {
      const result = await apiClient.replyToReporterReport(reportId, await reporterTokenForProject(), note ?? '', signal);
      if (!result.ok) return null;
      return result.data?.feedback ?? null;
    },

    async reopenReport(reportId: string, note?: string): Promise<Record<string, unknown> | null> {
      const result = await apiClient.reopenReporterReport(reportId, await reporterTokenForProject(), note);
      if (!result.ok) return null;
      return result.data?.outcome ?? null;
    },

    openMyReports() {
      widget.recorderOpenMyReports();
    },

    getReporterUpdates: updates.emit,

    async markReportRead(reportId) {
      const read = await updates.read(reportId);
      return read ? read.unread_total ?? 0 : null;
    },

    onReporterUpdate: updates.subscribe,

    async getNotificationPrefs() {
      const res = await rc.getPrefs(await reporterTokenForProject());
      return res.ok ? res.data ?? null : null;
    },

    setNotificationPrefs: async (update) => rc.setPrefs(await reporterTokenForProject(), update),

    async subscribeReporterPush() {
      const sw = activeConfig.notifications?.webPush;
      // The permission prompt needs the click's user activation, so use the
      // key runtime config already delivered; fetch only as a last resort.
      let key = reporterOffer?.vapidPublicKey ?? null;
      if (sw && !key) {
        const cfg = await apiClient.getSdkConfig();
        key = cfg.ok ? cfg.data?.reporter?.vapidPublicKey ?? null : null;
      }
      return subscribeBrowserPush(rc, reporterTokenForProject, sw ? sw.serviceWorkerPath : null, key);
    },

    async getHallOfFame(limit = 20): Promise<MushiHallOfFameEntry[]> {
      const result = await apiClient.getHallOfFame(limit);
      if (!result.ok) return [];
      const raw = result.data as { data?: MushiHallOfFameEntry[] } | undefined;
      return raw?.data ?? [];
    },
  };

  if (typeof globalThis !== 'undefined' && (bootstrapConfig.debug ?? false)) {
    exposeMarketingRecorder(widget);
  }

  // Sentry-spec-1.0 `onCrashedLastRun` (introduced in v1.4):
  // detect whether the *previous* tab session ended cleanly. We mark a
  // sentinel in localStorage on init and clear it on `pagehide`. If we
  // see a stale sentinel on the next init, the previous session ended
  // without a clean unload → host app may want to surface "Tell us
  // what went wrong?". We never auto-open the widget; copy + timing
  // are the host's call.
  // Wrapped in try/catch because privacy-mode browsers throw on every
  // localStorage access and we must not break SDK init.
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    const SENTINEL_KEY = 'mushi:last-run';
    let crashed: boolean | null = null;
    try {
      const previous = localStorage.getItem(SENTINEL_KEY);
      // First-ever load (or cleared storage): null. Otherwise, an
      // `unfinished` value means the prior tab didn't reach pagehide.
      crashed = previous === null ? null : previous === 'unfinished';
      localStorage.setItem(SENTINEL_KEY, 'unfinished');
    } catch {
      // localStorage unavailable (Safari private mode, file://). Hook
      // gets `null` so the host knows we couldn't determine state.
      crashed = null;
    }
    try {
      // pagehide fires on tab close, navigation, and bfcache freeze.
      // It's the only reliably-fired end-of-session event in 2026 —
      // browsers stopped guaranteeing `beforeunload`/`unload` years
      // ago. Listener is `{ once: false }` because bfcache may resume
      // the same page later and we want a fresh sentinel each time.
      markRunClean = () => {
        try { localStorage.setItem(SENTINEL_KEY, 'clean'); } catch { /* noop */ }
      };
      onPageHide = () => {
        markRunClean?.();
        markPageUnloading();
        flushLastOutboundOnUnload();
      };
      window.addEventListener('pagehide', onPageHide);
    } catch { /* noop — addEventListener never actually throws on Window */ }
    if (typeof bootstrapConfig.onCrashedLastRun === 'function') {
      try {
        bootstrapConfig.onCrashedLastRun(crashed as boolean);
      } catch (err) {
        log.warn('onCrashedLastRun hook threw', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  // Error isolation: a host app must NEVER break because a Mushi call threw
  // (a malformed build, an unexpected DOM/SDK state, a rejected network call in
  // a fire-and-forget handler). Wrap every public method so a throw / rejection
  // is logged + breadcrumbed and swallowed, returning a type-safe fallback.
  // Non-void methods need a real fallback so the host doesn't choke on
  // `undefined` (e.g. `.map` over a list); everything else returns void.
  // The reporter-channel calls never reject (they resolve { ok: false } / null).
  const PUBLIC_API_FALLBACKS: Record<string, unknown> = {
    on: () => {}, // returns a no-op unsubscribe
    // mushi-mushi-allowlist: no-op unsubscribe
    onReporterUpdate: () => {},
    isOpen: false,
    getBreadcrumbs: [],
    captureEvent: null,
    captureException: null,
    getReputation: null,
    getTier: null,
    listMyReports: [],
    listMyComments: [],
    getHallOfFame: [],
    replyToReport: null,
    submitFeedbackSignal: null,
    reopenReport: null,
  };
  const noteSdkError = (method: string, err: unknown): void => {
    const message = err instanceof Error ? err.message : String(err);
    log.debug(`Mushi.${method}() failed (swallowed)`, { error: message });
    try {
      breadcrumbs.add({ category: 'custom', level: 'warning', message: `mushi.${method}() threw`, data: { error: message } });
    } catch { /* breadcrumb buffer must never re-throw */ }
  };
  const isolatePublicApi = (raw: MushiSDKInstance): MushiSDKInstance =>
    new Proxy(raw, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        const method = String(prop);
        // Resolve the fallback lazily so the only non-void method not in the
        // static map — diagnose() — returns a structurally-valid
        // MushiDiagnosticsResult (via diagnoseWithoutInstance) instead of
        // `undefined`, which a host doing `(await diagnose()).ok` would choke on.
        const resolveFallback = (): unknown =>
          method === 'diagnose'
            ? diagnoseWithoutInstance()
            : method in PUBLIC_API_FALLBACKS
              ? PUBLIC_API_FALLBACKS[method]
              : undefined;
        return (...args: unknown[]): unknown => {
          try {
            const result = (value as (...a: unknown[]) => unknown).apply(target, args);
            if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
              return (result as Promise<unknown>).catch((err) => {
                noteSdkError(method, err);
                return resolveFallback();
              });
            }
            return result;
          } catch (err) {
            noteSdkError(method, err);
            return resolveFallback();
          }
        };
      },
    });

  publicHandle = isolatePublicApi(sdk);
  return publicHandle;
}

function resolveApiEndpoint(config: Pick<MushiConfig, 'apiEndpoint'>): string {
  return config.apiEndpoint ?? DEFAULT_API_ENDPOINT;
}

/**
 * ADR 0122: while the widget is paused on this device, each page load reads
 * the config once (no HTTP cache). A config without the pause clears it, so the
 * next load mounts; one that still pauses renews it; a failed read changes
 * nothing (the remembered pause expires after 24 h). Never throws.
 */
function recheckWidgetPause(config: MushiConfig): void {
  try {
    const cfg = expandPreset(config);
    const client = createApiClient({
      projectId: cfg.projectId,
      apiKey: cfg.apiKey,
      ...(cfg.apiEndpoint ? { apiEndpoint: cfg.apiEndpoint } : {}),
      ...(cfg.tunnel ? { tunnel: cfg.tunnel } : {}),
      maxRetries: 0,
      sdkPackage: MUSHI_SDK_PACKAGE,
      sdkVersion: MUSHI_SDK_VERSION,
    });
    client
      .getSdkConfig({ fresh: true })
      .then((result) => {
        if (!result.ok || !result.data) return;
        if (pausedForVersion(result.data.paused, MUSHI_SDK_VERSION)) writeWidgetPause(cfg.projectId);
        else clearWidgetPause(cfg.projectId);
      })
      .catch(() => {});
  } catch {
    // A bad config never throws from init; the pause simply expires.
  }
}

function shouldUseRuntimeConfig(config: MushiConfig): boolean {
  // Workstream B fix: fetch runtime config everywhere by default — including
  // localhost dev and HTTP origins. The previous behaviour skipped the fetch
  // when the *API endpoint* itself was localhost, which silently dropped
  // console-managed appearance (trigger/banner) on self-hosted dev stacks and
  // forced apps to hand-wire `setTrigger('banner')`. The only opt-out is the
  // explicit `runtimeConfig: false` (fully static/offline deployments); a
  // failed fetch (e.g. dev server down) still degrades gracefully to the
  // cached config + bootstrap defaults.
  return config.runtimeConfig !== false;
}

async function runDiagnostics(options: {
  apiEndpoint: string;
  widgetMounted: boolean;
  runtimeConfigLoaded: boolean;
  captureScreenshotAvailable: boolean;
  captureNetworkIntercepting: boolean;
  widgetDiagnostics?: {
    widgetHostPointerSafe: boolean;
    widgetHostBounds: { width: number; height: number } | null;
    widgetSuppressed: boolean;
    bannerRendered: boolean;
    warnings?: string[];
  };
}): Promise<MushiDiagnosticsResult> {
  const endpoint = await probeApiEndpoint(options.apiEndpoint);
  return {
    apiEndpointReachable: endpoint.reachable,
    cspAllowsEndpoint: endpoint.cspAllowed,
    widgetMounted: options.widgetMounted,
    shadowDomAvailable: typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.attachShadow === 'function',
    dialogSupported: typeof HTMLDialogElement !== 'undefined',
    runtimeConfigLoaded: options.runtimeConfigLoaded,
    captureScreenshotAvailable: options.captureScreenshotAvailable,
    captureNetworkIntercepting: options.captureNetworkIntercepting,
    sdkVersion: MUSHI_SDK_VERSION,
    widgetHostPointerSafe: options.widgetDiagnostics?.widgetHostPointerSafe ?? false,
    widgetHostBounds: options.widgetDiagnostics?.widgetHostBounds ?? null,
    widgetSuppressed: options.widgetDiagnostics?.widgetSuppressed ?? false,
    bannerRendered: options.widgetDiagnostics?.bannerRendered ?? false,
    warnings: options.widgetDiagnostics?.warnings ?? [],
  };
}

async function diagnoseWithoutInstance(): Promise<MushiDiagnosticsResult> {
  return {
    apiEndpointReachable: false,
    cspAllowsEndpoint: false,
    widgetMounted: false,
    shadowDomAvailable: typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.attachShadow === 'function',
    dialogSupported: typeof HTMLDialogElement !== 'undefined',
    runtimeConfigLoaded: false,
    captureScreenshotAvailable: false,
    captureNetworkIntercepting: false,
    sdkVersion: MUSHI_SDK_VERSION,
    widgetHostPointerSafe: false,
    widgetHostBounds: null,
    widgetSuppressed: false,
    bannerRendered: false,
  };
}

async function probeApiEndpoint(apiEndpoint: string): Promise<{ reachable: boolean; cspAllowed: boolean }> {
  if (typeof fetch === 'undefined') return { reachable: false, cspAllowed: false };
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 3_000) : null;
  try {
    const response = await fetch(`${apiEndpoint.replace(/\/$/, '')}/health`, {
      method: 'GET',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
      [MUSHI_INTERNAL_INIT_MARKER]: 'diagnose',
    } as RequestInit & { [MUSHI_INTERNAL_INIT_MARKER]?: 'diagnose' });
    return { reachable: response.ok, cspAllowed: true };
  } catch {
    return { reachable: false, cspAllowed: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function runtimeConfigCacheKey(projectId: string): string {
  return `mushi:sdk-config:${projectId}`;
}

function sdkVersionCacheKey(packageName: string): string {
  return `mushi:sdk-version:${packageName}`;
}

function readCachedRuntimeConfig(projectId: string): MushiRuntimeSdkConfig | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(runtimeConfigCacheKey(projectId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { config?: MushiRuntimeSdkConfig };
    return parsed.config ?? null;
  } catch {
    return null;
  }
}

function cacheRuntimeConfig(projectId: string, config: MushiRuntimeSdkConfig): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(runtimeConfigCacheKey(projectId), JSON.stringify({
      cachedAt: Date.now(),
      config,
    }));
  } catch {
    // Storage can be unavailable in private/restricted contexts.
  }
}

function clearCachedRuntimeConfig(projectId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(runtimeConfigCacheKey(projectId));
  } catch {
    // Storage can be unavailable in private/restricted contexts.
  }
}

function readCachedSdkVersion(packageName: string): MushiSdkVersionInfo | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(sdkVersionCacheKey(packageName));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { cachedAt?: number; data?: MushiSdkVersionInfo };
    if (!parsed.data || !parsed.cachedAt || Date.now() - parsed.cachedAt > 86_400_000) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function cacheSdkVersion(packageName: string, data: MushiSdkVersionInfo): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(sdkVersionCacheKey(packageName), JSON.stringify({
      cachedAt: Date.now(),
      data,
    }));
  } catch {
    // Storage can be unavailable in private/restricted contexts.
  }
}

function isVersionOlder(current: string, latest: string): boolean {
  const currentParts = parseVersion(current);
  const latestParts = parseVersion(latest);
  for (let i = 0; i < Math.max(currentParts.length, latestParts.length); i++) {
    const cur = currentParts[i] ?? 0;
    const next = latestParts[i] ?? 0;
    if (cur < next) return true;
    if (cur > next) return false;
  }
  return false;
}

function parseVersion(version: string): number[] {
  return version
    .split(/[.-]/)
    .map((part) => Number.parseInt(part, 10))
    .filter((part) => Number.isFinite(part));
}

function createNoopInstance(): MushiSDKInstance {
  return {
    report: () => {},
    on: () => () => {},
    setUser: () => {},
    setMetadata: () => {},
    setDiagnosticsProvider: () => {},
    setScreen: () => {},
    isOpen: () => false,
    open: () => {},
    close: () => {},
    updateConfig: () => {},
    diagnose: diagnoseWithoutInstance,
    openWith: () => {},
    show: () => {},
    hide: () => {},
    attachTo: () => () => {},
    setTrigger: () => {},
    openReporter: () => {},
    destroy: () => {
      instance = null;
    },
    captureEvent: async () => null,
    captureException: async () => null,
    identify: () => {},
    identifyWithToken: () => {},
    reset: () => {},
    publishPageContext: () => {},
    openAssistant: () => {},
    addBreadcrumb: () => {},
    getBreadcrumbs: () => [],
    setTag: () => {},
    setTags: () => {},
    clearTag: () => {},
    getReputation: async () => null,
    getTier: async () => null,
    recordActivity: () => {},
    setRewardsConsent: () => {},
    track: () => false,
    setConsent: () => {},
    getAnonymousId: () => null,
    pulseTrigger: () => {},
    listMyReports: async () => [],
    listMyComments: async () => [],
    replyToReport: async () => null,
    submitFeedbackSignal: async () => null,
    reopenReport: async () => null,
    openMyReports: () => {},
    getHallOfFame: async () => [],
    getReporterUpdates: async () => null,
    markReportRead: async () => null,
    onReporterUpdate: () => () => {},
    getNotificationPrefs: async () => null,
    setNotificationPrefs: async () => ({ ok: false }),
    subscribeReporterPush: async () => ({ ok: false, reason: 'off' }),
  };
}

/**
 * Auto-breadcrumb installer — attaches passive listeners that turn
 * common host-app signals into Mushi breadcrumbs without the host
 * lifting a finger.
 *
 *   - Route changes via `popstate` and the `history.pushState` /
 *     `replaceState` patches that single-page apps already trigger.
 *   - `console.error` and `console.warn` callsites — distinct from
 *     the existing `console-capture` (which mirrors the *content* of
 *     console for the report's `consoleLogs` array; breadcrumbs
 *     capture only that an error happened, what file/line, and one
 *     short message).
 *   - `[data-testid]` clicks anywhere on the page — testids are the
 *     same identifiers the v2 inventory + Triage LLM grounds against,
 *     so a breadcrumb of `clicked checkout-submit` is dramatically
 *     more useful for triage than `clicked button.btn-primary`.
 *
 * Returns a teardown closure that detaches every listener. We keep
 * the closure in scope of `createInstance` so `Mushi.destroy()` can
 * call it before re-init — without this, dev-mode HMR would tail a
 * fresh listener stack on every reload.
 */
function installAutoBreadcrumbs(buffer: BreadcrumbBuffer, textOf: (el: Element) => string | undefined): () => void {
  if (typeof window === 'undefined') return () => {};
  const cleanups: Array<() => void> = [];

  // 1) Route changes — covers SSR-hydrated SPAs (Next, Remix, SvelteKit)
  // and old-school history-pushed apps. We patch the prototype methods
  // because most SPA frameworks call them directly instead of dispatching
  // an event the host could subscribe to.
  try {
    const dispatchRouteChange = (kind: 'pushState' | 'replaceState' | 'popstate') => {
      buffer.add({
        category: 'navigation',
        level: 'info',
        message: `${kind}: ${window.location.pathname}`,
        data: { url: window.location.href, kind },
      });
    };

    const unsubHistory = subscribeHistory({
      onPush: () => dispatchRouteChange('pushState'),
      onReplace: () => dispatchRouteChange('replaceState'),
      onPop: () => dispatchRouteChange('popstate'),
    });
    cleanups.push(unsubHistory);
  } catch {
    // History API unavailable (some sandboxed iframes) — skip silently.
  }

  // 2) `console.error` and `console.warn` — wrap *only* these two so
  // we don't add overhead to `console.log` on the hot path. The
  // `console-capture` module already mirrors content; this layer
  // adds a "something went wrong" beat to the breadcrumb timeline.
  try {
    const origError = console.error;
    const origWarn = console.warn;
    const errorWrapper = function (this: typeof console, ...args: unknown[]) {
      try {
        buffer.add({
          category: 'console',
          level: 'error',
          message: args.map(stringifyConsoleArg).join(' '),
        });
      } catch {
        // Swallow.
      }
      return origError.apply(this, args as Parameters<typeof origError>);
    };
    const warnWrapper = function (this: typeof console, ...args: unknown[]) {
      try {
        buffer.add({
          category: 'console',
          level: 'warning',
          message: args.map(stringifyConsoleArg).join(' '),
        });
      } catch {
        // Swallow.
      }
      return origWarn.apply(this, args as Parameters<typeof origWarn>);
    };
    console.error = errorWrapper as typeof console.error;
    console.warn = warnWrapper as typeof console.warn;
    cleanups.push(() => {
      // Identity-check before restoring — prevents clobbering another tool
      // that may have wrapped console.error/warn after us.
      if (console.error === errorWrapper) console.error = origError;
      if (console.warn === warnWrapper) console.warn = origWarn;
    });
  } catch {
    // Console patching can fail in locked-down environments — non-fatal.
  }

  // 3) `[data-testid]` clicks — capture the testid, the tag name, and
  // the visible text (capped) so a breadcrumb of "clicked submit-cta
  // — Buy now" tells the triage path what the user just touched
  // without leaking arbitrary innerHTML.
  try {
    const onClick = (ev: MouseEvent) => {
      try {
        const target = ev.target;
        if (!(target instanceof Element)) return;
        let cur: Element | null = target;
        let hops = 0;
        while (cur && hops < 10) {
          const tid = cur.getAttribute('data-testid');
          if (tid) {
            const text = textOf(cur);
            buffer.add({
              category: 'ui.click',
              level: 'info',
              message: `clicked ${tid}${text ? ` — ${text}` : ''}`,
              data: { testid: tid, tag: cur.tagName.toLowerCase() },
            });
            return;
          }
          cur = cur.parentElement;
          hops++;
        }
      } catch {
        // Swallow — listener errors must never propagate.
      }
    };
    document.addEventListener('click', onClick, { passive: true, capture: true });
    cleanups.push(() => document.removeEventListener('click', onClick, true));
  } catch {
    // Swallow.
  }

  return () => {
    for (const c of cleanups) {
      try {
        c();
      } catch {
        // Swallow.
      }
    }
  };
}

/**
 * Coerce arbitrary console arguments to a short string for breadcrumb
 * messages. Errors get their `name + message`; objects get JSON-encoded
 * with a 200-char cap; everything else is `String(...)` truncated to
 * 200 chars. We never invoke a `toString` that throws — failures fall
 * back to the type label.
 */
function stringifyConsoleArg(arg: unknown): string {
  try {
    if (arg instanceof Error) {
      return `${arg.name}: ${arg.message}`;
    }
    if (typeof arg === 'object' && arg !== null) {
      const json = JSON.stringify(arg);
      return json.length > 200 ? `${json.slice(0, 200)}…` : json;
    }
    const s = String(arg);
    return s.length > 200 ? `${s.slice(0, 200)}…` : s;
  } catch {
    return `[${typeof arg}]`;
  }
}
