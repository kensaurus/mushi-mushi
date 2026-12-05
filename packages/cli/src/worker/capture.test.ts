import { deflateRawSync } from 'node:zlib'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { apkFromZip, decodeWsFrames, encodeWsFrame, navigateExpression } from './capture-io.js'
import {
  captureBuildFile,
  captureOutcome,
  detectCaptureSetup,
  emulatorName,
  emulatorsToStop,
  launchFailure,
  parseAdbDevices,
  parseAdbEmulators,
  parseCaptureTarget,
  parseDensity,
  parseDumpsysVersion,
  readSheetGuard,
  screenFolder,
  SHEET_GUARD_EXPRESSION,
  showsMessageKeys,
  uiautomatorXml,
  validateCaptureConfig,
} from './capture-protocol.js'
import { parseClaim, validateWorkerConfig } from './protocol.js'

const P1 = '67a6453c-375d-41d7-833a-b33471159442'
const CLAIM = '8000000a-0000-4000-8000-000000000000'
const fail = (m: string): never => {
  throw new Error(m)
}
const abs = (p: string) => /^([A-Za-z]:\\|\/)/.test(p)

describe('the capture config', () => {
  it('takes absolute paths, an AVD name and a task name, and refuses anything else', () => {
    expect(validateCaptureConfig({ adb: 'C:\\Android\\adb.exe', avd: 'glot_qa_os36', startTask: '\\glot\\glot-emu-os36', serial: 'emulator-5554' }, fail, abs)).toEqual({ adb: 'C:\\Android\\adb.exe', avd: 'glot_qa_os36', startTask: '\\glot\\glot-emu-os36', serial: 'emulator-5554' })
    expect(() => validateCaptureConfig({ adb: 'adb' }, fail, abs)).toThrow(/absolute path/)
    expect(() => validateCaptureConfig({ avd: 'x; rm -rf /' }, fail, abs)).toThrow(/AVD name/)
    expect(() => validateCaptureConfig({ startTask: 'a & calc' }, fail, abs)).toThrow(/scheduled task/)
    expect(() => validateCaptureConfig({ command: 'x' }, fail, abs)).toThrow(/unknown capture setting/)
    expect(validateWorkerConfig({ version: 1, lanes: [{ name: 'glot', projectId: P1, repoDir: '/home/u/glot' }], capture: { enabled: false } }).capture).toEqual({ enabled: false })
  })
})

describe('finding adb and an emulator', () => {
  const sdk = join('C:\\Users\\kenji\\AppData\\Local', 'Android', 'Sdk')
  const win = (files: string[], avds: string[] = ['glot_qa_os36', 'glot_qa_os35', 'twm_qa_os36']) => ({
    env: { LOCALAPPDATA: 'C:\\Users\\kenji\\AppData\\Local' },
    platform: 'win32' as const,
    home: 'C:\\Users\\kenji',
    exists: (p: string) => files.includes(p),
    listAvds: () => avds,
  })
  const adb = join(sdk, 'platform-tools', 'adb.exe')
  const emu = join(sdk, 'emulator', 'emulator.exe')

  it("finds Android Studio's SDK on Windows by itself, and picks an AVD", () => {
    const r = detectCaptureSetup(undefined, win([adb, emu]))
    expect(r).toEqual({ ok: true, setup: { adb, emulator: emu, avd: 'glot_qa_os35', startTask: null, serial: null, busyFile: null } })
  })

  it('takes worker.json over what it finds, and a task in place of the emulator binary', () => {
    const r = detectCaptureSetup({ avd: 'glot_qa_os36', startTask: '\\glot\\glot-emu-os36' }, win([adb]))
    expect(r).toMatchObject({ ok: true, setup: { avd: 'glot_qa_os36', startTask: '\\glot\\glot-emu-os36', emulator: null } })
  })

  it('says plainly what is missing, and never offers captures without adb and an emulator', () => {
    expect(detectCaptureSetup(undefined, win([]))).toMatchObject({ ok: false, why: expect.stringContaining('no adb') })
    expect(detectCaptureSetup(undefined, win([adb]))).toMatchObject({ ok: false, why: expect.stringContaining('no Android emulator found') })
    expect(detectCaptureSetup(undefined, win([adb, emu], []))).toMatchObject({ ok: false, why: expect.stringContaining('no Android emulator (AVD)') })
    expect(detectCaptureSetup({ enabled: false }, win([adb, emu]))).toMatchObject({ ok: false })
    // A start task is a Windows thing: elsewhere it does not count.
    const linux = { env: {}, platform: 'linux' as const, home: '/home/u', exists: (p: string) => p === '/home/u/Android/Sdk/platform-tools/adb', listAvds: () => [] }
    expect(detectCaptureSetup({ startTask: 'x' }, linux).ok).toBe(false)
  })
})

