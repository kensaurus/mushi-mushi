/**
 * FILE: provider.tsx
 * PURPOSE: React context provider that initialises capture pipeline and renders widget UI
 *
 * OVERVIEW:
 * - Creates MushiContext with open/close/submitReport/capture accessors
 * - Sets up console + network capture on mount, tears down on unmount
 * - Renders MushiBottomSheet and (optionally) MushiFloatingButton as siblings of children
 * - widget.trigger controls auto-UI: 'button'/'both'/'auto'/'edge-tab' show the FAB,
 *   'banner' shows the banner, 'manual'/'hidden'/'attach' show nothing
 *
 * DEPENDENCIES:
 * - ./capture/* for console, network, device info
 * - ./storage/async-storage-queue for offline queue
 * - ./components/MushiBottomSheet, ./components/MushiFloatingButton
 *
 * USAGE:
 * - Wrap app root: <MushiProvider projectId="…" apiKey="…">{children}</MushiProvider>
 * - Programmatic: const mushi = useMushi(); mushi.open()
 *
 * TECHNICAL DETAILS:
 * - open() / close() toggle `sheetVisible` state which drives the bottom sheet
 * - MushiRNConfig.widget.trigger: 'button' (default) | 'shake' | 'both' | 'manual' | 'auto'
 *   | 'banner' | 'edge-tab' | 'hidden' | 'attach'
 * - MushiRNConfig.widget.buttonPosition: 'bottom-right' (default) | 'bottom-left'
 *
 * NOTES:
 * - Shake installs lazily through expo-sensors when available.
 * - submitReport flushes captured logs at call-time, then enqueues on failure
 */

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
  type ReactNode,
} from 'react'
import { AppState, Platform } from 'react-native'
import {
  createApiClient,
  createBreadcrumbBuffer,
  DEFAULT_API_ENDPOINT,
  newUuid,
  parseIdentityToken,
  scrubPii,
  type MushiReport,
  type MushiApiClient,
  type MushiBreadcrumb,
  type MushiTimelineEntry,
  type BreadcrumbBuffer,
  type MushiRewardsConfig,
  type MushiReputationResult,
  type MushiTierResult,
  type MushiReporterReport,
  type MushiReporterComment,
  type MushiHallOfFameEntry,
  type MushiPageContext,
  type MushiAssistantReply,
  type MushiPropertyValue,
  type MushiApiResponse,
} from '@mushi-mushi/core'
import { collectDiagnostics, type MushiDiagnosticsProvider } from '@mushi-mushi/core/diagnostics'
import {
  createReporterUpdateHub,
  reporterChannels,
  type MushiReporterNotificationPrefs,
  type MushiReporterPrefsUpdate,
  type MushiReporterReportDetail,
  type MushiReporterUpdates,
} from '@mushi-mushi/core/reporter-channels'
import { reporterShouldShowToast, reporterToastMessage, reporterToastNews, reporterToastReportId } from '@mushi-mushi/core/reporter-ui'
import { readReporterFlag, writeReporterFlag } from './storage/reporter-flags'
import { registerRNInstance } from './instance'
import { MushiUpdateToast } from './components/MushiUpdateToast'
import { resolveExpoSensors, resolveNetInfo, resolveViewShot } from './optional-modules'
import { setupConsoleCapture } from './capture/console-capture'
import { setupNetworkCapture } from './capture/network-capture'
import { getDeviceInfo } from './capture/device-info'
import { getDeviceFingerprintHash } from './capture/fingerprint'
import { AsyncStorageQueue } from './storage/async-storage-queue'
import { loadReporterToken, saveReporterToken } from './storage/secure-storage'
import { createReporterOwner, type ReporterOwner } from './storage/reporter-owner'
import { createRNRewards, type RNRewards } from './rewards'
import { MushiBottomSheet } from './components/MushiBottomSheet'
import { MushiFloatingButton } from './components/MushiFloatingButton'
import { MushiBanner } from './components/MushiBanner'
import { createRNEventTracker, type RNAnalyticsConfig, type RNEventTracker } from './analytics/event-tracker'
import { createRNSessionTracker, type RNSessionTracker } from './analytics/session-tracker'
import { createRecordingCheck } from './analytics/visit-recording'
import { MUSHI_SDK_PACKAGE, MUSHI_SDK_VERSION } from './version'
import type { MushiRNTheme } from './theme'
import { mergeRuntimeWidget } from './runtime-widget'
import { getLocale } from '@mushi-mushi/web/i18n'
import { widgetLocale } from './locale'
import type { MushiRuntimeSdkConfig } from '@mushi-mushi/core'

