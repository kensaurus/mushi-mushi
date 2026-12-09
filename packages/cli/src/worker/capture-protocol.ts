/**
 * FILE: packages/cli/src/worker/capture-protocol.ts
 * PURPOSE: Screens captures a local worker takes on its own Android emulator
 *          (ADR 0079), the parts with no I/O: the `capture` block of
 *          worker.json, how the daemon finds adb and an AVD on this machine,
 *          the capture claim it accepts, the folder each screen goes in, and
 *          what the server is told when a capture ends.
 *
 *          A claim carries the console's run id, the app id, a short-lived
 *          download address of the zipped debug APK and the screens to take
 *          (a route each, or the launch screen). Each value is checked here:
 *          the app id becomes an adb argument and a route becomes a string
 *          the WebView navigates to, so nothing else gets through.
 */

import { join } from 'node:path'

/** worker.json `capture`: where adb and the emulator are and which AVD to use. Every field is optional. */
export interface CaptureConfig {
  /** Absolute path to adb (default: the Android SDK's platform-tools). */
  adb?: string
  /** Absolute path to the emulator binary (default: the SDK's emulator/). */
  emulator?: string
  /** The AVD to start when no emulator is running (default: the first one in ~/.android/avd). */
  avd?: string
  /**
   * A Windows scheduled task that starts the emulator in the signed-in
   * session (the GPU needs it), run with `schtasks /Run /TN <task>`.
   */
  startTask?: string
  /** Use this adb serial when several devices are attached (e.g. emulator-5554). */
  serial?: string
  /** A lock file another tool writes while it drives the emulator: while it is there and fresh, captures wait. */
  busyFile?: string
  /** false: never take captures on this machine even with an emulator. */
  enabled?: boolean
}

const TASK_RE = /^[\\A-Za-z0-9 ._-]{1,200}$/
const AVD_RE = /^[A-Za-z0-9._-]{1,100}$/
const SERIAL_RE = /^[A-Za-z0-9.:_-]{1,100}$/

/** Check worker.json's `capture` block; `fail` throws with the config error. */
export function validateCaptureConfig(raw: unknown, fail: (m: string) => never, isAbsolutePath: (p: string) => boolean): CaptureConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('capture must be an object')
  const c = raw as Record<string, unknown>
  const out: CaptureConfig = {}
  for (const [key, value] of Object.entries(c)) {
    switch (key) {
      case 'adb':
      case 'emulator':
      case 'busyFile':
        if (typeof value !== 'string' || !isAbsolutePath(value)) fail(`capture.${key} must be an absolute path`)
        out[key] = value as string
        break
      case 'avd':
        if (typeof value !== 'string' || !AVD_RE.test(value)) fail('capture.avd must be an AVD name (letters, digits, ".", "_" or "-")')
        out.avd = value as string
        break
      case 'startTask':
        if (typeof value !== 'string' || !TASK_RE.test(value)) fail('capture.startTask must be a scheduled task name, like \\glot\\glot-emu-os36')
        out.startTask = value as string
        break
      case 'serial':
        if (typeof value !== 'string' || !SERIAL_RE.test(value)) fail('capture.serial must be an adb serial, like emulator-5554')
        out.serial = value as string
        break
      case 'enabled':
        if (typeof value !== 'boolean') fail('capture.enabled must be true or false')
        out.enabled = value as boolean
        break
      default:
        fail(`unknown capture setting "${key.slice(0, 40)}"`)
    }
  }
  return out
}

/** What the daemon found on this machine to take captures with. */
export interface CaptureSetup {
  adb: string
  emulator: string | null
  avd: string | null
  startTask: string | null
  serial: string | null
  busyFile: string | null
}

/** The Android SDK this machine most likely has, from the environment and the platform's default place. */
function sdkRoots(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string[] {
  const roots = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT].filter((x): x is string => !!x && x.trim().length > 0)
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    roots.push(join(local, 'Android', 'Sdk'))
  } else if (platform === 'darwin') {
    roots.push(join(home, 'Library', 'Android', 'sdk'))
  } else {
    roots.push(join(home, 'Android', 'Sdk'))
  }
  return [...new Set(roots)]
}

