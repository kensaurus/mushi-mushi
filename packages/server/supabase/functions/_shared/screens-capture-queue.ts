/**
 * FILE: packages/server/supabase/functions/_shared/screens-capture-queue.ts
 * PURPOSE: Screens "Capture now" for a phone app on the owner's own computer
 *          (ADR 0079), the parts with no I/O.
 *
 *          The console queues a `ux_runs` row (kind scorecard, platform
 *          android, status queued, current_progress { kind: 'worker_capture' })
 *          and fires the app's workflow, which only builds the debug APK and
 *          posts "build ready" (POST /v1/ux/captures/build-ready). A local
 *          worker (ADR 0048) whose daemon found adb and an emulator
 *          (`work_hosts.takes` has 'screens_capture') claims it, installs the
 *          APK, takes the screens and uploads them into that run.
 *
 *          Here: the plan of pages, the build-ready body, what the claim
 *          carries, when a queued capture gives up, what the run row says when
 *          the claim ends, and the card's line about the computer.
 *
 * Pure: no Deno globals, no npm: specifiers, so vitest imports it directly.
 */

import type { ClaimAccount, Runner } from './fresh-eyes-queue.ts'

export const CAPTURE_TAKE = 'screens_capture'
/**
 * A daemon whose mushi-ux can take signed-in pages of a website in its own
 * browser (ADR 0110). Only such a daemon is offered a web capture: an older
 * one would read the claim as a phone app's.
 */
export const CAPTURE_WEB_TAKE = 'screens_web'
/**
 * A daemon whose mushi-ux explores a website as a persona (ADR 0137): every
 * page it can reach and the tabs, dialogs, menus and sections they open, with
 * a coverage map. A new take, never a new meaning of 'screens_web': an older
 * daemon offered an explore run would take the pages only and say nothing.
 */
export const CAPTURE_EXPLORE_TAKE = 'screens_explore'
/** The release flag explore ships behind (rollout-flags.ts, ADR 0122). */
export const SCREENS_EXPLORE_FLAG = 'screens_explore'
export const CAPTURE_CLAIM_KIND = 'capture'
export const WORKER_CAPTURE_KIND = 'worker_capture'
/** The artifact the workflow uploads the debug APK as. */
export const CAPTURE_APK_ARTIFACT = 'mushi-debug-apk'
/** The first CLI that drives an emulator for Screens (its changeset is a minor bump). */
export const CAPTURE_MIN_CLI_VERSION = '0.44.0'
/** Screens one worker capture takes: the launch screen and the most visited pages. */
export const CAPTURE_MAX_PAGES = 25
/** A build that has not reached Mushi in this long will not: the run stops with a reason. */
export const CAPTURE_BUILD_TTL_MS = 90 * 60_000
/** A ready build no computer took in this long stops too. */
export const CAPTURE_READY_TTL_MS = 3 * 3_600_000

const RUN_ID_RE = /^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/
const APP_ID_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string }

/** One screen of the plan. `path` null = the launch screen as the app opens. */
export interface CapturePage {
  key: string
  path: string | null
  label: string
}

/** current_progress of a worker capture: its plan and where its build is. */
export interface WorkerCaptureProgress {
  kind: typeof WORKER_CAPTURE_KIND
  /** android: a phone app's build on an emulator (ADR 0079); web: the website's signed-in pages in the worker's own browser (ADR 0110). */
  platform: 'android' | 'web'
  pages: CapturePage[]
  /** The app id the workflow built (its APP_ID); null until the build is ready. Always null on the web. */
  appId: string | null
  /** owner/name the workflow runs in; null on the web (nothing is built). */
  repo: string | null
  /** web: the address the pages are under, signed in with a test account when the app has them on. */
  url: string | null
  /** web: the browser size the pages are taken at. */
  viewport: { width: number; height: number } | null
  /** The computer the capture was queued for (it may be another one of the person's that takes it). */
  hostname: string | null
  githubRunId: number | null
  artifactId: number | null
  buildReadyAt: string | null
  /** Screens the app has that the plan knew of (the launch screen and every visited route), the "M" of "N of M screens"; null on a capture queued before 2026-12-02. */
  known: number | null
  /** web only: explore the app as a persona (ADR 0137) instead of taking the planned pages; null = the planned pages. */
  explore: WebExploreProgress | null
}

