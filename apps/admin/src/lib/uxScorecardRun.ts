/** One check (run) of the UX scorecard: the shapes the server sends for it, and its platform, device and score bands in words. */

/** Where a run's screens came from (ADR 0073): a browser, or a phone app's own screenshots. */
const UX_PLATFORMS = ['web', 'ios', 'android', 'flutter', 'react_native', 'capacitor', 'other'] as const
type UxPlatform = (typeof UX_PLATFORMS)[number]
type UxCaptureSource = 'playwright' | 'maestro' | 'adb' | 'simctl' | 'sdk' | 'other'

/** The server's capturesDetail labels, so the run line and its detail use the same words. */
const UX_PLATFORM_LABEL: Readonly<Record<UxPlatform, string>> = {
  web: 'Web',
  ios: 'iOS',
  android: 'Android',
  flutter: 'Flutter',
  react_native: 'React Native',
  capacitor: 'Capacitor',
  other: 'App',
}

/** Screens in each score band: needs work (4 or less), OK with problems (5–6), good (7 or more). */
export interface ScoreBands {
  needsWork: number
  ok: number
  good: number
}

/**
 * The one way Screens and Home say how a check's screens did: the spread over
 * the three bands, never one typical number (ADR 0133: a judgement is not
 * collapsed into one number; review P2-12, 2026-12-09). A numeric score stays
 * only on each screen's own tile. "0 need work · 14 OK with problems · 56 good".
 */
export function screensBandsLine(b: ScoreBands): string {
  return `${b.needsWork} need work · ${b.ok} OK with problems · ${b.good} good`
}

export interface UxScorecardRun {
  local_run_id: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'stopped'
  model: string | null
  /** Null for a native capture run: it has screens, not a start page. */
  start_url: string | null
  detail: string | null
  counts: { pages?: number; scored?: number; failed?: number; mean?: number | null; typical?: number | null; duplicates?: number; causes?: number; prompt?: string; bands?: ScoreBands } | null
  started_at: string
  finished_at: string | null
  error: string | null
  /** Absent on rows from before native captures: those are web runs. */
  platform?: UxPlatform | null
  device?: string | null
  capture_source?: UxCaptureSource | null
  /** Screens the run actually saved (the GET counts them; counts.pages is the number sent). */
  saved?: number | null
  /** Under half the screens of a check of the same kind that week: listed as partial, never the headline (absent on an older server). */
  partial?: boolean
  /** Which build the screens show (absent before 2026-11-30). */
  app_version?: string | null
  build_number?: string | null
  ota_id?: string | null
  commit_sha?: string | null
  env_url?: string | null
  captured_at?: string | null
  os_version?: string | null
  device_model?: string | null
  /** A website check's own line (batch 4): null for uploads and phone captures. */
  siteCheck?: UxSiteCheckLine | null
  /** A phone capture's plan (R4): the screens it set out to take, of the screens the app is known to have (null before 2026-12-02). */
  appCapture?: { planned: number; known: number | null } | null
  /** A folder's review: `by` the server, or the page or terminal that sent it; `sending` while its pictures arrive; `stalled` once nobody is left to finish it (P-UP1). */
  upload?: { scored: number; total: number; stalled: boolean; by?: 'server' | 'page'; sending?: boolean } | null
}

/** The version a website check read: from the site itself, or from the app's bug reports. */
interface UxSiteCheckVersion {
  appVersion: string | null
  buildNumber: string | null
  from: 'site' | 'reports'
}

/** GET …/ux-scorecard runs[].siteCheck. */
interface UxSiteCheckLine {
  /** The full address checked. */
  address: string | null
  /** Pages the check took, of `known` pages Mushi found on the site. */
  checked: number
  known: number | null
  /** Pages that did not finish loading (shown, never scored). */
  notLoaded: number
  /** Addresses that showed the site's not-found page (shown, never scored); absent on an older server. */
  notFound?: number
  version: UxSiteCheckVersion | null
  /** "1.4.0 (812)", with "(from reports)" when read from bug reports. */
  versionLabel: string | null
  /** What the check covered: its words ("Your app, signed out", "Public pages"); absent before 2026-12-09. */
  scope?: 'app' | 'app+public' | 'public' | null
  scopeLabel?: string | null
  /** Pages folded into another because they look the same (shown, never scored). */
  lookAlike?: number
  /** Each page's tag, by page key. */
  pages?: Record<string, SitePageTag>
  /** Why the check did not run (Firecrawl out of credits, a refused key); null or absent when it ran. */
  didNotRun?: string | null
}