/**
 * Pure: adb and an AVD this machine can take captures with, or why not.
 * worker.json wins; otherwise the SDK's own tools and the AVDs in
 * ~/.android/avd (ANDROID_AVD_HOME). A machine needs adb and either an AVD to
 * start or a task that starts one.
 */
export function detectCaptureSetup(
  cfg: CaptureConfig | undefined,
  o: { env: NodeJS.ProcessEnv; platform: NodeJS.Platform; home: string; exists: (p: string) => boolean; listAvds: (dir: string) => string[] },
): { ok: true; setup: CaptureSetup } | { ok: false; why: string } {
  if (cfg?.enabled === false) return { ok: false, why: 'captures are off in worker.json (capture.enabled: false)' }
  const exe = o.platform === 'win32' ? '.exe' : ''
  const roots = sdkRoots(o.env, o.platform, o.home)
  const adb = cfg?.adb ?? roots.map((r) => join(r, 'platform-tools', `adb${exe}`)).find((p) => o.exists(p)) ?? null
  if (!adb || !o.exists(adb)) return { ok: false, why: "no adb found (install Android Studio's SDK platform tools, or set capture.adb in worker.json)" }
  const emulator = cfg?.emulator ?? roots.map((r) => join(r, 'emulator', `emulator${exe}`)).find((p) => o.exists(p)) ?? null
  const avdHome = o.env.ANDROID_AVD_HOME || join(o.env.ANDROID_USER_HOME || join(o.home, '.android'), 'avd')
  const avds = o.listAvds(avdHome).filter((n) => AVD_RE.test(n)).sort()
  const avd = cfg?.avd ?? avds[0] ?? null
  const startTask = o.platform === 'win32' ? (cfg?.startTask ?? null) : null
  if (!startTask && !(avd && emulator && o.exists(emulator))) {
    return { ok: false, why: avd ? "no Android emulator found (install it in Android Studio's SDK Manager, or set capture.emulator)" : 'no Android emulator (AVD) on this machine (make one in Android Studio, or set capture.avd)' }
  }
  return { ok: true, setup: { adb, emulator: emulator && o.exists(emulator) ? emulator : null, avd, startTask, serial: cfg?.serial ?? null, busyFile: cfg?.busyFile ?? null } }
}

// ── The claim ───────────────────────────────────────────────────────────────

export interface CapturePage {
  key: string
  /** The route to open in the app's WebView; null = the launch screen. */
  path: string | null
  label: string
}

export interface CaptureTarget {
  runId: string
  platform: 'android'
  appId: string
  apkUrl: string
  pages: CapturePage[]
}

const RUN_ID_RE = /^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/
const APP_ID_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/
/** A route: a path of plain URL characters, never a script or another origin. */
const ROUTE_RE = /^\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/-]{0,299}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
type Parsed<T> = { ok: true; value: T } | { ok: false; message: string }

/**
 * A website's signed-in pages (ADR 0110): the daemon's mushi-ux opens the
 * address in its own browser, signs in with `account` when the server sent
 * one, takes each page and uploads them into the run. `account` is in this
 * claim only: never logged, never written to a file, never in argv.
 */
export interface WebCaptureTarget {
  runId: string
  platform: 'web'
  url: string
  viewport: { width: number; height: number }
  pages: Array<{ key: string; path: string; label: string }>
  account: { email: string; password: string; name: string } | null
  /**
   * Screens explore (ADR 0137), only on a claim for the 'screens_explore'
   * take: start from `pages` and explore the app as the persona. Absent on a
   * plain 'screens_web' claim, whose meaning never changes (ADR 0110).
   */
  explore?: WebExplore
}

/** What an explore claim adds. Every list is checked and capped here; mushi-ux checks it again. */
export interface WebExplore {
  budget: { maxStates: number; maxDepth: number; minutes: number }
  visitorRoutes: string[]
  persona: { id: string | null; label: string; locale: string | null } | null
  allowRead: string[]
  dontClick: string[]
}

/** The take a daemon sends when its mushi-ux explores (ADR 0137). */
export const CAPTURE_EXPLORE_TAKE = 'screens_explore'

