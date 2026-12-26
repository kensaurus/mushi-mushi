/**
 * FILE: packages/cli/src/worker/capture.ts
 * PURPOSE: A local worker takes a Screens capture of a phone app on its own
 *          Android emulator (ADR 0079). The app's GitHub workflow only built
 *          the debug APK; this computer does the rest:
 *
 *            1. download the APK (the server handed a short-lived address with
 *               the claim; one more is asked for if it ran out);
 *            2. find a device: a booted emulator, else start the configured
 *               AVD (or the Windows task that starts it); a device another
 *               tool holds (capture.busyFile) or another capture holds waits;
 *            3. `pm clear`, install, launch: the app as a first-time user sees it;
 *            4. each screen: the launch screen, then each route opened inside
 *               the WebView over devtools. With no WebView: the app's own
 *               Maestro flow when the lane's clone has one, else each route
 *               opened by the app's link scheme (ADR 0113, capture-links.ts);
 *               the page left to settle, two screencaps with the first
 *               thrown away;
 *            5. `mushi-ux upload --score` with the worker key: the server takes
 *               it only into this claim's run, on the budget "Capture now"
 *               reserved.
 *
 *          An emulator this worker started is stopped again. Nothing here
 *          prints the build address, a key or a process command line.
 */

import { spawn } from 'node:child_process'
import { closeSync, existsSync, fstatSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { uxCommandLine, uxFolder } from '../commands/ux.js'
import { failureTail, runProc, type Proc } from '../commands/work.js'
import { freshEyesEnv } from './fresh-eyes.js'
import { apkFromZip, navigateExpression, openCdp, type CdpSession } from './capture-io.js'
import {
  captureBuildFile,
  captureOutcome,
  detectCaptureSetup,
  emulatorName,
  emulatorsToStop,
  launchFailure,
  parseAdbDevices,
  parseAdbEmulators,
  parseDensity,
  parseDumpsysVersion,
  readSheetGuard,
  screenFolder,
  SHEET_GUARD_EXPRESSION,
  showsMessageKeys,
  type CaptureConfig,
  type CaptureOutcome,
  type CaptureSetup,
  type CaptureStage,
  type CaptureTarget,
} from './capture-protocol.js'
import { clearSystemDialogs, stillDumper, walkLinks } from './capture-links.js'
import { EXPO_ROUTER_APP_PARENTS, EXPO_ROUTER_DIRS, expoRouterRoutes, parseLinkSchemes, pickLinkScheme, systemDialogReason, withAppRoutes } from './capture-routes.js'

/** A whole capture: the emulator's boot, the screens and the scoring. The lease (45 min) is renewed by the heartbeat. */
const CAPTURE_TIMEOUT_MS = 40 * 60_000
// A cold boot on a busy computer took just over 5 minutes twice in a row (2026-12-05), so 5 failed captures that would have worked.
const BOOT_TIMEOUT_MS = 10 * 60_000
const BUSY_WAIT_MS = 10 * 60_000
const APK_MAX_BYTES = 400 * 1024 * 1024
/** After the page says it is loaded, the time its animations and data get before the screenshot. */
const SETTLE_MS = 2500
/** A screen opened by a link has no load event to wait for: its navigation, data and animations get this long. */
const LINK_SETTLE_MS = 4500
/** A screen that came out blank (no words or labels) gets this much more, once, before it is marked not captured. */
const BLANK_WAIT_MS = 10_000
/** A lock older than this is a capture that died. */
const LOCK_STALE_MS = 50 * 60_000

/**
 * The routes of the app's Expo Router folder in the lane's clone (app/,
 * src/app/, apps/<name>/app, apps/<name>/src/app: the first with a
 * _layout file), or none. Read only: names of files, never their contents.
 * @internal Exported for tests only.
 */
export function expoRouterRoutesIn(repoDir: string): string[] {
  try {
    const roots: string[] = EXPO_ROUTER_DIRS.map((d) => join(repoDir, d))
    for (const parent of EXPO_ROUTER_APP_PARENTS) {
      const p = join(repoDir, parent)
      if (!existsSync(p)) continue
      for (const e of readdirSync(p, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.isDirectory()) roots.push(...EXPO_ROUTER_DIRS.map((d) => join(p, e.name, d)))
      }
    }
    const root = roots.find((r) => ['tsx', 'ts', 'jsx', 'js'].some((x) => existsSync(join(r, `_layout.${x}`))))
    if (!root) return []
    const files: string[] = []
    const walk = (dir: string, rel: string, depth: number) => {
      if (depth > 8 || files.length >= 2000) return
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue
        const name = rel ? `${rel}/${e.name}` : e.name
        if (e.isDirectory()) walk(join(dir, e.name), name, depth + 1)
        else if (e.isFile()) files.push(name)
      }
    }
    walk(root, '', 0)
    return expoRouterRoutes(files)
  } catch {
    return []
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      resolve()
    }, { once: true })
  })