/** What an explore run carries from the queue to the claim (current_progress is capped at 16 KB). */
export interface WebExploreProgress {
  budget: ExploreBudget
  /** Who the check plays: a project persona (its device and language), or null for a plain visitor. */
  persona: { id: string; label: string; locale: string } | null
  /** Routes real visitors opened, most visited first, as extra start paths (at most EXPLORE_VISITOR_ROUTES). */
  visitorRoutes: string[]
}

export interface ExploreBudget {
  maxStates: number
  maxDepth: number
  minutes: number
}

/** The default and the most an explore run may ask for: 200 states is the upload's cap per run; 18 minutes stays under the worker's 20-minute timeout. */
export const EXPLORE_BUDGET_DEFAULT: ExploreBudget = { maxStates: 150, maxDepth: 3, minutes: 15 }
export const EXPLORE_BUDGET_MAX: ExploreBudget = { maxStates: 200, maxDepth: 4, minutes: 18 }
export const EXPLORE_VISITOR_ROUTES = 100
/** Their characters together, at most: current_progress must stay under its 16 KB CHECK beside 25 planned pages. */
export const EXPLORE_VISITOR_ROUTES_CHARS = 6000

/** Pure: a budget inside the limits, defaults for what is missing or out of range. */
export function exploreBudget(raw: unknown): ExploreBudget {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const pick = (v: unknown, max: number, d: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max ? v : d)
  return {
    maxStates: pick(b.maxStates, EXPLORE_BUDGET_MAX.maxStates, EXPLORE_BUDGET_DEFAULT.maxStates),
    maxDepth: pick(b.maxDepth, EXPLORE_BUDGET_MAX.maxDepth, EXPLORE_BUDGET_DEFAULT.maxDepth),
    minutes: pick(b.minutes, EXPLORE_BUDGET_MAX.minutes, EXPLORE_BUDGET_DEFAULT.minutes),
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LOCALE_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/
const VISITOR_ROUTE_RE = /^\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/-]{0,299}$/

/** Pure: an explore block read back from current_progress, or null. */
export function readWebExplore(raw: unknown): WebExploreProgress | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const e = raw as Record<string, unknown>
  const p = e.persona as Record<string, unknown> | null | undefined
  const persona =
    p && typeof p === 'object' && typeof p.id === 'string' && UUID_RE.test(p.id) && typeof p.label === 'string' && p.label.trim()
      ? { id: p.id, label: p.label.trim().slice(0, 80), locale: typeof p.locale === 'string' && LOCALE_RE.test(p.locale) ? p.locale : 'en-US' }
      : null
  const visitorRoutes = Array.isArray(e.visitorRoutes) ? (e.visitorRoutes as unknown[]).filter((r): r is string => typeof r === 'string' && VISITOR_ROUTE_RE.test(r)).slice(0, EXPLORE_VISITOR_ROUTES) : []
  return { budget: exploreBudget(e.budget), persona, visitorRoutes }
}

export function newWorkerCaptureProgress(input: { pages: CapturePage[]; repo: string; hostname: string | null; known?: number | null }): WorkerCaptureProgress {
  return { kind: WORKER_CAPTURE_KIND, platform: 'android', pages: input.pages, appId: null, repo: input.repo, url: null, viewport: null, hostname: input.hostname, githubRunId: null, artifactId: null, buildReadyAt: null, known: input.known ?? null, explore: null }
}

/** A website's signed-in pages, taken by a computer of the person's (ADR 0110): nothing to build, ready when queued. */
export function newWebCaptureProgress(input: { pages: CapturePage[]; url: string; viewport: { width: number; height: number }; hostname: string | null; known?: number | null; explore?: WebExploreProgress | null }): WorkerCaptureProgress {
  return { kind: WORKER_CAPTURE_KIND, platform: 'web', pages: input.pages, appId: null, repo: null, url: input.url, viewport: input.viewport, hostname: input.hostname, githubRunId: null, artifactId: null, buildReadyAt: null, known: input.known ?? null, explore: input.explore ?? null }
}