const EMAIL_RE = /^[^\s@]{1,200}@[^\s@]{1,200}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LOCALE_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/
const READ_RULE_RE = /^POST (?:(?:\/[A-Za-z0-9._~/-]*)?\/rest\/v1\/rpc\/[A-Za-z_][A-Za-z0-9_]{0,62}|\/[A-Za-z0-9._~/-]*graphql)$/

/** An explore claim's extra fields, checked field by field, or a message. @internal Exported for tests only. */
export function parseWebExplore(raw: unknown): Parsed<WebExplore> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: "the explore claim's settings are malformed" }
  const e = raw as Record<string, unknown>
  const b = (e.budget ?? {}) as Record<string, unknown>
  const int = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null)
  const maxStates = int(b.maxStates, 1, 200)
  const maxDepth = int(b.maxDepth, 1, 4)
  const minutes = int(b.minutes, 1, 18)
  if (maxStates === null || maxDepth === null || minutes === null) return { ok: false, message: "the explore claim's budget is malformed" }
  const list = (v: unknown, max: number, ok: (s: string) => boolean): string[] | null => {
    if (v === undefined || v === null) return []
    if (!Array.isArray(v) || v.length > max) return null
    const out: string[] = []
    for (const x of v) {
      if (typeof x !== 'string' || CONTROL_RE.test(x) || !ok(x)) return null
      if (!out.includes(x)) out.push(x)
    }
    return out
  }
  const visitorRoutes = list(e.visitorRoutes, 200, (s) => ROUTE_RE.test(s))
  const allowRead = list(e.allowRead, 20, (s) => READ_RULE_RE.test(s))
  const dontClick = list(e.dontClick, 50, (s) => s.trim().length > 0 && s.length <= 200)
  if (!visitorRoutes || !allowRead || !dontClick) return { ok: false, message: "a list in the explore claim is malformed" }
  let persona: WebExplore['persona'] = null
  if (e.persona != null) {
    const p = e.persona as Record<string, unknown>
    const label = typeof p.label === 'string' && p.label.trim() && p.label.length <= 80 && !CONTROL_RE.test(p.label) ? p.label.trim() : null
    if (!label) return { ok: false, message: "the explore claim's persona is malformed" }
    persona = {
      id: typeof p.id === 'string' && UUID_RE.test(p.id) ? p.id : null,
      label,
      locale: typeof p.locale === 'string' && LOCALE_RE.test(p.locale) ? p.locale : null,
    }
  }
  return { ok: true, value: { budget: { maxStates, maxDepth, minutes }, visitorRoutes, persona, allowRead, dontClick } }
}

/** A web capture claim's target, checked field by field. The errors never repeat the account. */
function parseWebCaptureTarget(t: Record<string, unknown>, runId: string): Parsed<WebCaptureTarget> {
  let url: URL
  try {
    url = new URL(String(t.url))
  } catch {
    return { ok: false, message: "the web capture claim's address is not a web address" }
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password || String(t.url).length > 500) {
    return { ok: false, message: "the web capture claim's address is not https" }
  }
  const v = (t.viewport ?? {}) as Record<string, unknown>
  const size = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 320 && n <= 3840
  if (!size(v.width) || !size(v.height)) return { ok: false, message: "the web capture claim's browser size is malformed" }
  if (!Array.isArray(t.pages) || t.pages.length < 1 || t.pages.length > 25) return { ok: false, message: 'the web capture claim has no pages to take' }
  const pages: WebCaptureTarget['pages'] = []
  for (const p of t.pages as Array<Record<string, unknown>>) {
    const path = p?.path
    if (typeof path !== 'string' || !ROUTE_RE.test(path)) return { ok: false, message: 'a page in the web capture claim is not a plain path' }
    const key = typeof p.key === 'string' && p.key.length <= 300 && !CONTROL_RE.test(p.key) && p.key.startsWith('/') ? p.key : null
    const label = typeof p.label === 'string' && p.label.trim() && p.label.length <= 120 && !CONTROL_RE.test(p.label) ? p.label.trim() : null
    if (!key || !label) return { ok: false, message: 'a page in the web capture claim is malformed' }
    pages.push({ key, path, label })
  }
  let account: WebCaptureTarget['account'] = null
  if (t.account != null) {
    const a = t.account as Record<string, unknown>
    const ok =
      typeof a.email === 'string' && a.email.length <= 320 && EMAIL_RE.test(a.email) && !CONTROL_RE.test(a.email) &&
      typeof a.password === 'string' && a.password.length >= 1 && a.password.length <= 200 && !CONTROL_RE.test(a.password)
    if (!ok) return { ok: false, message: "the web capture claim's test account is malformed" }
    const name = typeof a.name === 'string' && a.name.trim() && a.name.length <= 80 && !CONTROL_RE.test(a.name) ? a.name.trim() : 'Test visitor'
    account = { email: a.email as string, password: a.password as string, name }
  }
  // An explore claim (ADR 0137): only the 'explore' block is new; everything above is a web capture's.
  if (t.mode !== undefined && t.mode !== 'pages' && t.mode !== 'explore') return { ok: false, message: 'the web capture claim asks for a mode this worker does not know' }
  if (t.mode === 'explore') {
    const ex = parseWebExplore(t.explore)
    if (!ex.ok) return ex
    return { ok: true, value: { runId, platform: 'web', url: url.toString(), viewport: { width: v.width, height: v.height }, pages, account, explore: ex.value } }
  }
  return { ok: true, value: { runId, platform: 'web', url: url.toString(), viewport: { width: v.width, height: v.height }, pages, account } }
}