/** What a website check's tile says about its page (the server's siteCheckPageTags). */
export interface SitePageTag {
  kind: 'app' | 'public'
  /** Signed out, the page showed a sign-in or guest state. */
  guest?: boolean
  /** Where the address ended up, when it moved (path and query). */
  final?: string
  /** Pages this tile stands for, when more than one. */
  like?: number
  /** The page key this one is the same as. */
  same?: string
}

/** A check the server is running: GET …/ux-scorecard `checking`, GET …/ux-site-check `active`. */
export interface UxCheckingNow {
  /** 'upload': the review of a dropped folder. Absent for a website check. */
  kind?: 'upload'
  runId: string
  status?: string
  startedAt: string
  total: number
  captured: number
  scored: number
  failed?: Array<{ page: string; why: string; code?: 'not_loaded' }>
  notLoaded?: number
  step: 'probe' | 'capture' | 'score' | 'group' | 'done' | string
  address?: string | null
  known?: number | null
  version?: UxSiteCheckVersion | null
}

/** A run's platform; a missing or unknown one is a browser run. */
export function runPlatform(run: Pick<UxScorecardRun, 'platform'>): UxPlatform {
  return run.platform && (UX_PLATFORMS as readonly string[]).includes(run.platform) ? run.platform : 'web'
}

/** "Android", "iOS", "Web": the run's platform in words. */
export function runPlatformName(run: Pick<UxScorecardRun, 'platform'>): string {
  return UX_PLATFORM_LABEL[runPlatform(run)]
}

/** Android's version for its API level (developer.android.com/tools/releases/platforms). */
const ANDROID_RELEASE: Readonly<Record<number, string>> = { 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L', 33: '13', 34: '14', 35: '15', 36: '16', 37: '17' }

/**
 * The device in plain words. A worker capture before 2026-12-02 stored the
 * emulator's own name ("twm_qa_os36 (API 36)"; owner's re-check 2026-12-01:
 * even on a glot.it check): that reads "Android 16 emulator".
 */
export function plainDevice(device: string | null | undefined): string | null {
  const d = device?.trim()
  if (!d) return null
  const avd = /^[A-Za-z0-9._-]+\s*\(API (\d{2})\)$/.exec(d)
  if (avd) {
    const release = ANDROID_RELEASE[Number(avd[1])]
    return release ? `Android ${release} emulator` : 'Android emulator'
  }
  return d
}

/** "Android · Pixel 8", "iOS · iPhone 16 simulator", "Web". */
export function runPlatformLabel(run: Pick<UxScorecardRun, 'platform' | 'device'>): string | null {
  const platform = runPlatform(run)
  const device = plainDevice(run.device)
  return device ? `${UX_PLATFORM_LABEL[platform]} · ${device}` : UX_PLATFORM_LABEL[platform]
}

/**
 * The run's detail without the platform and device, for a native run whose
 * badge already says them (the server writes "app · Android · Pixel 8 · viewport 390x844").
 */
export function runDetailWithoutPlatform(run: Pick<UxScorecardRun, 'platform' | 'device' | 'detail'>): string | null {
  if (!run.detail) return null
  const platform = runPlatform(run)
  if (platform === 'web') return run.detail
  const drop = new Set([UX_PLATFORM_LABEL[platform], run.device?.trim() ?? ''].filter(Boolean))
  const rest = run.detail
    .split(' · ')
    .filter((part) => !drop.has(part.trim()))
    .join(' · ')
  return rest || null
}
