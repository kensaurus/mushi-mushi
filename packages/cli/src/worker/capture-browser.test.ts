import { describe, expect, it } from 'vitest'
import { BROWSER_INSTALL_COMMAND, browsersDirFor, captureBrowserCheck } from './capture-browser.js'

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
    expect(BROWSER_INSTALL_COMMAND).toBe('npx --yes --package @mushi-mushi/ux playwright install chromium-headless-shell')
  })
})