describe('the capture claim', () => {
  const target = { runId: '20261201-100000-ab12', platform: 'android', appId: 'com.example.app', apkUrl: 'https://pipelines.actions.githubusercontent.com/x/artifact.zip?sig=abc', pages: [{ key: '/', path: null, label: 'Launch screen' }, { key: '/learn', path: '/learn', label: 'Learn' }] }

  it('takes a run id, an app id, an https build address and plain routes', () => {
    expect(parseCaptureTarget(target)).toEqual({ ok: true, value: target })
    expect(parseClaim({ id: CLAIM, kind: 'capture', model: null, capture: target })).toMatchObject({ ok: true, value: { kind: 'capture', capture: { appId: 'com.example.app' } } })
  })

  it('refuses anything that could reach a shell or another site', () => {
    expect(parseCaptureTarget({ ...target, appId: 'com.x; reboot' }).ok).toBe(false)
    expect(parseCaptureTarget({ ...target, apkUrl: 'http://example.com/a.zip' }).ok).toBe(false)
    expect(parseCaptureTarget({ ...target, apkUrl: 'file:///etc/passwd' }).ok).toBe(false)
    expect(parseCaptureTarget({ ...target, pages: [{ key: '/x', path: 'javascript:alert(1)', label: 'x' }] }).ok).toBe(false)
    expect(parseCaptureTarget({ ...target, pages: [{ key: '/x', path: '//evil.example/x', label: 'x' }] }).ok).toBe(false)
    expect(parseCaptureTarget({ ...target, pages: [{ key: '/x', path: '/a b', label: 'x' }] }).ok).toBe(false)
    expect(parseCaptureTarget({ ...target, pages: [] }).ok).toBe(false)
    expect(parseCaptureTarget({ ...target, platform: 'ios' }).ok).toBe(false)
  })

  it('names each screen folder in plan order, the launch screen first', () => {
    expect(screenFolder({ key: '/', path: null, label: 'Launch' }, 0)).toBe('01-launch')
    expect(screenFolder({ key: '/learn/thai-tones', path: '/learn/thai-tones', label: 'x' }, 1)).toBe('02-learn-thai-tones')
    expect(screenFolder({ key: '/', path: '/', label: 'x' }, 9)).toBe('10-home')
  })

  it('the route reaches the WebView as a JSON string, never as code', () => {
    const js = navigateExpression("/a'),alert(1),('")
    expect(js).toContain(JSON.stringify("/a'),alert(1),('"))
    expect(js).toContain("dispatchEvent(new PopStateEvent('popstate'")
    expect(js).toContain('location.assign(want)')
  })
})

describe('how a capture ends', () => {
  it('splits the machine from the app, and says it in one line', () => {
    expect(captureOutcome('done', { screens: 3, summary: null })).toEqual({ result: 'ran', detail: '3 screen(s) taken and sent to Mushi.' })
    expect(captureOutcome('device', { message: 'the emulator did not finish starting in 5 minutes' })).toEqual({ result: 'failed', failureKind: 'infra', detail: 'The capture failed while starting the emulator: the emulator did not finish starting in 5 minutes' })
    expect(captureOutcome('install', { message: 'INSTALL_FAILED_OLDER_SDK' })).toMatchObject({ result: 'failed', failureKind: 'code', detail: expect.stringContaining('did not install') })
    expect(captureOutcome('upload', { message: 'the API answered 402' })).toMatchObject({ failureKind: 'code' })
    expect(captureOutcome('busy', {})).toMatchObject({ result: 'skipped' })
    expect(captureOutcome('capture', { aborted: true })).toMatchObject({ result: 'stopped' })
    expect(captureOutcome('capture', { timedOut: true })).toMatchObject({ result: 'timeout', failureKind: 'infra' })
  })
})

