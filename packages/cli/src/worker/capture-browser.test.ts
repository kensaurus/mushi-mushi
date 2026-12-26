import { describe, expect, it } from 'vitest'
import { UX_PACKAGE, uxFolder } from '../commands/ux.js'
import { BROWSER_INSTALL_COMMAND, browsersDirFor, captureBrowserCheck, installCaptureBrowser } from './capture-browser.js'

// 2026-12-05 overseas-ci: no ~/.cache/ms-playwright for the worker's user, so every sandboxed capture failed with
// "Executable doesn't exist … ms-playwright" and nothing on the console said why.
const fs = (dirs: Record<string, string[]>) => ({
  exists: (p: string) => p.replace(/\\/g, '/') in dirs,
  list: (d: string) => {
    const k = d.replace(/\\/g, '/')
    if (!(k in dirs)) throw new Error('ENOENT')
    return dirs[k]!
  },
})

describe("the capture's browser on this machine", () => {
  it('finds the headless shell or Chromium in the default folder, and names their revisions', () => {
    const io = fs({ '/home/k/.cache/ms-playwright': ['ffmpeg-1013', 'chromium_headless_shell-1255', 'chromium-1228'] })
    expect(captureBrowserCheck({}, '/home/k', io)).toEqual({ result: 'ok', detail: 'Chromium 1228, Chromium headless shell 1255' })
  })

  it('is missing with no folder, a folder with no Chromium, or one it cannot read', () => {
    expect(captureBrowserCheck({}, '/home/k', fs({}))).toEqual({ result: 'missing', detail: "no Playwright browsers folder for the worker's user" })
    expect(captureBrowserCheck({}, '/home/k', fs({ '/home/k/.cache/ms-playwright': ['ffmpeg-1013', 'firefox-1490'] })).result).toBe('missing')
    const unreadable = { exists: () => true, list: () => { throw new Error('EACCES') } }
    expect(captureBrowserCheck({}, '/home/k', unreadable)).toEqual({ result: 'missing', detail: 'the Playwright browsers folder could not be read' })
  })

  it('reads PLAYWRIGHT_BROWSERS_PATH first, and never its "0" (inside node_modules)', () => {
    const io = fs({ '/opt/pw': ['chromium_headless_shell-1255'], '/home/k/.cache/ms-playwright': [] })
    expect(browsersDirFor({ PLAYWRIGHT_BROWSERS_PATH: '/opt/pw' }, '/home/k', io.exists)).toBe('/opt/pw')
    expect(captureBrowserCheck({ PLAYWRIGHT_BROWSERS_PATH: '/opt/pw' }, '/home/k', io).result).toBe('ok')
    expect(browsersDirFor({ PLAYWRIGHT_BROWSERS_PATH: '0' }, '/home/k', io.exists)?.replace(/\\/g, '/')).toBe('/home/k/.cache/ms-playwright')
  })

  it("installs the Chromium the capture's own Playwright looks for", () => {
    expect(BROWSER_INSTALL_COMMAND).toBe(`npx --yes --package ${UX_PACKAGE} playwright install chromium-headless-shell`)
  })
})

describe('installCaptureBrowser', () => {
  const env = { MUSHI_UX_BIN: '/opt/ux/cli.js', MUSHI_API_KEY: 'mk_secret', PATH: '/usr/bin' }
  const proc = (code: number, stderr = '', timedOut = false) => ({ code, stdout: '', stderr, timedOut })

  it('runs once for callers at the same time, without a Mushi key', async () => {
    const seen: Array<{ args: readonly string[]; env?: NodeJS.ProcessEnv }> = []
    const run = (async (_c: string, args: readonly string[], o: { env?: NodeJS.ProcessEnv }) => (seen.push({ args, env: o.env }), proc(0))) as never
    expect(await Promise.all([installCaptureBrowser({ env, run }), installCaptureBrowser({ env, run })])).toEqual([null, null])
    expect(seen.map((s) => s.args)).toEqual([['/opt/ux/cli.js', 'install-browser']])
    expect(seen[0]!.env).toEqual({ MUSHI_UX_BIN: '/opt/ux/cli.js', PATH: '/usr/bin' })
  })

  it("starts what this release names, in Mushi's own folder", async () => {
    const seen: Array<{ args: readonly string[]; cwd: string }> = []
    const run = (async (_c: string, args: readonly string[], o: { cwd: string }) => (seen.push({ args, cwd: o.cwd }), proc(0))) as never
    await installCaptureBrowser({ env: { PATH: '/usr/bin' }, run })
    expect(seen[0]!.args.slice(-4)).toEqual(['--package', UX_PACKAGE, 'mushi-ux', 'install-browser'])
    expect(seen[0]!.cwd).toBe(uxFolder())
  })

  it('then the check asks for the revision the install named, not for any browser', async () => {
    const io = { exists: () => true, list: () => ['chromium-1259', 'chromium_headless_shell-1259'] }
    await installCaptureBrowser({ env, run: (async () => ({ ...proc(1, 'ENOSPC'), stdout: 'Captures use Chromium revision 1260.\n' })) as never })
    expect(captureBrowserCheck({}, '/home/k', io)).toEqual({ result: 'missing', detail: 'captures need Chromium 1260, and this computer has Chromium 1259, Chromium headless shell 1259' })
    expect(captureBrowserCheck({}, '/home/k', { ...io, list: () => ['chromium_headless_shell-1260'] }).result).toBe('ok')
  })

  it('says why it failed, and lets an older mushi-ux without the command go on', async () => {
    expect(await installCaptureBrowser({ env, run: (async () => proc(1, 'ENOSPC: no space left on device')) as never })).toBe('ENOSPC: no space left on device')
    expect(await installCaptureBrowser({ env, run: (async () => proc(1, "error: unknown command 'install-browser'")) as never })).toBeNull()
    expect(await installCaptureBrowser({ env, run: (async () => proc(1, '', true)) as never })).toContain(BROWSER_INSTALL_COMMAND)
  })
})