/**
 * A fix's branch capture (ADR 0112): the worker serves the fix's merge-base
 * and its head from its own clone, in its sandbox with the app's serve
 * command, takes the same pages from both and uploads them into one run.
 */
export interface BranchCaptureTarget {
  runId: string
  platform: 'branch'
  /** owner/repo */
  repo: string
  headSha: string
  /** The branch the fix targets; null = the repo's default branch. */
  baseRef: string | null
  pages: Array<{ key: string; path: string; label: string }>
  viewport: { width: number; height: number }
  /** The app's own command; {port} is filled in. Run by sh in the sandbox. */
  serveCommand: string
  account: { email: string; password: string; name: string } | null
}

const SHA40_RE = /^[0-9a-f]{40}$/
const REPO_SLUG_RE = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/
const GIT_REF_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._\/-]{1,200}$/

/** A branch capture claim's target, checked field by field. The errors never repeat the account. */
function parseBranchCaptureTarget(t: Record<string, unknown>, runId: string): Parsed<BranchCaptureTarget> {
  if (typeof t.repo !== 'string' || !REPO_SLUG_RE.test(t.repo)) return { ok: false, message: "the branch capture claim's repository is malformed" }
  if (typeof t.headSha !== 'string' || !SHA40_RE.test(t.headSha)) return { ok: false, message: "the branch capture claim's commit is malformed" }
  if (t.baseRef != null && (typeof t.baseRef !== 'string' || !GIT_REF_RE.test(t.baseRef))) return { ok: false, message: "the branch capture claim's base branch is malformed" }
  if (typeof t.serveCommand !== 'string' || !t.serveCommand.trim() || t.serveCommand.length > 300 || CONTROL_RE.test(t.serveCommand)) {
    return { ok: false, message: "the branch capture claim's serve command is malformed" }
  }
  // The rest is a web capture's: the same pages, browser size and test account rules.
  const web = parseWebCaptureTarget({ ...t, url: 'http://127.0.0.1/' }, runId)
  if (!web.ok) return { ok: false, message: web.message.replace('web capture', 'branch capture') }
  if (web.value.pages.length > 8) return { ok: false, message: 'the branch capture claim has too many pages' }
  return {
    ok: true,
    value: { runId, platform: 'branch', repo: t.repo, headSha: t.headSha, baseRef: (t.baseRef as string | null) ?? null, pages: web.value.pages, viewport: web.value.viewport, serveCommand: t.serveCommand.trim(), account: web.value.account },
  }
}