describe('the emulators a capture stops', () => {
  const listed = 'List of devices attached\r\nemulator-5554\toffline\r\nemulator-5556\tdevice\r\n127.0.0.1:15555\tdevice\r\n\r\n'

  it('lists every emulator adb knows, booted or not, and no other device', () => {
    expect(parseAdbEmulators(listed)).toEqual(['emulator-5554', 'emulator-5556'])
    expect(parseAdbEmulators('List of devices attached\r\n\r\n')).toEqual([])
  })

  it('stops the one it started when its boot never finished (it stays offline)', () => {
    // 2026-12-05: the boot timed out with emulator-5554 offline; it kept running and the next capture started a second one.
    expect(emulatorsToStop({ started: true, serial: null, before: [], now: parseAdbEmulators(listed) })).toEqual(['emulator-5554', 'emulator-5556'])
    expect(emulatorsToStop({ started: true, serial: null, before: ['emulator-5556'], now: parseAdbEmulators(listed) })).toEqual(['emulator-5554'])
  })

  it('stops the device it used when it started it, and never one that was already running', () => {
    expect(emulatorsToStop({ started: true, serial: 'emulator-5554', before: [], now: [] })).toEqual(['emulator-5554'])
    expect(emulatorsToStop({ started: false, serial: 'emulator-5554', before: ['emulator-5554'], now: ['emulator-5554'] })).toEqual([])
    expect(emulatorsToStop({ started: false, serial: null, before: [], now: ['emulator-5554'] })).toEqual([])
  })
})

describe('why the app did not open', () => {
  const app = 'com.example.app'

  it('says the app has no launcher screen only when monkey found no activity', () => {
    const r = { code: 0, stdout: '** No activities found to run, monkey aborted.', stderr: '' }
    expect(launchFailure(r, app, '')).toEqual({ stage: 'launch', message: 'com.example.app has no launcher screen' })
    expect(captureOutcome('launch', { message: launchFailure(r, app, '')!.message }).failureKind).toBe('code')
  })

  it("blames the emulator, not the app, when adb lost the device", () => {
    // 2026-12-05: the emulator went away mid-capture; it read "has no launcher screen" for an app that had opened before.
    const r = { code: 1, stdout: '', stderr: "adb.exe: device 'emulator-5554' not found" }
    const f = launchFailure(r, app, "adb.exe: device 'emulator-5554' not found")!
    expect(f.stage).toBe('device')
    expect(f.message).toMatch(/^the emulator stopped answering while opening com\.example\.app/)
    expect(captureOutcome(f.stage, { message: f.message }).failureKind).toBe('infra')
    expect(launchFailure({ code: 1, stdout: '', stderr: 'error: device offline' }, app, '')!.stage).toBe('device')
  })

  it('is null when the app opened, and says what adb said for any other failure', () => {
    expect(launchFailure({ code: 0, stdout: 'Events injected: 1', stderr: '' }, app, '')).toBeNull()
    expect(launchFailure({ code: 255, stdout: '', stderr: 'java.lang.SecurityException' }, app, 'java.lang.SecurityException')).toEqual({ stage: 'launch', message: 'com.example.app did not open: java.lang.SecurityException' })
  })
})

