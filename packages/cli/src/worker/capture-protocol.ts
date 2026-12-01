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

/** The capture claim's target, checked field by field. Anything else is refused. */
export function parseCaptureTarget(raw: unknown): Parsed<CaptureTarget> {
  const t = (raw ?? {}) as Record<string, unknown>
  if (typeof t.runId !== 'string' || !RUN_ID_RE.test(t.runId)) return { ok: false, message: 'the capture claim has no run id' }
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
    deviceModel: 'Android emulator',
  }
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