/** Pure: the address a web capture may open: https, or http on this computer only; no sign-in details in it. */
export function webCaptureUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 500) return null
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null
  if (u.username || u.password) return null
  u.hash = ''
  u.search = ''
  return u.toString()
}

const viewportOf = (raw: unknown): { width: number; height: number } | null => {
  if (!raw || typeof raw !== 'object') return null
  const v = raw as Record<string, unknown>
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 320 && n <= 3840
  return ok(v.width) && ok(v.height) ? { width: v.width, height: v.height } : null
}

const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0

/** current_progress read back as a worker capture, or null when it is anything else. */
export function readWorkerCaptureProgress(raw: unknown): WorkerCaptureProgress | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const p = raw as Record<string, unknown>
  if (p.kind !== WORKER_CAPTURE_KIND || !Array.isArray(p.pages)) return null
  // A capture queued before ADR 0110 names no platform: it is a phone app's.
  const platform = p.platform === 'web' ? 'web' : p.platform === undefined || p.platform === 'android' ? 'android' : null
  if (!platform) return null
  const url = platform === 'web' ? webCaptureUrl(p.url) : null
  const viewport = platform === 'web' ? viewportOf(p.viewport) : null
  if (platform === 'web' ? !url || !viewport : typeof p.repo !== 'string' || !REPO_RE.test(p.repo)) return null
  const pages = (p.pages as Array<Record<string, unknown>>)
    .filter((x) => x && typeof x.key === 'string' && (x.path === null || typeof x.path === 'string') && typeof x.label === 'string')
    .map((x) => ({ key: x.key as string, path: x.path as string | null, label: x.label as string }))
    .slice(0, CAPTURE_MAX_PAGES)
  return {
    kind: WORKER_CAPTURE_KIND,
    platform,
    pages,
    appId: platform === 'android' && typeof p.appId === 'string' && APP_ID_RE.test(p.appId) ? p.appId : null,
    repo: platform === 'android' ? (p.repo as string) : null,
    url,
    viewport,
    hostname: typeof p.hostname === 'string' ? p.hostname.slice(0, 80) : null,
    githubRunId: isInt(p.githubRunId) ? p.githubRunId : null,
    artifactId: isInt(p.artifactId) ? p.artifactId : null,
    buildReadyAt: typeof p.buildReadyAt === 'string' && Number.isFinite(Date.parse(p.buildReadyAt)) ? p.buildReadyAt : null,
    known: isInt(p.known) ? p.known : null,
    explore: platform === 'web' ? readWebExplore(p.explore) : null,
  }
}

/** True when the build is recorded and a computer may claim the capture. A web capture builds nothing: ready when queued. */
export function captureBuildReady(p: WorkerCaptureProgress | null): boolean {
  if (p?.platform === 'web') return true
  return !!p && p.artifactId !== null && p.appId !== null
}

/** The `work_hosts.takes` a computer needs to be offered this capture. */
export function captureTakeFor(p: WorkerCaptureProgress): string {
  if (p.platform === 'web') return p.explore ? CAPTURE_EXPLORE_TAKE : CAPTURE_WEB_TAKE
  return CAPTURE_TAKE
}

// ── The plan ────────────────────────────────────────────────────────────────

/** A route as the app records it: a path, no template parts (`:id`, `[slug]`, `*`). */
function plainRoute(raw: string, webBasePath: string | null): string | null {
  const r = raw.trim()
  if (!r.startsWith('/') || r.startsWith('//') || /[:[\]*\s]/.test(r) || r.length > 300) return null
  // Only the path, as the scorecard keys a page: query strings and hashes differ per visit, the plan takes each screen once.
  // (Not ux-scorecard.ts's scorecardPageKey: api-ext imports this file and has no room for the rubric.)
  let key = r.split('#')[0]!.split('?')[0]!.replace(/\/+$/, '') || '/'
  // The web build is served under the address's path (/glot-it); the app's WebView is not.
  const base = webBasePath && webBasePath !== '/' ? webBasePath.replace(/\/+$/, '') : null
  if (base && (key === base || key.startsWith(`${base}/`))) key = key.slice(base.length) || '/'
  return key
}