/** The capture claim's target, checked field by field. Anything else is refused. */
export function parseCaptureTarget(raw: unknown): Parsed<CaptureTarget | WebCaptureTarget | BranchCaptureTarget> {
  const t = (raw ?? {}) as Record<string, unknown>
  if (typeof t.runId !== 'string' || !RUN_ID_RE.test(t.runId)) return { ok: false, message: 'the capture claim has no run id' }
  if (t.platform === 'web') return parseWebCaptureTarget(t, t.runId)
  if (t.platform === 'branch') return parseBranchCaptureTarget(t, t.runId)
  if (t.platform !== 'android') return { ok: false, message: 'the capture claim is not for Android' }
  if (typeof t.appId !== 'string' || t.appId.length > 150 || !APP_ID_RE.test(t.appId)) return { ok: false, message: "the capture claim's app id is malformed" }
  let url: URL
  try {
    url = new URL(String(t.apkUrl))
  } catch {
    return { ok: false, message: "the capture claim's build address is not a web address" }
  }
  if (url.protocol !== 'https:' || url.username || url.password || String(t.apkUrl).length > 4000) return { ok: false, message: "the capture claim's build address is not https" }
  if (!Array.isArray(t.pages) || t.pages.length < 1 || t.pages.length > 25) return { ok: false, message: 'the capture claim has no screens to take' }
  const pages: CapturePage[] = []
  for (const p of t.pages as Array<Record<string, unknown>>) {
    const path = p?.path ?? null
    if (path !== null && (typeof path !== 'string' || !ROUTE_RE.test(path))) return { ok: false, message: 'a screen in the capture claim is not a plain route' }
    const key = typeof p.key === 'string' && p.key.length <= 300 && !CONTROL_RE.test(p.key) && p.key.startsWith('/') ? p.key : null
    const label = typeof p.label === 'string' && p.label.trim() && p.label.length <= 120 && !CONTROL_RE.test(p.label) ? p.label.trim() : null
    if (!key || !label) return { ok: false, message: 'a screen in the capture claim is malformed' }
    pages.push({ key, path: path as string | null, label })
  }
  return { ok: true, value: { runId: t.runId, platform: 'android', appId: t.appId, apkUrl: url.toString(), pages } }
}

/** Pure: the folder a screen goes in under <dir>/pages ("01-launch", "02-learn-thai-tones"), unique and in plan order. */
export function screenFolder(page: CapturePage, index: number): string {
  const slug = (page.path ?? 'launch').replace(/^\/+/, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 60) || 'home'
  return `${String(index + 1).padStart(2, '0')}-${slug}`
}

// ── The outcome ─────────────────────────────────────────────────────────────

/** Where a capture stopped, for the server's run line and the infra/code split. */
export type CaptureStage = 'busy' | 'download' | 'device' | 'install' | 'launch' | 'capture' | 'upload' | 'done'

export interface CaptureOutcome {
  result: 'ran' | 'failed' | 'skipped' | 'stopped' | 'timeout'
  failureKind?: 'infra' | 'code'
  detail: string
}

/**
 * Pure: what the server is told. The machine's problems (no device, a
 * download or adb that failed) are infra; an APK that will not install or
 * start, or an upload the server refused, is the app's or the run's (code).
 */
export function captureOutcome(stage: CaptureStage, o: { message?: string; aborted?: boolean; timedOut?: boolean; screens?: number; summary?: string | null }): CaptureOutcome {
  const why = (o.message ?? '').replace(/\s+/g, ' ').trim().slice(0, 600)
  if (o.aborted) return { result: 'stopped', detail: 'The worker stopped before the capture finished.' }
  if (o.timedOut) return { result: 'timeout', failureKind: 'infra', detail: `The capture took too long and was stopped while ${STAGE_WORDS[stage]}.` }
  switch (stage) {
    case 'done':
      return { result: 'ran', detail: o.summary || `${o.screens ?? 0} screen(s) taken and sent to Mushi.` }
    case 'busy':
      return { result: 'skipped', detail: why || 'The emulator on this computer was busy with something else, so the capture did not run. Press Capture now again later.' }
    case 'install':
    case 'launch':
      return { result: 'failed', failureKind: 'code', detail: `The app did not ${stage === 'install' ? 'install' : 'start'} on the emulator${why ? `: ${why}` : '.'}` }
    case 'upload':
      return { result: 'failed', failureKind: 'code', detail: `The screens were taken but not sent to Mushi${why ? `: ${why}` : '.'}` }
    default:
      return { result: 'failed', failureKind: 'infra', detail: `The capture failed while ${STAGE_WORDS[stage]}${why ? `: ${why}` : '.'}` }
  }
}