/** What this machine has for captures, read once when the daemon starts. */
export function findCaptureSetup(cfg: CaptureConfig | undefined, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) {
  return detectCaptureSetup(cfg, {
    env,
    platform,
    home: homedir(),
    exists: (p) => isAbsolute(p) && existsSync(p),
    listAvds: (dir) => {
      try {
        return readdirSync(dir).filter((n) => n.endsWith('.ini')).map((n) => n.slice(0, -4))
      } catch {
        return []
      }
    },
  })
}

class Stop extends Error {
  constructor(readonly stage: CaptureStage, message: string) {
    super(message)
  }
}

interface RunOpts {
  claimId: string
  projectId: string
  /** The lane's clone, for the app's own Maestro flow when there is no WebView. */
  repoDir: string | null
  apiKey: string
  endpoint: string
  setup: CaptureSetup
  signal: AbortSignal
  log: (line: string) => void
  /** A fresh build address for this claim (POST /v1/worker/claims/:id/apk). */
  freshApkUrl: () => Promise<string | null>
  run?: typeof runProc
  fetchImpl?: typeof fetch
  env?: NodeJS.ProcessEnv
}

/** This machine's lock on the emulator: one capture at a time, and none while another tool says it is busy. */
// The lock lives in the worker's own folder (never the shared temp dir), and a
// stale one is taken over through its open handle, not checked by path and then
// removed (CodeQL js/insecure-temporary-file, js/file-system-race).
/** @internal Exported for tests only. */
export function takeLock(file: string): boolean {
  const mark = JSON.stringify({ pid: process.pid, at: new Date().toISOString() })
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const fd = openSync(file, 'wx', 0o600)
    try {
      writeFileSync(fd, mark)
    } finally {
      closeSync(fd)
    }
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return false
  }
  try {
    const fd = openSync(file, 'r+')
    try {
      if (Date.now() - fstatSync(fd).mtimeMs <= LOCK_STALE_MS) return false
      ftruncateSync(fd, 0)
      writeSync(fd, mark, 0)
      return true
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}

/** @internal Exported for tests only. Where this machine's capture lock lives. */
export function captureLockPath(home = homedir()): string {
  return join(home, '.cache', 'mushi-work', 'screens-capture.lock')
}

/** Another tool's lock file (e.g. the device-pool's): busy while it is there and not past its expiresAt. */
function foreignBusy(file: string | null, now = Date.now()): boolean {
  if (!file || !existsSync(file)) return false
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { expiresAt?: string }
    return !j.expiresAt || Date.parse(j.expiresAt) > now
  } catch {
    return true
  }
}