/** A readable name for a path ("/learn/thai-tones" → "Learn thai tones"). */
function routeLabel(path: string): string {
  const words = path.split('/').filter(Boolean).join(' ').replace(/[-_]+/g, ' ').trim()
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}`.slice(0, 120) : 'Home'
}

/**
 * Pure: the screens a capture takes. The launch screen first (the app as it
 * opens, which is also its home route), then the routes the app's visitors
 * opened most in the last 7 days (session_page_views, as "Check my site"
 * ranks them), each once, without the web build's base path, at most `max`.
 */
export function capturePagePlan(visits: ReadonlyArray<{ route: string | null; visits: number }>, opts: { webBasePath?: string | null; max?: number } = {}): CapturePage[] {
  const max = Math.max(1, Math.min(opts.max ?? CAPTURE_MAX_PAGES, CAPTURE_MAX_PAGES))
  const ranked = rankedRoutes(visits, opts.webBasePath ?? null)
  return [{ key: '/', path: null, label: 'Launch screen' }, ...ranked.slice(0, max - 1).map((path) => ({ key: path, path, label: routeLabel(path) }))]
}

/**
 * Pure: how many screens a phone capture's AI budget is held for. The plan (the launch screen
 * and the visited routes) is the floor; an app whose last capture took more screens (its own
 * routes, opened by link) holds for that many, at most CAPTURE_MAX_PAGES. An app with no
 * visits was held for one screen and then took 25 (hhtp 2026-12-05: 23 never scored).
 */
export function captureBudgetPages(planned: number, lastTaken: number | null | undefined): number {
  const last = typeof lastTaken === 'number' && Number.isFinite(lastTaken) ? Math.floor(lastTaken) : 0
  return Math.max(1, Math.min(CAPTURE_MAX_PAGES, Math.max(Math.floor(planned), last)))
}

/** Pure: every screen the plan could have taken: the launch screen and each visited route, once. The "M" of "N of M screens". */
export function captureScreensKnown(visits: ReadonlyArray<{ route: string | null; visits: number }>, opts: { webBasePath?: string | null } = {}): number {
  return 1 + rankedRoutes(visits, opts.webBasePath ?? null).length
}

/**
 * Pure: an explore run's extra start paths (ADR 0137): the visited routes, most visited first,
 * without the base path, at most EXPLORE_VISITOR_ROUTES and EXPLORE_VISITOR_ROUTES_CHARS together.
 */
export function exploreVisitorRoutes(visits: ReadonlyArray<{ route: string | null; visits: number }>, opts: { webBasePath?: string | null } = {}): string[] {
  const out: string[] = []
  let chars = 0
  for (const r of rankedRoutes(visits, opts.webBasePath ?? null)) {
    if (out.length >= EXPLORE_VISITOR_ROUTES || chars + r.length + 3 > EXPLORE_VISITOR_ROUTES_CHARS) break
    out.push(r)
    chars += r.length + 3
  }
  return out
}

/** The visited routes, each once, most visited first. */
function rankedRoutes(visits: ReadonlyArray<{ route: string | null; visits: number }>, webBasePath: string | null): string[] {
  const counts = new Map<string, number>()
  for (const v of visits) {
    if (!v.route || !(v.visits > 0)) continue
    const key = plainRoute(v.route, webBasePath)
    if (!key || key === '/') continue
    counts.set(key, (counts.get(key) ?? 0) + v.visits)
  }
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k]) => k)
}

// ── Build ready ─────────────────────────────────────────────────────────────

export interface BuildReady {
  /** The queued run "Capture now" named in the dispatch; null when the workflow was started by hand. */
  runId: string | null
  githubRunId: number
  appId: string
}

/** What the workflow posts once the APK is uploaded. Anything else is refused, never dropped. */
export function parseBuildReady(raw: unknown): Parsed<BuildReady> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'Send a JSON body.' }
  const b = raw as Record<string, unknown>
  const unknown = Object.keys(b).find((k) => !['runId', 'githubRunId', 'artifact', 'appId'].includes(k))
  if (unknown) return { ok: false, message: `Unknown field "${unknown.slice(0, 40)}".` }
  const runId = b.runId == null || b.runId === '' ? null : typeof b.runId === 'string' && RUN_ID_RE.test(b.runId) ? b.runId : undefined
  if (runId === undefined) return { ok: false, message: 'runId is the run id Mushi Mushi sent (like 20261201-101500-ab12).' }
  const githubRunId = typeof b.githubRunId === 'string' && /^\d{1,19}$/.test(b.githubRunId) ? Number(b.githubRunId) : b.githubRunId
  if (!isInt(githubRunId)) return { ok: false, message: "githubRunId is the workflow run's id (github.run_id)." }
  if (b.artifact !== undefined && b.artifact !== CAPTURE_APK_ARTIFACT) return { ok: false, message: `The artifact must be named ${CAPTURE_APK_ARTIFACT}.` }
  if (typeof b.appId !== 'string' || !APP_ID_RE.test(b.appId) || b.appId.length > 150) return { ok: false, message: 'appId is the app id the workflow built (like com.example.app).' }
  return { ok: true, value: { runId, githubRunId, appId: b.appId } }
}

// ── Giving up while queued ──────────────────────────────────────────────────

/**
 * Pure: why a queued capture stops now, or null while it may still run. The
 * build gets 90 minutes to reach Mushi; a ready build gets 3 hours to be taken.
 */
export function queuedCaptureExpiry(p: WorkerCaptureProgress | null, startedAt: string, now: Date): string | null {
  const started = Date.parse(startedAt)
  if (!Number.isFinite(started)) return null
  if (!captureBuildReady(p)) {
    return now.getTime() - started > CAPTURE_BUILD_TTL_MS
      ? 'Your app was not built within 90 minutes, so nothing was captured. Open the last run on GitHub to see why, then press Capture now again.'
      : null
  }
  const ready = Date.parse(p!.buildReadyAt ?? startedAt)
  if (now.getTime() - ready <= CAPTURE_READY_TTL_MS) return null
  const on = p!.hostname ? ` ${p!.hostname}` : ''
  return p!.platform === 'web'
    ? `Your computer${on} did not take the check within 3 hours. Turn it on, or start the worker on it (mushi work --daemon), then press Check signed-in pages again.`
    : `Your computer${on} did not take the capture within 3 hours. Turn it on, or start the worker on it (mushi work --daemon), then press Capture now again.`
}

/** A dispatch run created this long before the capture was queued is still its build (clocks differ). */
const BUILD_RUN_SLACK_MS = 2 * 60_000

/**
 * Pure: why a phone capture still building ends now because its build run on
 * GitHub failed, or null. The run must be a `repository_dispatch` started
 * around or after the capture was queued, completed without success. Live
 * re-capture 2026-12-04: two builds failed at 11:13 and 11:19, and their
 * captures waited until the 90-minute expiry at 12:27 with a reason that did
 * not say the build failed.
 */
export function captureBuildFailure(
  p: WorkerCaptureProgress | null,
  capture: { status: string; started_at: string },
  run: { event?: string | null; status?: string | null; conclusion?: string | null; createdAt?: string | null } | null,
  failedStep: string | null,
): string | null {
  if (!p || p.platform !== 'android' || capture.status !== 'queued' || captureBuildReady(p) || !run) return null
  if (run.event !== 'repository_dispatch' || run.status !== 'completed' || !run.conclusion || run.conclusion === 'success') return null
  const created = Date.parse(run.createdAt ?? '')
  const queued = Date.parse(capture.started_at)
  if (!Number.isFinite(created) || !Number.isFinite(queued) || created < queued - BUILD_RUN_SLACK_MS) return null
  const step = failedStep ? ` at "${failedStep.replace(/\s+/g, ' ').trim().slice(0, 80)}"` : ''
  if (run.conclusion === 'cancelled') return `The build of your app was cancelled on GitHub${step}, so nothing was captured. Press Capture now again.`
  return `The build of your app failed on GitHub${step}, so nothing was captured. Open the run on GitHub to see why, fix it in your app, then press Capture now again.`
}

// ── The claim ───────────────────────────────────────────────────────────────

export interface CaptureClaimTarget {
  /** The console's run id; the upload goes into that row. */
  runId: string
  platform: 'android'
  appId: string
  /** A short-lived download address of the zipped APK (GitHub's lasts about a minute). */
  apkUrl: string
  pages: CapturePage[]
}

export function captureClaimTarget(row: { local_run_id: string }, p: WorkerCaptureProgress, apkUrl: string): CaptureClaimTarget {
  return { runId: row.local_run_id, platform: 'android', appId: p.appId!, apkUrl, pages: p.pages }
}

/**
 * What a daemon that takes 'screens_web' gets (ADR 0110). `account` is made
 * at the claim and sent once, in this answer only: never stored on the run,
 * never sent to the website check (Firecrawl), which stays signed out.
 * Every page has a path ("/" for the launch page): a browser opens addresses.
 */
export interface WebCaptureClaimTarget {
  runId: string
  platform: 'web'
  url: string
  viewport: { width: number; height: number }
  pages: Array<{ key: string; path: string; label: string }>
  account: ClaimAccount | null
  /** Only for a 'screens_explore' daemon (ADR 0137). */
  mode?: 'explore'
  explore?: {
    budget: ExploreBudget
    visitorRoutes: string[]
    persona: { id: string; label: string; locale: string } | null
    /** Read-only POSTs and "don't click" selectors: the protocol carries them; phase 1 sends none (no project setting yet). */
    allowRead: string[]
    dontClick: string[]
  }
}

export function webCaptureClaimTarget(row: { local_run_id: string }, p: WorkerCaptureProgress, account: ClaimAccount | null): WebCaptureClaimTarget {
  const base: WebCaptureClaimTarget = {
    runId: row.local_run_id,
    platform: 'web',
    url: p.url!,
    viewport: p.viewport!,
    pages: p.pages.map((x) => ({ key: x.key, path: x.path ?? '/', label: x.label })),
    account,
  }
  if (!p.explore) return base
  return { ...base, mode: 'explore', explore: { budget: p.explore.budget, visitorRoutes: p.explore.visitorRoutes, persona: p.explore.persona, allowRead: [], dontClick: [] } }
}

/**
 * The ux_runs patch when a capture claim ends, or null when the run row
 * already says how it ended (the upload closed it done). A capture the
 * worker never finished says why.
 */
export function uxRunAfterCaptureClaim(outcome: string, detail: string | null, runStatus: string): Record<string, unknown> | null {
  if (runStatus === 'done' || runStatus === 'failed' || runStatus === 'stopped') return null
  const why = (detail ?? '').replace(/\s+/g, ' ').trim().slice(0, 600)
  switch (outcome) {
    case 'ran':
      return { status: 'failed', error: why ? `The screens were taken but did not all reach Mushi Mushi: ${why}` : 'The screens were taken but did not reach Mushi Mushi.' }
    case 'stopped':
      return { status: 'stopped', error: why || 'The computer stopped before the capture finished.' }
    case 'skipped':
      return { status: 'stopped', error: why || 'The computer could not take this capture.' }
    case 'timeout':
      return { status: 'failed', error: why || 'The capture took too long and was stopped.' }
    case 'lease_expired':
      return { status: 'failed', error: 'The computer stopped answering during the capture (it was turned off, lost its network or crashed).' }
    default:
      return { status: 'failed', error: why || 'The capture failed on the computer.' }
  }
}

// ── The card ────────────────────────────────────────────────────────────────

const versionParts = (v: string | null | undefined) => (v ?? '').split('.').map((x) => Number.parseInt(x, 10))

/** Pure: true when the CLI version is at least the one that can capture. */
export function cliCanCapture(version: string | null | undefined): boolean {
  const have = versionParts(version)
  const need = versionParts(CAPTURE_MIN_CLI_VERSION)
  if (have.some((n) => !Number.isFinite(n))) return false
  for (let i = 0; i < need.length; i++) {
    if ((have[i] ?? 0) !== need[i]!) return (have[i] ?? 0) > need[i]!
  }
  return true
}

/**
 * Pure: the console shows the update command under the runner line (WorkerUpdateHint) when the line
 * says to update the CLI: an outdated computer whose CLI cannot capture yet, or (web) any outdated one.
 */
export function captureRunnerUpdate(r: Runner, version: string | null, web = false): { platform: string | null } | null {
  if (r.state !== 'outdated') return null
  if (!web && cliCanCapture(version)) return null
  return { platform: r.platform ?? null }
}

/**
 * Pure: the one plain line about the computer that takes captures. `ready`
 * and `busy` say it runs there; the others say what is missing. `version` is
 * the online host's CLI version, which tells an old CLI apart from a computer
 * with no emulator (both send no 'screens_capture').
 */
export function captureRunnerLine(r: Runner, version: string | null): string {
  const on = r.hostname ? ` ${r.hostname}` : ''
  switch (r.state) {
    case 'ready':
      return `Captures run on your computer${on}.`
    case 'busy':
      return `Captures run on your computer${on}. It is busy now, so a capture waits its turn.`
    case 'none':
      return 'No worker for this app. Set one up on Fixes → Progress → Workers, on a computer with Android Studio.'
    case 'offline':
      return `Your computer${on} is not online. Turn it on, or start the worker on it (mushi work --daemon).`
    case 'paused':
      return `Every lane for this app on${on || ' your computer'} is paused. Turn one back on: Fixes → Progress → Workers.`
    case 'outdated':
      return cliCanCapture(version)
        ? `Your worker${on} needs Android Studio's emulator. Install it, then restart the worker.`
        : `The Mushi Mushi CLI on${on || ' your computer'} is too old to take captures. Update it there.`
  }
}