export interface MushiRNConfig {
  projectId: string
  apiKey: string
  /** @deprecated Prefer `apiEndpoint` — kept for backward compatibility */
  endpoint?: string
  /** Canonical Mushi API base URL (e.g. https://xyz.supabase.co/functions/v1/api) */
  apiEndpoint?: string
  /**
   * Your app's version, stored on `reports.app_version` (e.g. `"1.22.59 (1084)"`).
   * Without it the SDK reads the native version (expo-application, or
   * react-native-device-info); it never uses the OS version.
   */
  appVersion?: string
  /** Lifecycle callbacks for host-app integration (replaces polling in HHTP etc.) */
  callbacks?: {
    onReportSubmitted?: (reportId: string) => void
    onReportQueued?: (reportId: string) => void
    onReportSynced?: (reportId: string) => void
    onReporterReply?: (reportId: string, commentId: string) => void
    onFixStatusChanged?: (reportId: string, status: string) => void
  }
  widget?: {
    /**
     * Language of the form, "Your reports" and the update toast: 'en', 'ja',
     * 'th', 'es' or 'zh' (a tag such as 'ja-JP' works too). Pass your app's own
     * language when it has a setting for it. 'auto' (default) follows the phone;
     * a language not listed here shows English.
     */
    locale?: string
    trigger?: 'shake' | 'button' | 'both' | 'manual' | 'auto' | 'banner' | 'edge-tab' | 'hidden' | 'attach'
    shakeThreshold?: number
    buttonPosition?: 'bottom-right' | 'bottom-left'
    /**
     * Distance of the floating button to the edges, so it clears your tab bar.
     * The update notice starts at the same `bottom` (96 without one), or right
     * above the button where that is shown.
     */
    inset?: { bottom?: number; left?: number; right?: number }
    /**
     * Privacy nudge shown beneath the attached-screenshot preview, reminding
     * the reporter to remove anything sensitive (balances, PII) before sending.
     * The sheet always shows the captured image as a preview the user can
     * remove; this only controls the caption.
     * - `true` (default) — show the default caption.
     * - string — show this custom caption.
     * - `false` — hide the caption (preview + remove still show).
     */
    screenshotSensitiveHint?: boolean | string
    /** Banner strip when trigger is `banner` (web parity). */
    banner?: {
      message?: string
      label?: string
    }
    /** Poll interval (ms) for My Reports while the inbox tab is open. 0 = off (default). */
    inboxPollIntervalMs?: number
    /**
     * Theme tokens for the report sheet (bg, fg, muted, surface, border,
     * accent, accentFg, success, error, fontFamily, radius). Unset tokens
     * use neutral system-style defaults with an ink accent; when only
     * `accent` is set, the text on it is chosen for contrast.
     */
    theme?: Partial<MushiRNTheme>
    /**
     * Characters needed before Send enables. Default 8 (Plan 018 §1.1); an
     * attached screenshot lowers it to 0.
     */
    minDescriptionLength?: number
  }
  /**
   * Read the console's widget settings at start (`GET /v1/sdk/config`).
   * Default true. Only the colour and the bottom corner are applied, and
   * only where this config leaves them unset: a value set here always wins
   * (ADR 0068). Set false to ignore the console entirely.
   */
  runtimeConfig?: boolean
  /**
   * Optional native modules, passed in instead of loaded. When set, the SDK
   * uses them and never loads that package itself — the safest option for
   * Metro configs that disallow optional requires. Each one is also picked up
   * automatically when installed.
   * - `netInfo`: `@react-native-community/netinfo` — resend queued reports when the network returns.
   * - `viewShot`: `react-native-view-shot` — attach a screenshot.
   * - `expoSensors`: `expo-sensors` — shake to report.
   */
  netInfo?: unknown
  viewShot?: unknown
  expoSensors?: unknown
  /** How reporters hear back outside the sheet (Plan 018 §4). No native push. */
  notifications?: {
    /** A toast when the app opens or returns to the foreground and a report has news: each answer from a person until it is opened or closed, other news at most once a day. Default true. */
    toast?: boolean
    /** Offer "Get updates by email" after sending, when the project offers email. Default true. */
    email?: boolean
    /** Prefill that email box from `setUser({ email })`. Default false; the box is never pre-ticked. */
    emailFromIdentity?: boolean
  }
  assistant?: {
    enabled?: boolean
    label?: string
    greeting?: string
    suggestions?: string[]
  }
  capture?: {
    console?: boolean
    network?: boolean
    navigation?: boolean
    /**
     * Capture a screenshot of the current screen when the widget opens.
     * Defaults to `true`. Requires the optional `react-native-view-shot`
     * peer dependency — when it isn't installed, capture is skipped silently
     * (the report is still sent without an image). The user always sees a
     * thumbnail in the sheet and can remove it before submitting, so
     * sensitive screens (balances, PII) are never sent without consent.
     */
    screenshot?: boolean
    maxConsoleEntries?: number
    maxNetworkEntries?: number
    /** Hard cap on the breadcrumb / repro-timeline ring buffer. Default 50. */
    maxBreadcrumbs?: number
  }
  storage?: {
    maxQueueSize?: number
    retryIntervalMs?: number
    /** Encrypt offline queue + store reporter token in SecureStore when available. Default true. */
    secureStorage?: boolean
  }
  rewards?: MushiRewardsConfig
  /**
   * Product analytics (`useMushi().track()`). Events batch to
   * POST /v1/sdk/events every 5 s, on app background and at 20 queued events;
   * unsent batches spill to AsyncStorage (optional peer) and replay on the
   * next launch. `consent: 'required'` buffers until `setConsent('granted')`.
   * There is no DNT signal on native — `enabled: false` is the off switch.
   */
  analytics?: RNAnalyticsConfig
  /**
   * Session lifecycle tracking for the console's Activity and Users views:
   * session start / end on foreground and background, a heartbeat every
   * minute, and a page view per `setScreen()` change. Default true. Follows
   * the `analytics` switch and consent: nothing is sent while analytics is
   * disabled or consent is not granted.
   *
   * `'on-demand'` sends nothing until you ask: only while the console's
   * Journeys page has a recording window open, for its share of devices. The
   * SDK asks for its settings at app start and, after half an hour away, on
   * return, also with `runtimeConfig: false`.
   */
  trackSessions?: boolean | 'on-demand'
}

// MushiHallOfFameEntry is now defined in and imported from @mushi-mushi/core

export interface MushiRNInstance {
  open(): void
  close(): void
  attachTo(): { onPress: () => void }
  /** screenshotDataUrl is optional — pass `undefined` if not captured or removed by the user. */
  submitReport(data: {
    description: string
    category: string
    /** Host / chip sub-label, e.g. 'feature' for the Idea chip. */
    userCategory?: string
    screenshotDataUrl?: string
  }): Promise<{
    ok: boolean
    queued?: boolean
    failureKind?: 'offline' | 'retrying' | 'rate_limited' | 'quota' | 'permanent' | 'credentials'
    /** Sent without its picture, which made it too large. */
    screenshotDropped?: boolean
  }>
  getDeviceInfo(): ReturnType<typeof getDeviceInfo>
  getConsoleEntries(): ReturnType<ReturnType<typeof setupConsoleCapture>['getEntries']>
  getNetworkEntries(): ReturnType<ReturnType<typeof setupNetworkCapture>['getEntries']>

  // v0.10.0: identity methods (previously caused workarounds in glot.it + yen-yen)
  /** Set the current authenticated user. Equivalent to Mushi.identify() on web. */
  identify(userId: string, traits?: { email?: string; name?: string; provider?: string; [k: string]: unknown }): void
  /**
   * Alias for {@link identify} matching the web SDK's `Mushi.setUser()`.
   * Accepts an object so hosts can call `setUser({ id, email, name })`.
   */
  setUser(user: { id: string; email?: string; name?: string; provider?: string }): void
  /**
   * Identify the current end user with a signed Mushi identity JWT minted by
   * the host server. Mirrors the web SDK; the backend verifies the signature
   * before trusting any claim. Pass `null` on logout to go anonymous.
   */
  identifyWithToken(token: string | null): void
  /**
   * Call on sign-out when the app identifies people with `identify()` or
   * `setUser()`: the next person on this device starts as a new reporter.
   * `identifyWithToken(null)` and identifying a different person do the same.
   */
  reset(): void
  /**
   * Publish the current screen's context so the assistant can answer
   * page-aware questions. Pass `null` to clear.
   */
  publishPageContext(context: MushiPageContext | null): void
  /** Attach arbitrary key/value metadata to subsequent reports. */
  setMetadata(key: string, value: unknown): void
  /**
   * Diagnostics read when the reporter presses Send (load timings, recent
   * errors, connection state); the keys merge into the report's metadata, and
   * triage reads `screenLoading` / `timings` lines. Gets 300 ms, is
   * PII-scrubbed and size-capped; a slow or throwing provider never blocks or
   * drops the report. Keep amounts, names and other personal data out. `null` removes it.
   */
  setDiagnosticsProvider(provider: MushiDiagnosticsProvider | null): void
  /** Set the current screen context attached to subsequent reports. */
  setScreen(screen: { name: string; route?: string; feature?: string }): void
  /** Append a breadcrumb to the repro timeline ring buffer. */
  addBreadcrumb(crumb: Omit<MushiBreadcrumb, 'timestamp'> & { timestamp?: number }): void