const STAGE_WORDS: Record<CaptureStage, string> = {
  busy: 'waiting for the emulator',
  download: "downloading the app's build",
  device: 'starting the emulator',
  install: 'installing the app',
  launch: 'opening the app',
  capture: 'taking the screens',
  upload: 'sending the screens to Mushi',
  done: 'finishing',
}

// ── Reading adb's answers ───────────────────────────────────────────────────

/** Pure: devices adb lists as ready (`adb devices`), in its order. */
export function parseAdbDevices(out: string): string[] {
  return out
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((f) => f.length >= 2 && f[1] === 'device' && SERIAL_RE.test(f[0]!))
    .map((f) => f[0]!)
}

/** Pure: every emulator adb lists, ready or not (`offline` while it boots or hangs), in its order. */
export function parseAdbEmulators(out: string): string[] {
  return out
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((f) => f.length >= 2 && /^emulator-\d{1,5}$/.test(f[0]!))
    .map((f) => f[0]!)
}

/**
 * Pure: the emulators a capture stops when it ends. Only one it started: the device it used, or, when
 * that never finished starting, the emulators adb lists now that were not there before it started
 * (2026-12-05: a boot that timed out stayed `offline`, so the next capture started a second copy).
 */
export function emulatorsToStop(s: { started: boolean; serial: string | null; before: readonly string[]; now: readonly string[] }): string[] {
  if (!s.started) return []
  if (s.serial) return [s.serial]
  return s.now.filter((e) => !s.before.includes(e))
}

/**
 * Pure: why opening the app failed, from the answer to `adb shell monkey -p <id> -c LAUNCHER 1`, or
 * null when it opened. Only monkey's "No activities found" means the app has no launcher screen; an
 * adb error means the emulator went away (2026-12-05: an emulator that vanished mid-capture was
 * reported as "<app> has no launcher screen", for an app that had opened an hour before).
 */
export function launchFailure(r: { code: number | null; stdout: string; stderr: string }, appId: string, tail: string): { stage: 'device' | 'launch'; message: string } | null {
  if (/No activities found/i.test(r.stdout)) return { stage: 'launch', message: `${appId} has no launcher screen` }
  if (r.code === 0) return null
  const why = tail ? `: ${tail}` : ''
  if (/device .*not found|device offline|no devices\/emulators|device still connecting|error: closed/i.test(`${r.stdout} ${r.stderr}`)) {
    return { stage: 'device', message: `the emulator stopped answering while opening ${appId}${why}` }
  }
  return { stage: 'launch', message: `${appId} did not open${why}` }
}

/** Pure: the installed app's version and build from `dumpsys package <id>`. */
export function parseDumpsysVersion(out: string): { versionName: string | null; versionCode: string | null } {
  const clean = out.replace(/\r/g, '')
  const name = /versionName=([^\s]+)/.exec(clean)?.[1] ?? null
  const code = /versionCode=(\d+)/.exec(clean)?.[1] ?? null
  return { versionName: name && name.length <= 40 && !CONTROL_RE.test(name) ? name : null, versionCode: code && code.length <= 20 ? code : null }
}

/**
 * Pure: the `build.json` a capture folder carries, which `mushi-ux upload`
 * (0.5.2 and later) sends as the run's app version, build number, OS and
 * device (POST /v1/ux/captures). A field the device did not report is left
 * out, never guessed.
 */
export function captureBuildFile(ver: { versionName: string | null; versionCode: string | null }, osRelease: string, now: Date): Record<string, string> {
  const osv = osRelease.trim()
  return {
    capturedAt: now.toISOString(),
    ...(ver.versionName ? { appVersion: ver.versionName } : {}),
    ...(ver.versionCode ? { buildNumber: ver.versionCode } : {}),
    ...(/^[0-9.]{1,10}$/.test(osv) ? { osVersion: `Android ${osv}` } : {}),
    deviceModel: emulatorName(osv),
  }
}