describe("reading adb's answers", () => {
  it('lists ready devices, the app version, the density and the screen dump', () => {
    expect(parseAdbDevices('List of devices attached\r\nemulator-5554\tdevice\r\nemulator-5556\toffline\r\n127.0.0.1:15555\tdevice\r\n\r\n')).toEqual(['emulator-5554', '127.0.0.1:15555'])
    expect(parseDumpsysVersion('    versionCode=1117 minSdk=24 targetSdk=35\r\n    versionName=1.117.0\r\n')).toEqual({ versionName: '1.117.0', versionCode: '1117' })
    expect(parseDensity('Physical density: 420\n')).toBe(2.625)
    expect(parseDensity('Physical density: 420\nOverride density: 480\n')).toBe(3)
    expect(parseDensity('nonsense')).toBeNull()
    expect(uiautomatorXml("<?xml version='1.0'?><hierarchy rotation=\"0\"><node/></hierarchy>UI hierchary dumped to: /dev/tty")).toBe("<?xml version='1.0'?><hierarchy rotation=\"0\"><node/></hierarchy>")
    expect(uiautomatorXml('ERROR: null root node')).toBeNull()
  })

  it("reads the installed app's version from a whole `dumpsys package` answer", () => {
    // Trimmed from a real API 36 answer: resolver tables first, then the package block.
    const dump = [
      'Activity Resolver Table:',
      '  Non-Data Actions:',
      '      android.intent.action.MAIN:',
      '        5b1c3e2 app.example.mind/.MainActivity filter 9f0e1d4',
      '',
      'Packages:',
      '  Package [app.example.mind] (c0ffee1):',
      '    appId=10213',
      '    pkg=Package{d00d2 app.example.mind}',
      '    versionCode=42 minSdk=24 targetSdk=35',
      '    minExtensionVersions=[]',
      '    versionName=2.3.1-debug',
      '    splits=[base]',
      '',
      'Hidden system packages:',
      '    versionCode=1 minSdk=24 targetSdk=35',
      '    versionName=1.0',
    ].join('\r\n')
    expect(parseDumpsysVersion(dump)).toEqual({ versionName: '2.3.1-debug', versionCode: '42' })
    // Not installed: adb prints the "Unable to find package" line and no block.
    expect(parseDumpsysVersion('Unable to find package: app.example.gone\n')).toEqual({ versionName: null, versionCode: null })
    expect(parseDumpsysVersion('')).toEqual({ versionName: null, versionCode: null })
    // A name past the server's 40 characters, or with a control character, is left out.
    expect(parseDumpsysVersion(`versionCode=7\nversionName=${'x'.repeat(41)}\n`)).toEqual({ versionName: null, versionCode: '7' })
    expect(parseDumpsysVersion('versionCode=7\nversionName=1.0\u0007beta\n')).toEqual({ versionName: null, versionCode: '7' })
    // A versionCode is digits only; an over-long one is left out.
    expect(parseDumpsysVersion(`versionCode=${'9'.repeat(21)}\nversionName=1.0\n`)).toEqual({ versionName: '1.0', versionCode: null })
  })
})

describe("the capture's build.json", () => {
  const at = new Date('2026-12-01T12:26:59.000Z')

  it('names the version, build, OS and device in the fields mushi-ux upload sends', () => {
    // These are POST /v1/ux/captures' provenance fields (server _shared/ux-provenance.ts):
    // the server stores them as ux_runs.app_version, build_number, os_version, device_model, captured_at.
    const file = captureBuildFile({ versionName: '2.3.1', versionCode: '42' }, '16\r\n', at)
    expect(file).toEqual({ capturedAt: '2026-12-01T12:26:59.000Z', appVersion: '2.3.1', buildNumber: '42', osVersion: 'Android 16', deviceModel: 'Android 16 emulator' })
    expect(JSON.parse(JSON.stringify(file))).toEqual(file)
  })

  it('leaves out what the device did not report, never a guess', () => {
    expect(captureBuildFile({ versionName: null, versionCode: null }, '', at)).toEqual({ capturedAt: '2026-12-01T12:26:59.000Z', deviceModel: 'Android emulator' })
    expect(captureBuildFile({ versionName: '1.0', versionCode: null }, 'error: device offline', at)).toEqual({ capturedAt: '2026-12-01T12:26:59.000Z', appVersion: '1.0', deviceModel: 'Android emulator' })
    expect(captureBuildFile(parseDumpsysVersion('    versionCode=1117 minSdk=24\n    versionName=1.117.0\n'), '15', at)).toMatchObject({ appVersion: '1.117.0', buildNumber: '1117', osVersion: 'Android 15' })
  })

  it('names the device in plain words, never the AVD name (owner re-check 2026-12-01: "twm_qa_os36" on a glot.it check)', () => {
    expect(emulatorName('16\r\n')).toBe('Android 16 emulator')
    expect(emulatorName('')).toBe('Android emulator')
    expect(emulatorName('error: device offline')).toBe('Android emulator')
  })
})