  // Reporter API — returns reports/comments for this device's persistent token
  /** List this device's reports ordered by most recent. Returns [] on failure. */
  listMyReports(): Promise<MushiReporterReport[]>
  /**
   * Like `listMyReports`, but resolves `null` when the list could not be loaded,
   * so a UI can say so and offer Retry instead of showing "no reports".
   */
  loadMyReports(): Promise<MushiReporterReport[] | null>
  /** List admin + reporter comments on a specific report. Returns [] on failure. */
  listMyComments(reportId: string): Promise<MushiReporterComment[]>
  /** Like `listMyComments`, but resolves `null` when the thread could not be loaded, so a UI can offer Retry. */
  loadMyThread(reportId: string): Promise<MushiReporterComment[] | null>
  /** Mark this device's unread notifications for a report as read. Resolves the number marked (0 on failure). */
  markReportRead(reportId: string): Promise<number>
  /** Unread count and the newest unread updates on this device's reports (null on failure). */
  getReporterUpdates(): Promise<MushiReporterUpdates | null>
  /**
   * Fires with the unread count and newest updates, so the host can draw its
   * own badge (a feedback band, a tab dot): when you subscribe, when this
   * person's reports open, each time the app comes back to the foreground and
   * after an answer is read; with 0 at once on a sign-out or a change of
   * person. Nothing comes on a failure: keep the last number. Returns an
   * unsubscribe function.
   */
  onReporterUpdate(cb: (updates: MushiReporterUpdates) => void): () => void
  /** This reporter's email choices; the address comes back masked (null on failure). */
  getNotificationPrefs(): Promise<MushiReporterNotificationPrefs | null>
  /**
   * Ask for email updates (`{ email }` sends a confirmation email first) or
   * change channels. Only when the reporter asked — never pre-tick an opt-in.
   * Resolves the server's answer, including `EMAIL_NOT_AVAILABLE` when this
   * app does not offer email. (No native push on React Native.)
   */
  setNotificationPrefs(update: MushiReporterPrefsUpdate): Promise<MushiApiResponse<MushiReporterNotificationPrefs>>
  /**
   * One report with its timeline (GET /v1/reporter/reports/:id). Resolves
   * null when it could not be loaded (show Retry) and 'unsupported' when the
   * server predates the route (fall back to `loadMyThread`).
   */
  loadMyReportDetail(reportId: string): Promise<MushiReporterReportDetail | null | 'unsupported'>
  /** The address to prefill in the email opt-in box, only with `notifications.emailFromIdentity`. */
  emailPrefill(): string | null
  /** Open the sheet on "Your reports". */
  openMyReports(): void
  /** Post a reporter reply on a report thread. Returns the new comment or null on failure. */
  replyToReport(reportId: string, body: string): Promise<MushiReporterComment | null>
  /** Record a reporter feedback signal (e.g. `confirms`, `not_fixed`) on a report. Returns the outcome or null. */
  submitFeedbackSignal(reportId: string, signal: string, note?: string): Promise<Record<string, unknown> | null>
  /** Reopen a report the reporter flagged as not fixed. Returns the reopen outcome or null. */
  reopenReport(reportId: string, note?: string): Promise<Record<string, unknown> | null>

  // Leaderboard — SDK-public, anonymized
  /** Fetch the project's top contributors by points (max 50). */
  getHallOfFame(limit?: number): Promise<MushiHallOfFameEntry[]>

  // Rewards program (P1)
  /** Manually record a host-defined activity event. Records nothing before the person's yes. */
  recordActivity(action: string, metadata?: Record<string, unknown>): void
  /**
   * The signed-in person's answer about the rewards program. This SDK does not
   * ask: ask in your app, then call this once with their answer. Before
   * `identify()` it counts for whoever signs in next. A yes needs `textVersion`, the version of the text you showed;
   * without it the yes does not count. The answer is kept on the device; a yes
   * is forgotten when they sign out, a no is not.
   */
  setRewardsConsent(state: 'granted' | 'denied', opts?: { textVersion?: string }): void

  // Product analytics (Users & Funnels) — parity with `Mushi.track()` on web
  /**
   * Record a product-analytics event, e.g. `track('checkout_started', { plan: 'pro' })`.
   * Names must match `^[a-z][a-z0-9_]{1,63}$`; properties are flat, PII-looking
   * keys are dropped and string values are scrubbed. Batched to
   * POST /v1/sdk/events with `$surface: 'mobile'`. Returns true when queued.
   */
  track(event: string, properties?: Record<string, MushiPropertyValue>): boolean
  /** Grant or deny analytics consent (persisted in AsyncStorage when available). */
  setConsent(state: 'granted' | 'denied'): void
  /** Returns the current user's tier. */
  getTier(): Promise<MushiTierResult | null>
  /** Returns the current user's reputation + point totals. */
  getReputation(): Promise<MushiReputationResult | null>
  /** Open the sheet on the Ask tab when assistant is enabled. */
  openAssistant(): void
  /** One assistant turn — uses published page context when available. */
  askAssistant(message: string, threadId?: string | null): Promise<MushiAssistantReply | null>
}

const MushiContext = createContext<MushiRNInstance | null>(null)

/** Stand-in for navigator.userAgent on session rows, e.g. `@mushi-mushi/react-native/1.2.0 (ios 17.5)`. */
function nativeUserAgent(): string {
  const os = Platform?.OS ?? 'native'
  const version = Platform?.Version
  return `${MUSHI_SDK_PACKAGE}/${MUSHI_SDK_VERSION} (${version != null ? `${os} ${String(version)}` : os})`
}

/**
 * Resolve the `widget.screenshotSensitiveHint` config into the caption string
 * the sheet renders: `false` → hidden (null), a non-empty string → that copy,
 * anything else (`true`/unset) → the default, in the widget's language.
 */
function resolveScreenshotHint(v: boolean | string | undefined, locale: string): string | null {
  if (v === false) return null
  if (typeof v === 'string') return v.trim() ? v : null
  return getLocale(locale).step3.screenshotSensitiveHint
}

/** Listens to the app going to the background and coming back. Returns how to stop. */
function onAppState(cb: (state: string) => void): () => void {
  let sub: { remove(): void } | undefined
  try {
    sub = AppState?.addEventListener?.('change', cb)
  } catch {
    /* AppState unavailable (tests, web) */
  }
  return () => sub?.remove()
}

/** Map a breadcrumb category to the repro-timeline `kind` enum.
 *  Lifecycle/console crumbs carry a human `message`, so they render as `log`
 *  rows (the admin TimelineCard reads `payload.message` for `log`); navigation
 *  crumbs carry a `route` the admin reads for `route` rows. */
function breadcrumbToTimelineKind(category: MushiBreadcrumb['category']): MushiTimelineEntry['kind'] {
  switch (category) {
    case 'navigation':
      return 'route'
    case 'ui.click':
    case 'ui.tap':
      return 'click'
    case 'xhr':
    case 'fetch':
    case 'network':
      return 'request'
    default:
      return 'log'
  }
}