/** Take one capture and say how it ended. Never throws. */
export async function runCaptureClaim(t: CaptureTarget, o: RunOpts): Promise<CaptureOutcome> {
  const run = o.run ?? runProc
  const doFetch = o.fetchImpl ?? fetch
  const s = o.setup
  const adb = (args: string[], timeoutMs = 60_000) => run(s.adb, args, { timeoutMs, signal: o.signal })
  const deadline = Date.now() + CAPTURE_TIMEOUT_MS
  const lockFile = captureLockPath()
  const work = mkdtempSync(join(tmpdir(), 'mushi-capture-'))
  let stage: CaptureStage = 'busy'
  let locked = false
  let serial: string | null = null
  let started = false
  // The emulators adb listed before this capture started one, so a boot that never finishes stops only its own.
  let emulatorsBefore: string[] = []
  let forward: string | null = null
  /** Puts the emulator's animation speeds back when the capture stopped them (stillDumper). */
  let restoreAnimations: (() => Promise<void>) | null = null
  let cdp: CdpSession | null = null
  const timedOut = () => Date.now() > deadline
  try {
    // 1. The emulator is ours for this capture, or we wait.
    const waitUntil = Date.now() + BUSY_WAIT_MS
    for (;;) {
      if (!foreignBusy(s.busyFile) && takeLock(lockFile)) {
        locked = true
        break
      }
      if (o.signal.aborted) return captureOutcome(stage, { aborted: true })
      if (Date.now() > waitUntil) throw new Stop('busy', 'The emulator on this computer stayed busy for 10 minutes, so the capture did not run. Press Capture now again later.')
      await sleep(30_000, o.signal)
    }

    // 2. The build.
    stage = 'download'
    o.log(`  downloading the build of ${t.appId}`)
    let res = await doFetch(t.apkUrl, { signal: o.signal }).catch(() => null)
    if (!res || res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
      // The address lasts about a minute: ask the server for a new one, once.
      const again = await o.freshApkUrl()
      if (!again) throw new Stop('download', 'GitHub no longer hands over this build. Press Capture now again.')
      res = await doFetch(again, { signal: o.signal }).catch(() => null)
    }
    if (!res?.ok) throw new Stop('download', `the download answered ${res?.status ?? 'nothing'}`)
    const size = Number(res.headers.get('content-length') ?? 0)
    if (size > APK_MAX_BYTES) throw new Stop('download', 'the build is over 400 MB')
    const zip = Buffer.from(await res.arrayBuffer())
    if (zip.length > APK_MAX_BYTES) throw new Stop('download', 'the build is over 400 MB')
    const unpacked = apkFromZip(zip)
    if (!unpacked.ok) throw new Stop('download', unpacked.message)
    const apkPath = join(work, 'app-debug.apk')
    writeFileSync(apkPath, unpacked.apk)

    // 3. A device: a booted emulator, else one this worker starts.
    stage = 'device'
    const ready = async (): Promise<string | null> => {
      const list = parseAdbDevices((await adb(['devices'], 30_000)).stdout)
      const pick = s.serial ? list.find((x) => x === s.serial) : (list.find((x) => x.startsWith('emulator-')) ?? list[0])
      if (!pick) return null
      const boot = await adb(['-s', pick, 'shell', 'getprop', 'sys.boot_completed'], 20_000)
      return boot.stdout.trim() === '1' ? pick : null
    }
    serial = await ready()
    if (!serial) {
      emulatorsBefore = parseAdbEmulators((await adb(['devices'], 30_000)).stdout)
      if (s.startTask) {
        o.log(`  starting the emulator (task ${s.startTask})`)
        const r = await run('schtasks', ['/Run', '/TN', s.startTask], { timeoutMs: 30_000, signal: o.signal })
        if (r.code !== 0) throw new Stop('device', `the scheduled task ${s.startTask} did not start: ${failureTail(r, 200)}`)
      } else if (s.emulator && s.avd) {
        o.log(`  starting the emulator ${s.avd}`)
        // Detached: the emulator outlives no one but is stopped at the end; its output is not read.
        const child = spawn(s.emulator, ['-avd', s.avd, '-no-snapshot-save', '-no-boot-anim', '-no-audio'], { detached: true, stdio: 'ignore', windowsHide: true })
        child.on('error', () => undefined)
        child.unref()
      } else throw new Stop('device', 'no emulator is running and none is set up to start')
      started = true
      const until = Date.now() + BOOT_TIMEOUT_MS
      for (;;) {
        serial = await ready()
        if (serial) break
        if (o.signal.aborted) return captureOutcome(stage, { aborted: true })
        if (Date.now() > until) throw new Stop('device', `the emulator did not finish starting in ${BOOT_TIMEOUT_MS / 60_000} minutes`)
        await sleep(5000, o.signal)
      }
    }
    if (!serial) throw new Stop('device', 'no emulator is ready')
    const dev: string = serial
    o.log(`  device ${dev}`)
    await adb(['-s', dev, 'shell', 'input', 'keyevent', '82'], 10_000)
    await adb(['-s', dev, 'shell', 'svc', 'power', 'stayon', 'true'], 10_000)

    // 4. The app as a first-time user sees it.
    stage = 'install'
    let inst = await adb(['-s', dev, 'install', '-r', '-g', apkPath], 300_000)
    if (!/Success/.test(inst.stdout) && /INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match/i.test(`${inst.stdout} ${inst.stderr}`)) {
      await adb(['-s', dev, 'uninstall', t.appId], 60_000)
      inst = await adb(['-s', dev, 'install', '-g', apkPath], 300_000)
    }
    if (!/Success/.test(inst.stdout)) throw new Stop('install', failureTail(inst, 300) || 'adb install did not say Success')
    stage = 'launch'
    await adb(['-s', dev, 'shell', 'pm', 'clear', t.appId], 60_000)
    const launch = await adb(['-s', dev, 'shell', 'monkey', '-p', t.appId, '-c', 'android.intent.category.LAUNCHER', '1'], 30_000)
    const notOpened = launchFailure(launch, t.appId, failureTail(launch, 200))
    if (notOpened) throw new Stop(notOpened.stage, notOpened.message)
    let pid = ''
    for (let i = 0; i < 30 && !pid; i++) {
      pid = (await adb(['-s', dev, 'shell', 'pidof', t.appId], 10_000)).stdout.trim().split(/\s+/)[0] ?? ''
      if (!pid) await sleep(1000, o.signal)
    }
    if (!/^\d+$/.test(pid)) throw new Stop('launch', `${t.appId} did not keep running after it opened`)

    // 5. Its WebView, when it has one.
    stage = 'capture'
    const sock = `webview_devtools_remote_${pid}`
    let hasWebView = false
    for (let i = 0; i < 20 && !hasWebView; i++) {
      hasWebView = (await adb(['-s', dev, 'shell', 'cat', '/proc/net/unix'], 10_000)).stdout.includes(sock)
      if (!hasWebView) await sleep(1000, o.signal)
    }
    if (hasWebView) {
      const fw = await adb(['-s', dev, 'forward', 'tcp:0', `localabstract:${sock}`], 20_000)
      const port = Number(fw.stdout.trim())
      if (Number.isInteger(port) && port > 0) {
        forward = `tcp:${port}`
        const list = (await doFetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.json()).catch(() => [])) as Array<{ type?: string; url?: string; webSocketDebuggerUrl?: string }>
        const page = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl && p.url !== 'about:blank') ?? list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl)
        if (page?.webSocketDebuggerUrl) cdp = await openCdp(page.webSocketDebuggerUrl).catch(() => null)
      }
    }
    const out = join(work, 'captures')
    mkdirSync(join(out, 'pages'), { recursive: true })
    const shot = async (file: string) => {
      // The first frame after a change is often stale: take two, keep the second.
      for (let i = 0; i < 2; i++) {
        await adb(['-s', dev, 'shell', 'screencap', '-p', '/sdcard/mushi-shot.png'], 30_000)
        if (i === 0) await sleep(1500, o.signal)
      }
      const pulled = await adb(['-s', dev, 'pull', '/sdcard/mushi-shot.png', file], 60_000)
      if (pulled.code !== 0 || !existsSync(file)) throw new Stop('capture', `the screenshot was not saved: ${failureTail(pulled, 200)}`)
    }
    // Mushi's own report sheet is hidden, and the words checked, right before each picture (R1, W3).
    const guard = async () => {
      if (!cdp) return null
      const r = await cdp.send<{ result?: { value?: unknown } }>('Runtime.evaluate', { expression: SHEET_GUARD_EXPRESSION, returnByValue: true }, 5000).catch(() => null)
      return readSheetGuard(r?.result?.value)
    }
    const settle = async () => {
      const until = Date.now() + 15_000
      while (cdp && Date.now() < until) {
        const r = await cdp.send<{ result?: { value?: unknown } }>('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, 5000).catch(() => null)
        if (r?.result?.value === 'complete') break
        await sleep(500, o.signal)
      }
      await sleep(SETTLE_MS, o.signal)
      // Text keys where the words should be: the translations have not loaded yet. Give them up to 8 s more.
      for (let i = 0; i < 8; i++) {
        const g = await guard()
        if (!g || !showsMessageKeys(g.text)) break
        await sleep(1000, o.signal)
      }
    }
    /** The picture, never with Mushi's sheet on it: hidden first; one that still shows is retaken once after a wait. */
    const cleanShot = async (file: string) => {
      let g = await guard()
      if (g?.shows) {
        await sleep(1500, o.signal)
        g = await guard()
      }
      if (g?.shows) o.log("  Mushi's own report sheet stayed open over this screen")
      await shot(file)
    }
    // A system dialog over the app ("System UI isn't responding" on a busy emulator) is pressed away
    // and looked for again; one that stays means the screen is never photographed (2026-12-05).
    // An app that never goes idle gets its animations stopped for the capture, then one more dump (stillDumper).
    const dumper = stillDumper({
      dumpRaw: async () => {
        const r = await adb(['-s', dev, 'exec-out', 'uiautomator', 'dump', '/dev/tty'], 30_000)
        return `${r.stdout}\n${r.stderr}`
      },
      shell: async (args) => (await adb(['-s', dev, 'shell', ...args], 15_000)).stdout,
      wait: () => sleep(1500, o.signal),
      log: o.log,
    })
    restoreAnimations = dumper.restore
    const dumpXml = dumper.dump
    const clearDialogs = () =>
      clearSystemDialogs({
        dump: dumpXml,
        tap: async (x, y) => void (await adb(['-s', dev, 'shell', 'input', 'tap', String(x), String(y)], 15_000)),
        back: async () => void (await adb(['-s', dev, 'shell', 'input', 'keyevent', '4'], 15_000)),
        wait: () => sleep(3000, o.signal),
        log: o.log,
      })
    let blocked = 0
    let lastDialog: string | null = null
    // The installed app's own facts: its version, and the link scheme it answers (ADR 0113).
    const pkgInfo = (await adb(['-s', dev, 'shell', 'dumpsys', 'package', t.appId], 30_000)).stdout
    const linkScheme = pickLinkScheme(parseLinkSchemes(pkgInfo))
    let source: 'adb' | 'maestro' = 'adb'
    let taken = 0
    const flow = o.repoDir ? join(o.repoDir, '.maestro', 'mushi-screens.yaml') : null
    if (!cdp && flow && existsSync(flow) && (await run('maestro', ['--version'], { timeoutMs: 30_000 })).code === 0) {
      // No WebView: the app's own Maestro flow walks its screens.
      source = 'maestro'
      o.log('  no WebView: running the app\'s Maestro flow')
      const r = await run('maestro', ['test', flow, '-e', `APP_ID=${t.appId}`, '-e', `OUT=${out}`], { cwd: o.repoDir!, timeoutMs: 20 * 60_000, signal: o.signal })
      if (r.code !== 0) throw new Stop('capture', `the Maestro flow failed: ${failureTail(r, 300)}`)
      taken = readdirSync(join(out, 'pages')).length
    } else if (!cdp && linkScheme) {
      // No WebView: each screen opens by the app's own link (ADR 0113), Mushi's plan then the app's own routes.
      const pages = withAppRoutes(t.pages, o.repoDir ? expoRouterRoutesIn(o.repoDir) : [])
      o.log(`  no WebView: opening ${pages.length - 1} screen(s) by the app's links (${linkScheme}://)`)
      const walked = await walkLinks({
        appId: t.appId,
        scheme: linkScheme,
        pages,
        folderFor: (p, i) => {
          const dir = join(out, 'pages', screenFolder(p, i))
          mkdirSync(dir, { recursive: true })
          return dir
        },
        openLink: (url) => adb(['-s', dev, 'shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', url, t.appId], 30_000),
        settle: async (launch) => sleep(launch ? 6000 : LINK_SETTLE_MS, o.signal),
        contentWait: () => sleep(BLANK_WAIT_MS, o.signal),
        shoot: (dir) => cleanShot(join(dir, 'settled.png')),
        dump: dumpXml,
        clearDialogs,
        noText: () => (dumper.neverIdle() ? 'never_idle' : null),
        writeFile: (file, body) => writeFileSync(file, body),
        join,
        log: o.log,
        stop: () => o.signal.aborted || timedOut(),
      })
      if (o.signal.aborted) return captureOutcome(stage, { aborted: true })
      if (timedOut()) return captureOutcome(stage, { timedOut: true })
      taken = walked.taken
      blocked = walked.blocked
      lastDialog = walked.dialog
      if (walked.notChecked || walked.skipped) o.log(`  ${walked.notChecked} screen(s) not checked, ${walked.skipped} route(s) left out`)
      if (walked.blank) o.log(`  ${walked.blank} screen(s) stayed blank: kept, not scored`)
    } else {
      const pages = cdp ? t.pages : t.pages.filter((p) => p.path === null)
      if (!cdp && t.pages.length > 1) o.log('  no WebView devtools and no link scheme: only the launch screen is taken')
      for (const [i, p] of pages.entries()) {
        if (o.signal.aborted) return captureOutcome(stage, { aborted: true })
        if (timedOut()) return captureOutcome(stage, { timedOut: true })
        const dir = join(out, 'pages', screenFolder(p, i))
        mkdirSync(dir, { recursive: true })
        if (p.path && cdp) {
          const how = await cdp.send<{ result?: { value?: unknown } }>('Runtime.evaluate', { expression: navigateExpression(p.path), awaitPromise: true, returnByValue: true }, 20_000).catch(() => null)
          // A full load ends the script's context: devtools may answer nothing, the page still moves.
          o.log(`  ${p.path} (${typeof how?.result?.value === 'string' ? how.result.value : 'load'})`)
        } else if (!p.path) {
          await sleep(6000, o.signal)
        }
        await settle()
        const dialog = await clearDialogs()
        if (dialog) {
          o.log(`  ${p.label}: a system dialog ("${dialog}") stayed over the app, not photographed`)
          blocked++
          lastDialog = dialog
          continue
        }
        await cleanShot(join(dir, 'settled.png'))
        const title = cdp ? await cdp.send<{ result?: { value?: unknown } }>('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, 5000).catch(() => null) : null
        const xml = await dumpXml()
        const facts = { key: p.key, path: p.path ?? '/', label: p.label, ...(typeof title?.result?.value === 'string' && title.result.value ? { title: String(title.result.value).slice(0, 200) } : {}), ...(!xml && dumper.neverIdle() ? { noText: 'never_idle' } : {}) }
        writeFileSync(join(dir, 'facts.json'), JSON.stringify(facts))
        if (xml) writeFileSync(join(dir, 'window.xml'), xml)
        taken++
      }
    }
    if (!taken) throw new Stop('capture', lastDialog ? systemDialogReason(lastDialog) : 'no screen was taken')
    if (blocked) o.log(`  ${blocked} screen(s) left out: a system dialog stayed over the app`)

    // 6. Which build these screens show, then the upload and the scores.
    const ver = parseDumpsysVersion(pkgInfo)
    const osv = (await adb(['-s', dev, 'shell', 'getprop', 'ro.build.version.release'], 10_000)).stdout
    const scale = parseDensity((await adb(['-s', dev, 'shell', 'wm', 'density'], 10_000)).stdout)
    // The device in plain words ("Android 16 emulator"), never the AVD's own name.
    const device = emulatorName(osv)
    writeFileSync(join(out, 'build.json'), JSON.stringify(captureBuildFile(ver, osv, new Date())))
    stage = 'upload'
    o.log(`  ${taken} screen(s) taken${ver.versionName ? ` of version ${ver.versionName}${ver.versionCode ? ` (${ver.versionCode})` : ''}` : ''}; sending them to Mushi`)
    const args = ['upload', out, '--platform', 'android', '--source', source, '--device', device, ...(scale ? ['--scale', String(scale)] : [])]
    const line = uxCommandLine(args, o.env ?? process.env)
    if (line.shell) throw new Stop('upload', "npm's npx was not found next to Node on this computer. Install @mushi-mushi/ux (npm i -g @mushi-mushi/ux) and set MUSHI_UX_BIN to its cli.js.")
    const up: Proc = await run(line.cmd, line.argv, { cwd: uxFolder(), env: freshEyesEnv(o.env ?? process.env, { apiKey: o.apiKey, projectId: o.projectId, endpoint: o.endpoint }), timeoutMs: Math.max(60_000, deadline - Date.now()), signal: o.signal })
    if (o.signal.aborted) return captureOutcome(stage, { aborted: true })
    if (up.timedOut) return captureOutcome(stage, { timedOut: true })
    if (up.code !== 0) throw new Stop('upload', failureTail(up, 400) || `mushi-ux ended with code ${up.code}`)
    const summary = up.stdout.split('\n').map((l) => l.trim()).find((l) => /^Run \d{8}-\d{6}-[a-z0-9]{4}:/.test(l)) ?? null
    return captureOutcome('done', { screens: taken, summary })
  } catch (err) {
    if (o.signal.aborted) return captureOutcome(stage, { aborted: true })
    if (err instanceof Stop) return captureOutcome(err.stage, { message: err.message })
    return captureOutcome(stage, { message: err instanceof Error ? err.message : String(err) })
  } finally {
    cdp?.close()
    if (restoreAnimations) await restoreAnimations().catch(() => null)
    if (serial && forward) await adb(['-s', serial, 'forward', '--remove', forward], 10_000).catch(() => null)
    // An emulator this capture started is stopped again, even one that never finished starting; one that was running stays.
    if (started) {
      const now = serial ? [] : parseAdbEmulators((await adb(['devices'], 30_000).catch(() => null))?.stdout ?? '')
      for (const e of emulatorsToStop({ started, serial, before: emulatorsBefore, now })) await adb(['-s', e, 'emu', 'kill'], 30_000).catch(() => null)
    }
    if (locked) rmSync(lockFile, { force: true })
    rmSync(work, { recursive: true, force: true })
  }
}