describe("Mushi's own report sheet and unloaded words before each picture", () => {
  it('the guard sets the capture switch, hides the widget root and reads the sheet and the text', () => {
    expect(SHEET_GUARD_EXPRESSION).toContain('__MUSHI_CAPTURE__')
    expect(SHEET_GUARD_EXPRESSION).toContain('#mushi-mushi-widget{display:none!important')
    expect(() => new Function(`return ${SHEET_GUARD_EXPRESSION}`)).not.toThrow()
    expect(readSheetGuard('{"open":true,"shows":false,"text":"Home"}')).toEqual({ open: true, shows: false, text: 'Home' })
    expect(readSheetGuard(undefined)).toBeNull()
    expect(readSheetGuard('nope')).toBeNull()
  })

  it('text keys in place of words mean the translations have not loaded; a product name or a long developer page does not', () => {
    expect(showsMessageKeys('Wealth Divergence 1 lessonStepStory 2 lessonStepPredict 3 lessonStepPlay categories.economics · difficulty.beginner')).toBe(true)
    expect(showsMessageKeys('Wealth Divergence 1 Story 2 Predict 3 Play Economics · Beginner')).toBe(false)
    expect(showsMessageKeys('Read it on your iPhone at example.com')).toBe(false)
    expect(showsMessageKeys(`${'A long page of plain words about the app. '.repeat(40)} useState useEffect getElementById`)).toBe(false)
  })
})

/** A zip of the given files, as upload-artifact writes them (deflated or stored). */
function zipOf(files: Array<{ name: string; data: Buffer; deflate: boolean }>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const body = f.deflate ? deflateRawSync(f.data) : f.data
    const name = Buffer.from(f.name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(f.deflate ? 8 : 0, 8)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(f.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, body)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(f.deflate ? 8 : 0, 10)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(f.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += 30 + name.length + body.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

describe('the APK out of the artifact zip', () => {
  const apk = Buffer.from('PK-fake-apk-'.repeat(500))
  it('reads a deflated or a stored APK, a debug one first', () => {
    const z = zipOf([{ name: 'output-metadata.json', data: Buffer.from('{}'), deflate: true }, { name: 'app-release.apk', data: Buffer.from('nope'), deflate: false }, { name: 'app-debug.apk', data: apk, deflate: true }])
    expect(apkFromZip(z)).toEqual({ ok: true, name: 'app-debug.apk', apk })
    expect(apkFromZip(zipOf([{ name: 'x/app.apk', data: apk, deflate: false }]))).toMatchObject({ ok: true, name: 'app.apk' })
  })
  it('says plainly when there is no APK or no zip', () => {
    expect(apkFromZip(zipOf([{ name: 'readme.txt', data: Buffer.from('hi'), deflate: false }]))).toEqual({ ok: false, message: 'the build has no .apk file in it' })
    expect(apkFromZip(Buffer.from('<html>expired</html>'))).toMatchObject({ ok: false, message: 'the build download is not a zip file' })
  })
})

describe('WebSocket frames for devtools', () => {
  it('masks what the worker sends, and reads what the WebView sends back in pieces', () => {
    const mask = Buffer.from([1, 2, 3, 4])
    const sent = encodeWsFrame(Buffer.from('{"id":1}'), 0x1, mask)
    expect(sent[0]).toBe(0x81)
    expect(sent[1]! & 0x80).toBe(0x80)
    expect(decodeWsFrames(sent).frames[0]!.payload.toString()).toBe('{"id":1}')
    // A server frame is unmasked; a 300-byte one uses the 16-bit length, and half a frame waits.
    const big = Buffer.from('x'.repeat(300))
    const server = Buffer.concat([Buffer.from([0x81, 126, 0x01, 0x2c]), big])
    expect(decodeWsFrames(server.subarray(0, 100))).toMatchObject({ frames: [], rest: server.subarray(0, 100) })
    const both = decodeWsFrames(Buffer.concat([server, Buffer.from([0x89, 0])]))
    expect(both.frames.map((f) => [f.opcode, f.payload.length])).toEqual([[1, 300], [9, 0]])
    expect(encodeWsFrame(Buffer.alloc(70_000), 0x1, mask)[1]! & 0x7f).toBe(127)
  })
})