/**
 * Pure: the one plain line about the computer that checks signed-in pages
 * (ADR 0110). `outdated` here means its daemon sends no 'screens_web': an
 * older Mushi CLI, or no browser for mushi-ux on that computer.
 */
export function webCaptureRunnerLine(r: Runner): string {
  const on = r.hostname ? ` ${r.hostname}` : ''
  switch (r.state) {
    case 'ready':
      return `Your computer${on} opens the pages in its own browser.`
    case 'busy':
      return `Your computer${on} opens the pages in its own browser. It is busy now, so the check waits its turn.`
    case 'none':
      return 'No worker for this app. Set one up on Fixes → Progress → Workers: the check runs on a computer of yours.'
    case 'offline':
      return `Your computer${on} is not online. Turn it on, or start the worker on it (mushi work --daemon).`
    case 'paused':
      return `Every lane for this app on${on || ' your computer'} is paused. Turn one back on: Fixes → Progress → Workers.`
    case 'outdated':
      return `The Mushi Mushi CLI on${on || ' your computer'} is too old to open the pages. Update it there.`
  }
}

/** Pure: what the card shows about the newest worker capture. */
export function workerCaptureView(row: { local_run_id: string; status: string; started_at: string; error?: string | null; current_progress: unknown }): {
  runId: string
  status: string
  step: 'building' | 'waiting' | 'capturing' | 'done' | 'failed' | 'stopped'
  startedAt: string
  pages: number
  why: string | null
  /** An explore run (ADR 0137): the card says it is exploring, not how many planned pages it takes. */
  explore: boolean
} | null {
  const p = readWorkerCaptureProgress(row.current_progress)
  if (!p) return null
  const step =
    row.status === 'queued' ? (captureBuildReady(p) ? 'waiting' : 'building')
      : row.status === 'running' ? 'capturing'
      : row.status === 'done' ? 'done'
      : row.status === 'stopped' ? 'stopped'
      : 'failed'
  return { runId: row.local_run_id, status: row.status, step, startedAt: row.started_at, pages: p.pages.length, why: step === 'failed' || step === 'stopped' ? (row.error ?? null) : null, explore: !!p.explore }
}