export function MushiProvider({ children, config: configProp, ...barePropConfig }: MushiRNConfig & { children: ReactNode; config?: Partial<MushiRNConfig> }) {
  // Merge: bare props override config prop. Env vars fill in any missing creds.
  // This lets <MushiProvider> be used three ways:
  //   1. Bare props:        <MushiProvider projectId="…" apiKey="…">
  //   2. Config object:     <MushiProvider config={{ projectId: '…', apiKey: '…' }}>
  //   3. Zero-config:       <MushiProvider>   (reads MUSHI_PROJECT_ID / MUSHI_API_KEY)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const proc = (globalThis as any).process
  const envProjectId = (proc?.env?.MUSHI_PROJECT_ID || proc?.env?.EXPO_PUBLIC_MUSHI_PROJECT_ID) as string | undefined
  const envApiKey = (proc?.env?.MUSHI_API_KEY || proc?.env?.EXPO_PUBLIC_MUSHI_API_KEY) as string | undefined
  const config: MushiRNConfig = {
    ...(envProjectId ? { projectId: envProjectId } : {}),
    ...(envApiKey ? { apiKey: envApiKey } : {}),
    ...configProp,
    ...barePropConfig,
  } as MushiRNConfig

  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    if (!config.projectId || !config.apiKey) {
      console.warn(
        '[MushiProvider] Missing projectId or apiKey — set MUSHI_PROJECT_ID / MUSHI_API_KEY ' +
          '(or EXPO_PUBLIC_* equivalents) or pass them as props.',
      )
    }
  }

  const consoleRef = useRef<ReturnType<typeof setupConsoleCapture> | null>(null)
  const networkRef = useRef<ReturnType<typeof setupNetworkCapture> | null>(null)
  const queueRef = useRef<AsyncStorageQueue | null>(null)
  const apiClientRef = useRef<MushiApiClient | null>(null)

  // Stable per-app-launch session id so the admin console can group every
  // report + breadcrumb from the same run. Regenerated on each cold start.
  const sessionIdRef = useRef<string>(`sess_${newUuid()}`)
  // Breadcrumb / repro-timeline ring buffer (mirrors the web SDK). Captures
  // SDK lifecycle, screen changes, and host-added crumbs; sent on every report
  // as both `breadcrumbs` and a derived `timeline` (repro_timeline).
  const breadcrumbsRef = useRef<BreadcrumbBuffer>(
    createBreadcrumbBuffer({ max: config.capture?.maxBreadcrumbs ?? 50 }),
  )

  const [sheetVisible, setSheetVisible] = useState(false)
  /** What View on the toast opens: a report, or null for the list. Undefined: opened another way. */
  const [sheetReportId, setSheetReportId] = useState<string | null>()
  // The newest report kept on the phone, and its id again once it has gone out: its receipt says so.
  const keptIdRef = useRef('')
  const [sentLater, setSentLater] = useState('')
  const [sheetPreferredTab, setSheetPreferredTab] = useState<'report' | 'inbox' | 'assistant'>('report')
  const [bannerDismissed, setBannerDismissed] = useState(false)
  // Screenshot captured just before the sheet opens (captured while app content is still visible)
  const [sheetScreenshot, setSheetScreenshot] = useState<string | null>(null)
  // The console's widget settings; null until read (or when the read fails).
  const [runtimeSdkConfig, setRuntimeSdkConfig] = useState<MushiRuntimeSdkConfig | null>(null)

  // Per-install reporter token — persisted in AsyncStorage so "My reports" shows
  // reports from this device across sessions. Falls back to the legacy shared constant
  // when AsyncStorage is unavailable (e.g. test environments).
  const reporterTokenRef = useRef<string>(`rn-${config.projectId}-anon`)
  let resolveReporterTokenReady: () => void = () => {}
  const reporterTokenReadyRef = useRef(
    new Promise<void>((resolve) => {
      resolveReporterTokenReady = resolve
    }),
  )
  // Signed end-user identity JWT (set via identifyWithToken) + latest page
  // context. Forwarded to the backend on the X-Mushi-User-Token header.
  const userTokenRef = useRef<string | null>(null)
  // The one token every person-scoped call uses (storage/reporter-owner.ts).
  const tok = () => ownerRef.current!.token()
  const pageContextRef = useRef<MushiPageContext | null>(null)

  // Validate: an explicitly empty string is a misconfiguration.
  const rawEndpoint = config.apiEndpoint ?? config.endpoint
  if (rawEndpoint !== undefined && rawEndpoint.trim() === '') {
    throw new Error(
      '[MushiProvider] apiEndpoint is set to an empty string. ' +
        'Set apiEndpoint to your Supabase edge function URL, ' +
        'e.g. https://xyz.supabase.co/functions/v1/api, or omit it to use the cloud default.',
    )
  }
  if (config.endpoint && !config.apiEndpoint && __DEV__) {
    console.warn('[MushiProvider] `endpoint` is deprecated — use `apiEndpoint` instead.')
  }
  // Defer to @mushi-mushi/core's DEFAULT_API_ENDPOINT when not provided.
  const apiEndpoint = rawEndpoint ?? DEFAULT_API_ENDPOINT

  useEffect(() => {
    if (config.capture?.console !== false) {
      consoleRef.current = setupConsoleCapture(config.capture?.maxConsoleEntries)
    }
    if (config.capture?.network !== false) {
      networkRef.current = setupNetworkCapture(config.capture?.maxNetworkEntries, apiEndpoint)
    }
    apiClientRef.current = createApiClient({
      projectId: config.projectId,
      apiKey: config.apiKey,
      apiEndpoint,
      getUserToken: () => userTokenRef.current,
      sdkPackage: MUSHI_SDK_PACKAGE,
      sdkVersion: MUSHI_SDK_VERSION,
    })
    // `onReportSynced` fires here — when a previously-queued report actually
    // drains to the server — not on the direct-submit path (where it would be
    // indistinguishable from `onReportSubmitted` and thus meaningless).
    queueRef.current = new AsyncStorageQueue({
      maxSize: config.storage?.maxQueueSize,
      apiEndpoint,
      apiKey: config.apiKey,
      projectId: config.projectId,
      sdkPackage: MUSHI_SDK_PACKAGE,
      sdkVersion: MUSHI_SDK_VERSION,
      getUserToken: () => userTokenRef.current,
      getUserId: () => userRef.current?.id,
      secureStorage: config.storage?.secureStorage,
      onSynced: (reportId) => {
        void writeReporterFlag(config.projectId, 'has_reports', '1')
        if (reportId === keptIdRef.current) setSentLater(reportId)
        config.callbacks?.onReportSynced?.(reportId)
      },
    })

    void queueRef.current.flush()

    // Console widget settings (ADR 0068: what this config sets still wins).
    // Best effort: a failed read leaves the widget exactly as configured.
    if (config.runtimeConfig !== false) {
      const client = apiClientRef.current
      void client
        ?.getSdkConfig()
        .then((res) => {
          if (res.ok && res.data && apiClientRef.current === client) setRuntimeSdkConfig(res.data)
        })
        .catch(() => {})
    }

    breadcrumbsRef.current.add({
      category: 'lifecycle',
      level: 'info',
      message: 'Mushi SDK initialised',
      data: { sdk: MUSHI_SDK_PACKAGE, version: MUSHI_SDK_VERSION },
    })

    // Load or create a stable per-install reporter token (SecureStore when available).
    ;(async () => {
      try {
        const secureStorage = config.storage?.secureStorage !== false
        const existing = await loadReporterToken(secureStorage)
        if (existing && existing.startsWith('mushi_')) {
          reporterTokenRef.current = existing
        } else {
          const fresh = `mushi_${newUuid()}`
          reporterTokenRef.current = fresh
          await saveReporterToken(fresh, secureStorage)
        }
        resolveReporterTokenReady()
      } catch {
        // Storage failed: still try to keep the token (plain AsyncStorage), so the reporter's
        // history survives a restart; only when that fails too is it this session's token.
        if (reporterTokenRef.current === `rn-${config.projectId}-anon`) {
          reporterTokenRef.current = `mushi_${newUuid()}`
        }
        await saveReporterToken(reporterTokenRef.current, false).catch(() => {})
        resolveReporterTokenReady()
      }
    })().catch(() => {})

    return () => {
      consoleRef.current?.restore()
      networkRef.current?.restore()
    }
  }, [])

  // Network-aware delivery (Phase 2.4). Optional native modules load through
  // ./optional-modules.ts: the host's injected module first, else a literal
  // require() (never dynamic import() — Hermes rejects it inside Function bodies).
  useEffect(() => {
    let unsubscribe: (() => void) | undefined
    try {
      unsubscribe = resolveNetInfo(config.netInfo)?.addEventListener((state) => {
        if (state.isConnected && state.isInternetReachable) {
          void queueRef.current?.flush()
        }
      })
    } catch {
      // netinfo is an optional peer dep — web / test envs won't have it
    }
    return () => unsubscribe?.()
  }, [config.netInfo])

  const open = useCallback(() => {
    setSheetPreferredTab('report')
    breadcrumbsRef.current.add({
      category: 'lifecycle',
      level: 'info',
      message: 'Widget opened',
      ...(screenRef.current?.name ? { data: { screen: screenRef.current.name } } : {}),
    })

    // Screenshot capture is opt-out via `capture.screenshot: false`. When off,
    // open the sheet immediately with no image.
    if (config.capture?.screenshot === false) {
      setSheetScreenshot(null)
      setSheetVisible(true)
      return
    }

    // Capture a screenshot of the current app state BEFORE the sheet overlays it.
    // react-native-view-shot is an optional peer dep — fall through immediately when
    // it isn't installed. The sheet opens after capture resolves (typ. <150 ms).
    const vshot = resolveViewShot(config.viewShot)

    if (!vshot) {
      setSheetScreenshot(null)
      setSheetVisible(true)
      return
    }

    vshot
      .captureScreen({ format: 'jpg', quality: 0.7, result: 'data-uri' })
      .then((url: string) => { setSheetScreenshot(url) })
      .catch(() => { setSheetScreenshot(null) })
      .finally(() => { setSheetVisible(true) })
  }, [config.capture?.screenshot, config.viewShot])
  const openAssistant = useCallback(() => {
    if (!config.assistant?.enabled) return
    setSheetPreferredTab('assistant')
    setSheetScreenshot(null)
    setSheetVisible(true)
  }, [config.assistant?.enabled])
  const close = useCallback(() => setSheetVisible(false), [])
  const attachTo = useCallback(() => ({ onPress: open }), [open])

  useEffect(() => {
    const trigger = config.widget?.trigger ?? 'button'
    if (trigger !== 'shake' && trigger !== 'both') return

    let disposed = false
    let cleanup: (() => void) | undefined
    let lastShake = 0
    const threshold = config.widget?.shakeThreshold ?? 2.7

    // expo-sensors is an optional peer dep; bare React Native apps that don't
    // install it stay dependency-light (see ./optional-modules.ts).
    try {
      const mod = resolveExpoSensors(config.expoSensors)
      if (mod && !disposed) {
        mod.Accelerometer.setUpdateInterval(120)
        const sub = mod.Accelerometer.addListener((evt) => {
          const g = Math.sqrt(evt.x * evt.x + evt.y * evt.y + evt.z * evt.z)
          if (g < threshold) return
          const now = Date.now()
          if (now - lastShake < 1000) return
          lastShake = now
          open()
        })
        cleanup = () => sub.remove()
      }
    } catch {
      // expo-sensors is optional — bare RN apps without it fall back to button-only
    }

    return () => {
      disposed = true
      cleanup?.()
    }
  }, [config.widget?.trigger, config.widget?.shakeThreshold, config.expoSensors, open])

  const submitReport = useCallback(
    async (data: { description: string; category: string; userCategory?: string; screenshotDataUrl?: string }) => {
      const reporterToken = await tok()

      const deviceInfo = getDeviceInfo()

      breadcrumbsRef.current.add({
        category: 'lifecycle',
        level: 'info',
        message: 'Report submitted',
        data: { category: data.category },
      })

      // Build rich contextual metadata from identity + screen state so the
      // admin console shows who reported and from which screen without parsing
      // the description text. Identity is emitted BOTH nested (`metadata.user`,
      // the canonical shape the web SDK + server `resolveEndUser()` read) AND
      // flat (`userId`/`userEmail`/`userName`) for back-compat with older
      // server builds. Merges explicit setMetadata() calls last so the host
      // app can override anything.
      const contextMeta: Record<string, unknown> = {}
      if (userRef.current?.id) {
        contextMeta.user = {
          id: userRef.current.id,
          ...(userRef.current.email ? { email: userRef.current.email } : {}),
          ...(userRef.current.name ? { name: userRef.current.name } : {}),
          ...(userRef.current.provider ? { provider: userRef.current.provider } : {}),
        }
        contextMeta.userId = userRef.current.id
      }
      if (userRef.current?.email) contextMeta.userEmail = userRef.current.email
      if (userRef.current?.name) contextMeta.userName = userRef.current.name
      if (screenRef.current?.name) contextMeta.screenName = screenRef.current.name
      if (screenRef.current?.route) contextMeta.screenRoute = screenRef.current.route
      if (screenRef.current?.feature) contextMeta.screenFeature = screenRef.current.feature
      // The host's diagnostics, read now (setDiagnosticsProvider): fresher than
      // anything pushed earlier with setMetadata, so they win on a shared key.
      const hostDiagnostics = await collectDiagnostics(diagnosticsProviderRef.current)
      const saidNo = await rewardsRef.current?.saidNo()
      const mergedAll = { ...contextMeta, ...metadataRef.current, ...(hostDiagnostics ?? {}), ...(saidNo ? { rewardsAnswer: 'no' } : {}) }
      const merged = Object.keys(mergedAll).length > 0 ? mergedAll : undefined

      // Snapshot the breadcrumb ring and derive a chronological repro timeline
      // so the admin console's "Repro timeline" renders instead of nudging
      // "Upgrade the SDK". One buffer is the single source of truth for both.
      const breadcrumbs = breadcrumbsRef.current.getAll().map((c) => ({
        ...c,
        message: scrubPii(c.message),
      }))
      const timeline: MushiTimelineEntry[] = breadcrumbs.map((c) => ({
        ts: c.timestamp,
        kind: breadcrumbToTimelineKind(c.category),
        payload: { message: c.message, level: c.level, ...(c.data ?? {}) },
      }))

      const fingerprintHash = getDeviceFingerprintHash(deviceInfo)

      const report: MushiReport = {
        id: newUuid(),
        projectId: config.projectId,
        category: data.category as MushiReport['category'],
        ...(data.userCategory ? { userCategory: data.userCategory } : {}),
        description: scrubPii(data.description),
        environment: {
          userAgent: deviceInfo.systemName ?? 'ReactNative',
          platform: deviceInfo.platform ?? 'mobile',
          language: deviceInfo.locale ?? 'en',
          viewport: { width: deviceInfo.screenWidth ?? 0, height: deviceInfo.screenHeight ?? 0 },
          url: screenRef.current?.route ?? '',
          referrer: '',
          timestamp: new Date().toISOString(),
          timezone: deviceInfo.timezone ?? 'UTC',
        },
        consoleLogs: (consoleRef.current?.getEntries() ?? []).map((entry) => ({
          ...entry,
          message: scrubPii(entry.message),
        })),
        networkLogs:
          networkRef.current?.getEntries().map((entry) => ({
            ...entry,
            status: entry.status ?? 0,
          })) ?? [],
        screenshotDataUrl: data.screenshotDataUrl,
        metadata: merged,
        sessionId: sessionIdRef.current,
        reporterToken,
        ...(fingerprintHash ? { fingerprintHash } : {}),
        ...((config.appVersion ?? deviceInfo.appVersion) ? { appVersion: config.appVersion ?? deviceInfo.appVersion } : {}),
        sdkPackage: MUSHI_SDK_PACKAGE,
        sdkVersion: MUSHI_SDK_VERSION,
        ...(breadcrumbs.length > 0 ? { breadcrumbs } : {}),
        ...(timeline.length > 0 ? { timeline } : {}),
        createdAt: new Date().toISOString(),
      }
      const client = apiClientRef.current
      if (!client) {
        // No API client means the provider never finished initializing
        // (missing/invalid config). The report can't be sent and won't
        // succeed on retry — return a defined failure so callers awaiting
        // submitReport() get a typed result instead of `undefined`.
        console.error(
          '[Mushi] submitReport called before the SDK finished initializing. ' +
          'Ensure <MushiProvider> is mounted with a valid projectId and apiKey.',
        )
        return { ok: false, failureKind: 'permanent' as const }
      }

      let result = await client.submitReport(report)
      // As on web: a picture that makes the report too large stays behind, and the words go.
      const screenshotDropped = !!report.screenshotDataUrl && (result.error?.code === 'PAYLOAD_TOO_LARGE' || result.error?.status === 413)
      if (screenshotDropped) {
        report.screenshotDataUrl = undefined
        result = await client.submitReport(report)
      }
      if (!result.ok) {
        // Credential failures (401/403) will never succeed on retry — skip the
        // offline queue and surface a clear error so the developer can fix their
        // Project ID / API key before reports are silently dropped.
        const code = result.error?.code ?? ''
        const isCredentialError =
          code === 'HTTP_401' ||
          code === 'HTTP_403' ||
          code.includes('UNAUTHORIZED') ||
          code.includes('FORBIDDEN') ||
          code.includes('INVALID_API_KEY')
        if (isCredentialError) {
          // Only link to the hosted console when running against Cloud; a
          // self-hosted app (custom apiEndpoint) has its own console address.
          // Strip a trailing slash first so a copy-pasted Cloud URL ending in
          // "/" still matches (DEFAULT_API_ENDPOINT has none).
          const where =
            apiEndpoint.replace(/\/$/, '') === DEFAULT_API_ENDPOINT
              ? 'Get the correct values at: https://mushi.kensaur.us/projects'
              : "Get the correct values from your Mushi console's Manage apps page."
          console.error(
            '[Mushi] Credentials rejected. Check your projectId and apiKey (must have "report:write" scope). ' +
            where,
          )
          return { ok: false, failureKind: 'credentials' as const }
        }
        const isRateLimited = code === 'HTTP_429' || code.includes('RATE_LIMIT')
        // The server never takes these, however often they are sent (as in core's queue.ts).
        // Kept, such a report would also hold back every later one.
        const refused = [400, 403, 413, 422].includes(result.error?.status ?? 0) || /TOO_LARGE|SERIALIZE/.test(code)
        // Fire `onReportQueued` only after the report is actually persisted —
        // `enqueue` can no-op (AsyncStorage unavailable) or evict under cap.
        if (refused || !(await queueRef.current?.enqueue(report))) return { ok: false, failureKind: 'permanent' as const }
        keptIdRef.current = report.id
        config.callbacks?.onReportQueued?.(report.id)
        return {
          ok: false,
          queued: true,
          failureKind: isRateLimited ? ('rate_limited' as const) : ('retrying' as const),
        }
      } else {
        config.callbacks?.onReportSubmitted?.(report.id)
        // From now on this device has reports worth checking for updates.
        void writeReporterFlag(config.projectId, 'has_reports', '1')
        return screenshotDropped ? { ok: true, screenshotDropped } : { ok: true }
      }
    },
    [config.projectId, config.callbacks, apiEndpoint],
  )

  // v0.10.0: user identity state (was missing, causing workarounds in glot.it)
  const userRef = useRef<{ id: string; email?: string; name?: string; provider?: string } | null>(null)
  const metadataRef = useRef<Record<string, unknown>>({})
  const diagnosticsProviderRef = useRef<MushiDiagnosticsProvider | null>(null)
  const screenRef = useRef<{ name: string; route?: string; feature?: string } | null>(null)

  // Rewards: the person's answer and the activity queue
  const rewardsConfigRef = useRef(config.rewards)
  rewardsConfigRef.current = config.rewards
  const rewardsRef = useRef<RNRewards | null>(null)
  rewardsRef.current ??= createRNRewards({
    projectId: config.projectId,
    person: () => userRef.current,
    client: () => apiClientRef.current,
    hostToken: () => rewardsConfigRef.current?.verifyUserToken?.(),
  })

  useEffect(() => {
    const rewards = config.rewards
    if (!rewards?.enabled) return
    const timer = setInterval(
      () => void rewardsRef.current?.flush(!!rewards.trackActivity),
      Math.max(30_000, rewards.flushIntervalMs ?? 300_000),
    )
    return () => clearInterval(timer)
  }, [config.rewards?.enabled, config.rewards?.trackActivity, config.rewards?.flushIntervalMs])

  // Product analytics batcher and session tracker. Declared after
  // userRef/screenRef so the getters below can read them; the effect runs
  // after the api-client effect above. Sessions follow the event tracker's
  // consent, so one analytics switch and one setConsent() govern both.
  const eventTrackerRef = useRef<RNEventTracker | null>(null)
  const sessionTrackerRef = useRef<RNSessionTracker | null>(null)
  useEffect(() => {
    const getRoute = () => screenRef.current?.route ?? screenRef.current?.name ?? null
    const tracker = createRNEventTracker({
      projectId: config.projectId,
      client: () => apiClientRef.current,
      getAnonId: async () => {
        return (await tok())
      },
      getUserId: () => userRef.current?.id ?? null,
      getRoute,
      sdkVersion: MUSHI_SDK_VERSION,
      config: config.analytics,
      scrub: scrubPii,
    })
    eventTrackerRef.current = tracker
    const sessions =
      config.trackSessions === false
        ? null
        : createRNSessionTracker({
            client: () => apiClientRef.current,
            getReporterToken: async () => {
              return (await tok())
            },
            getRoute,
            consent: tracker,
            sessionId: sessionIdRef.current,
            sdkVersion: MUSHI_SDK_VERSION,
            userAgent: nativeUserAgent(),
            mayRecord:
              config.trackSessions === 'on-demand'
                ? createRecordingCheck({
                    client: () => apiClientRef.current,
                    readDraw: () => readReporterFlag(config.projectId, 'visit_draw'),
                    writeDraw: (draw) => writeReporterFlag(config.projectId, 'visit_draw', draw),
                  })
                : undefined,
          })
    sessionTrackerRef.current = sessions
    // Flush when the app leaves the foreground — the interval may never fire
    // again if the OS suspends the JS thread.
    const stop = onAppState((state) => {
      sessions?.onAppStateChange(state)
      if (state !== 'active') tracker.flush().catch(() => {})
    })
    return () => {
      stop()
      sessions?.destroy()
      sessionTrackerRef.current = null
      eventTrackerRef.current = null
      tracker.destroy().catch(() => {})
    }
  }, [
    config.projectId,
    config.analytics?.enabled,
    config.analytics?.consent,
    config.analytics?.flushIntervalMs,
    config.trackSessions,
  ])

  // onReporterUpdate and the notice share this: asked on subscribe, when this person's reports
  // open and each time the app returns to the foreground. No listener and no notice: no request.
  const reporterUpdates = useRef(
    createReporterUpdateHub(
      async () => {
        const token = await tok()
        return ownerRef.current!.confirmed() ? token : null
      },
      () => apiClientRef.current,
    ),
  ).current

  // Next-visit toast (Plan 018 §4.2): each answer from a person until it is opened or closed, other
  // news at most once per app session and once a day; only for a device that
  // has sent a report, never with toast: false.
  const [toast, setToast] = useState<{ message: string; latest: Array<{ report_id: string }>; answerAt?: string } | null>(null)
  const locale = widgetLocale(config.widget?.locale)
  const localeRef = useRef(locale)
  localeRef.current = locale
  const toastShownRef = useRef(false)
  // Newest answer shown in this run. The phone keeps it only once the person opened or closed the toast.
  const answerShownAtRef = useRef('')
  // The open sheet would cover the toast: it waits for the next return to the foreground.
  const sheetOpenRef = useRef(false)
  sheetOpenRef.current = sheetVisible
  const toastEnabled = config.notifications?.toast !== false
  const maybeShowToast = async () => {
    const flag = (name: Parameters<typeof readReporterFlag>[1]) => readReporterFlag(config.projectId, name)
    const wanted = toastEnabled && (await flag('has_reports')) === '1'
    if (!wanted && !reporterUpdates.listenerCount()) return
    const lastShownAt = Number(await flag('toast_shown_at')) || null
    const answerSeenAt = await flag('toast_answer_at')
    const updates = await reporterUpdates.emit()
    // No await from here on: two asks can overlap, and the person can change.
    if (!wanted || !updates) return
    const now = Date.now()
    const allowed = reporterShouldShowToast({
      enabled: toastEnabled,
      unreadTotal: updates.unread_total,
      shownThisSession: toastShownRef.current,
      lastShownAt,
      now,
    })
    const news = reporterToastNews(updates, answerShownAtRef.current || answerSeenAt || '', allowed)
    if (!news || sheetOpenRef.current) return
    toastShownRef.current = true
    void writeReporterFlag(config.projectId, 'toast_shown_at', String(now))
    answerShownAtRef.current = news.answerAt ?? answerShownAtRef.current
    setToast({ message: reporterToastMessage(news, localeRef.current), latest: news.latest, answerAt: news.answerAt })
  }
  const maybeShowToastRef = useRef(maybeShowToast)
  maybeShowToastRef.current = maybeShowToast
  // Signed in with a token: they may have reports from another phone, or from before a sign-out.
  const askedForRef = useRef('')
  const askForReports = async () => {
    const token = await tok()
    const seen = Number(await readReporterFlag(config.projectId, 'has_reports'))
    if (!toastEnabled || !userTokenRef.current || !ownerRef.current!.confirmed() || askedForRef.current === token
      || seen === 1 || !(Date.now() - seen >= 864e5)) return
    askedForRef.current = token
    const rows = await instance.loadMyReports()
    if ((await tok()) !== token) return
    if (!rows) return void (askedForRef.current = '')
    await writeReporterFlag(config.projectId, 'has_reports', rows.length ? '1' : String(Date.now()))
    if (rows.length) void maybeShowToastRef.current()
  }
  const closeToast = () => {
    if (toast?.answerAt) void writeReporterFlag(config.projectId, 'toast_answer_at', toast.answerAt)
    setToast(null)
  }

  useEffect(() => {
    return onAppState((state) => {
      if (state !== 'active') return
      void queueRef.current?.flush()
      void maybeShowToastRef.current()
    })
  }, [])

  const openMyReports = useCallback(() => {
    setToast(null)
    setSheetReportId(undefined)
    setSheetScreenshot(null)
    setSheetPreferredTab('inbox')
    setSheetVisible(true)
  }, [])

  const [personKey, setPersonKey] = useState(0)
  const [reportsClosed, setReportsClosed] = useState(false)
  const ownerRef = useRef<ReporterOwner | null>(null)
  ownerRef.current ??= createReporterOwner({
    projectId: config.projectId,
    secureStorage: config.storage?.secureStorage !== false,
    token: reporterTokenRef,
    ready: reporterTokenReadyRef,
    newToken: () => `mushi_${newUuid()}`,
    onChange: (confirmed) => setReportsClosed(!confirmed),
    onOpen: () => void maybeShowToastRef.current(),
    onClose: () => {
      setToast(null)
      answerShownAtRef.current = ''
      reporterUpdates.clear()
    },
    onForget: () => {
      userTokenRef.current = null
      userRef.current = null
      rewardsRef.current?.forget()
      eventTrackerRef.current?.setIdentity(null, null)
      setSheetVisible(false)
      setSheetScreenshot(null)
      // A new sheet: the old one holds the last person's list, threads and Ask conversation.
      setPersonKey((n) => n + 1)
    },
  })

  // The instance, in sections: capture; identity (identify and the rest, new in v0.10.0, which
  // were causing workarounds in apps/mobile/src/native/mushi.ts); the Reporter API, scoped to the
  // device's persistent reporter token; the leaderboard, an SDK-public anonymized hall-of-fame;
  // rewards (P1); product analytics (Users & Funnels). Notes stay out of the object literal:
  // a comment inside it ships in the unminified bundle (the package's size limit).
  const instance: MushiRNInstance = useMemo(
    () => ({
      open,
      close,
      attachTo,
      submitReport,
      getDeviceInfo,
      getConsoleEntries: () => consoleRef.current?.getEntries() ?? [],
      getNetworkEntries: () => networkRef.current?.getEntries() ?? [],

      identify(userId, traits) {
        ownerRef.current?.claim('i', userId)
        userRef.current = {
          id: userId,
          email: traits?.email,
          name: traits?.name,
          provider: traits?.provider,
        }
        eventTrackerRef.current?.setIdentity(userId, traits ?? null)
      },
      setUser: ({ id, email, name, provider }) => instance.identify(id, { email, name, provider }),
      identifyWithToken(token) {
        if (token && typeof token === 'string') {
          const claims = parseIdentityToken(token)
          if (claims?.sub) ownerRef.current?.claim('t', claims.sub)
          userTokenRef.current = token
          if (claims?.sub) {
            userRef.current = {
              id: claims.sub,
              ...(claims.email ? { email: claims.email } : {}),
              ...(claims.name ? { name: claims.name } : {}),
            }
            eventTrackerRef.current?.setIdentity(claims.sub, null)
            void askForReports()
          }
        } else {
          // A failed refresh or a sign-out: the reports close until this person signs in again.
          ownerRef.current?.unconfirm()
          userTokenRef.current = userRef.current = null
          eventTrackerRef.current?.setIdentity(null, null)
        }
      },
      reset() {
        ownerRef.current?.forget()
      },
      publishPageContext(context) {
        pageContextRef.current = context && context.route ? context : null
      },
      setMetadata(key, value) {
        metadataRef.current[key] = value
      },
      setDiagnosticsProvider(provider) {
        diagnosticsProviderRef.current = provider
      },
      setScreen(screen) {
        const prev = screenRef.current?.name
        screenRef.current = screen
        if (screen.name && screen.name !== prev) {
          sessionTrackerRef.current?.pageView(screen.route ?? screen.name)
          // Always include `route` (fallback to the screen name) so the
          // admin repro-timeline renders the destination instead of
          // "unknown route" when the host only set a screen name.
          breadcrumbsRef.current.add({
            category: 'navigation',
            level: 'info',
            message: `Navigated to ${screen.name}`,
            data: {
              route: screen.route ?? screen.name,
              ...(screen.feature ? { feature: screen.feature } : {}),
            },
          })
        }
      },
      addBreadcrumb(crumb) {
        breadcrumbsRef.current.add(crumb)
      },

      async listMyReports() {
        const client = apiClientRef.current
        if (!client) return []
        const res = await client.listReporterReports((await tok()))
        return res.ok
          ? (res.data as { reports?: MushiReporterReport[] } | undefined)?.reports ?? []
          : []
      },
      async loadMyReports() {
        const client = apiClientRef.current
        if (!client) return null
        const res = await client.listReporterReports((await tok())).catch(() => null)
        if (!res?.ok) return null
        return (res.data as { reports?: MushiReporterReport[] } | undefined)?.reports ?? []
      },
      async listMyComments(reportId: string) {
        const client = apiClientRef.current
        if (!client) return []
        const res = await client.listReporterComments(reportId, await tok())
        return res.ok
          ? (res.data as { comments: MushiReporterComment[] }).comments ?? []
          : []
      },
      async loadMyThread(reportId: string) {
        const client = apiClientRef.current
        if (!client) return null
        try {
          const res = await client.listReporterComments(reportId, (await tok()))
          return res.ok ? (res.data as { comments?: MushiReporterComment[] } | undefined)?.comments ?? [] : null
        } catch {
          return null
        }
      },
      async markReportRead(reportId: string) {
        // Read here: the toast has nothing more to say about it, and goes when that was all.
        setToast((t) => {
          const latest = t?.latest.filter((u) => u.report_id !== reportId)
          return t && latest?.length ? { ...t, latest } : null
        })
        return (await reporterUpdates.read(reportId))?.marked_read ?? 0
      },
      getReporterUpdates: reporterUpdates.emit,
      async loadMyReportDetail(reportId: string) {
        const client = apiClientRef.current
        if (!client) return null
        try {
          const res = await reporterChannels(client).getReport(reportId, (await tok()))
          if (res.ok) return res.data ?? null
          return res.error?.status === 404 && res.error.code !== 'NOT_FOUND' ? 'unsupported' : null
        } catch {
          return null
        }
      },
      emailPrefill() {
        return config.notifications?.emailFromIdentity ? userRef.current?.email ?? null : null
      },
      openMyReports,
      onReporterUpdate: reporterUpdates.subscribe,
      async getNotificationPrefs() {
        const client = apiClientRef.current
        if (!client) return null
        const res = await reporterChannels(client).getPrefs((await tok()))
        return res.ok ? res.data ?? null : null
      },
      async setNotificationPrefs(update) {
        const client = apiClientRef.current
        if (!client) return { ok: false, error: { code: 'NOT_INITIALIZED', message: 'Mushi is not ready yet' } }
        return reporterChannels(client).setPrefs((await tok()), update)
      },
      async replyToReport(reportId: string, body: string) {
        const client = apiClientRef.current
        if (!client) return null
        const res = await client.replyToReporterReport(reportId, await tok(), body)
        return res.ok ? (res.data as { comment: MushiReporterComment }).comment : null
      },
      async submitFeedbackSignal(reportId: string, signal: string, note?: string) {
        const client = apiClientRef.current
        if (!client) return null
        const res = await client.replyToReporterReport(reportId, await tok(), note ?? '', signal)
        return res.ok ? (res.data as { feedback?: Record<string, unknown> }).feedback ?? null : null
      },
      async reopenReport(reportId: string, note?: string) {
        const client = apiClientRef.current
        if (!client) return null
        const res = await client.reopenReporterReport(reportId, await tok(), note)
        return res.ok ? (res.data as { outcome: Record<string, unknown> }).outcome : null
      },

      async getHallOfFame(limit = 10) {
        const client = apiClientRef.current
        if (!client) return []
        const res = await client.getHallOfFame(limit)
        return res.ok
          ? (res.data as { data: MushiHallOfFameEntry[] }).data ?? []
          : []
      },

      recordActivity(action, metadata) {
        if (config.rewards?.enabled) rewardsRef.current?.record(action, metadata)
      },
      setRewardsConsent(state, opts) {
        rewardsRef.current?.answer(state === 'granted', opts?.textVersion)
      },

      track(event, properties) {
        return eventTrackerRef.current?.track(event, properties) ?? false
      },
      setConsent(state) {
        eventTrackerRef.current?.setConsent(state)
      },
      async getTier() {
        const userId = userRef.current?.id
        const client = apiClientRef.current
        if (!userId || !client) return null
        const res = await client.getMyTier(userId)
        return res.ok ? (res.data as MushiTierResult) : null
      },
      async getReputation() {
        const userId = userRef.current?.id
        const client = apiClientRef.current
        if (!userId || !client) return null
        const res = await client.getMyPoints(userId)
        if (!res.ok) return null
        return {
          totalPoints: (res.data as { total_points: number }).total_points ?? 0,
          points30d: (res.data as { points_30d: number }).points_30d ?? 0,
          reputation: 1.0,
          confirmedBugs: 0,
          totalReports: 0,
        }
      },
      openAssistant,
      async askAssistant(message: string, threadId?: string | null) {
        const client = apiClientRef.current
        if (!client || !config.assistant?.enabled) return null
        const res = await client.askAssistant({
          message,
          threadId: threadId ?? null,
          context: pageContextRef.current,
        })
        return res.ok ? (res.data as MushiAssistantReply) : null
      },
    }),
    [open, close, attachTo, submitReport, openAssistant, openMyReports, config.rewards?.enabled, config.assistant?.enabled, config.notifications?.emailFromIdentity],
  )
  useEffect(() => registerRNInstance(instance), [instance])

  const trigger = config.widget?.trigger ?? 'button'
  const look = mergeRuntimeWidget(
    { buttonPosition: config.widget?.buttonPosition, theme: config.widget?.theme },
    runtimeSdkConfig,
  )
  const showBanner = trigger === 'banner' && !bannerDismissed
  const showFab =
    !showBanner &&
    (trigger === 'button' || trigger === 'both' || trigger === 'auto' || trigger === 'edge-tab')
  const bottom = config.widget?.inset?.bottom

  return (
    <MushiContext.Provider value={instance}>
      {children}
      {showBanner ? (
        <MushiBanner
          onPress={open}
          onDismiss={() => setBannerDismissed(true)}
          message={config.widget?.banner?.message}
          label={config.widget?.banner?.label}
        />
      ) : null}
      {showFab && (
        <MushiFloatingButton
          onPress={open}
          position={look.buttonPosition}
          locale={locale}
          inset={config.widget?.inset}
        />
      )}
      <MushiBottomSheet
        key={personKey}
        visible={sheetVisible}
        locale={locale}
        closedReports={reportsClosed}
        onClose={close}
        preferredTab={sheetPreferredTab}
        openReportId={sheetReportId}
        sentLater={sentLater}
        screenshotDataUrl={sheetScreenshot ?? undefined}
        onClearScreenshot={() => setSheetScreenshot(null)}
        screenshotSensitiveHint={resolveScreenshotHint(config.widget?.screenshotSensitiveHint, locale)}
        assistantEnabled={Boolean(config.assistant?.enabled)}
        assistantLabel={config.assistant?.label}
        assistantGreeting={config.assistant?.greeting}
        assistantSuggestions={config.assistant?.suggestions}
        inboxPollIntervalMs={config.widget?.inboxPollIntervalMs ?? 0}
        theme={look.theme}
        minDescriptionLength={config.widget?.minDescriptionLength}
        emailOptIn={config.notifications?.email !== false}
      />
      {toast ? (
        <MushiUpdateToast
          message={toast.message}
          locale={locale}
          stays={Boolean(toast.answerAt)}
          // The button is 52 high and, without an inset, 50 (Android: 28) from the edge.
          bottom={showFab ? (bottom ?? 50) + 64 : bottom ?? 96}
          onView={() => {
            closeToast()
            openMyReports()
            setSheetReportId(reporterToastReportId(toast))
          }}
          onDismiss={closeToast}
          theme={look.theme}
        />
      ) : null}
    </MushiContext.Provider>
  )
}

export function useMushiContext() {
  return useContext(MushiContext)
}