/**
 * Pure: the device in plain words, from the OS the emulator reports: "Android
 * 16 emulator". Never the AVD's own name (owner's re-check 2026-12-01: a glot.it
 * check said "twm_qa_os36", another app's emulator).
 */
export function emulatorName(osRelease: string): string {
  const osv = osRelease.trim()
  return /^[0-9.]{1,10}$/.test(osv) ? `Android ${osv} emulator` : 'Android emulator'
}

/**
 * Runs in the app's WebView right before each screenshot (R1, owner's re-check
 * 2026-12-01): turns on the web SDK's capture switch, hides Mushi's own report
 * sheet (its root, `#mushi-mushi-widget`), and answers whether a sheet is open
 * and would still show, and the page's visible text. The same rule as the
 * server's website check (_shared/mushi-capture-guard.ts).
 */
export const SHEET_GUARD_EXPRESSION = `(() => {
  try { window.__MUSHI_CAPTURE__ = true; sessionStorage.setItem('mushi:capture', '1'); } catch (e) {}
  try {
    if (!document.getElementById('mushi-capture-hide')) {
      const s = document.createElement('style');
      s.id = 'mushi-capture-hide';
      s.textContent = '#mushi-mushi-widget{display:none!important;visibility:hidden!important}';
      (document.head || document.documentElement).appendChild(s);
    }
  } catch (e) {}
  const h = document.querySelector('#mushi-mushi-widget');
  const p = h && h.shadowRoot ? h.shadowRoot.querySelector('.mushi-panel.open') : null;
  let shows = false;
  if (p && h) { const cs = getComputedStyle(h); shows = cs.display !== 'none' && cs.visibility !== 'hidden'; }
  const text = document.body ? String(document.body.innerText || '').slice(0, 12000) : '';
  return JSON.stringify({ open: !!p, shows: shows, text: text });
})()`

/** Pure: SHEET_GUARD_EXPRESSION's answer, or null when the page did not run it. */
export function readSheetGuard(value: unknown): { open: boolean; shows: boolean; text: string } | null {
  if (typeof value !== 'string') return null
  try {
    const o = JSON.parse(value) as { open?: unknown; shows?: unknown; text?: unknown }
    return { open: o.open === true, shows: o.shows === true, text: typeof o.text === 'string' ? o.text : '' }
  } catch {
    return null
  }
}

/**
 * Pure: the page shows translation keys where its words should be
 * ("lessonStepStory", "categories.economics"): three or more distinct, and
 * at least 2% of its words. The same rule as the server's website check (W3:
 * one screen scored 4 with its keys showing and 7 once its words loaded).
 */
export function showsMessageKeys(text: string): boolean {
  const camel = (text.match(/\b[a-z]+[A-Z][a-zA-Z]{3,}\b/g) ?? []).filter((w) => w.length >= 8)
  const dotted = (text.match(/\b[a-z][a-zA-Z]{2,}\.[a-z][a-zA-Z]{2,}(?:\.[a-z][a-zA-Z]{2,})*\b/g) ?? []).filter(
    (w) => !/\.(?:com|org|net|io|us|dev|app|co|jp|uk|de|fr|ai|me|info|html?|js|css|png|jpe?g|svg)$/.test(w),
  )
  const keys = new Set([...camel, ...dotted]).size
  if (keys < 3) return false
  return keys >= text.split(/\s+/).filter(Boolean).length * 0.02
}

/** Pure: pixels per point from `wm density` ("Physical density: 420" → 2.625; an override wins). */
export function parseDensity(out: string): number | null {
  const override = /Override density:\s*(\d+)/.exec(out)?.[1]
  const physical = /Physical density:\s*(\d+)/.exec(out)?.[1]
  const dpi = Number(override ?? physical)
  return Number.isFinite(dpi) && dpi >= 80 && dpi <= 960 ? Math.round((dpi / 160) * 1000) / 1000 : null
}

/** Pure: the XML of `uiautomator dump /dev/tty`, without the line it prints after. */
export function uiautomatorXml(out: string): string | null {
  const start = out.indexOf('<?xml')
  const end = out.lastIndexOf('</hierarchy>')
  return start >= 0 && end > start ? out.slice(start, end + '</hierarchy>'.length) : null
}
