import { describe, expect, it, vi } from 'vitest'
import { downloadProgress, installFailure, isMissingBrowser, withBrowserInstall } from './browser-install.js'

// The message Playwright gave on the overseas-ci worker after an upgrade (2026-12-12).
const MISSING = new Error(
  "browserType.launch: Executable doesn't exist at /home/u/.cache/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell",
)

describe('withBrowserInstall', () => {
  it('installs the browser once and launches again when it is missing', async () => {
    const launch = vi.fn().mockRejectedValueOnce(MISSING).mockResolvedValueOnce('browser')
    const install = vi.fn().mockResolvedValue(undefined)
    const log = vi.fn()
    await expect(withBrowserInstall(launch, install, log)).resolves.toBe('browser')
    expect(install).toHaveBeenCalledTimes(1)
    expect(launch).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('does not install for any other launch error', async () => {
    const other = new Error('browserType.launch: Target page, context or browser has been closed')
    const launch = vi.fn().mockRejectedValue(other)
    const install = vi.fn()
    await expect(withBrowserInstall(launch, install, () => {})).rejects.toBe(other)
    expect(install).not.toHaveBeenCalled()
    expect(launch).toHaveBeenCalledTimes(1)
  })

  it('launches without installing when the browser is there', async () => {
    const install = vi.fn()
    await expect(withBrowserInstall(async () => 'ok', install, () => {})).resolves.toBe('ok')
    expect(install).not.toHaveBeenCalled()
  })

  it('shares one install between launches that fail together', async () => {
    let release!: () => void
    const install = vi.fn(() => new Promise<void>((r) => (release = r)))
    const make = () => vi.fn().mockRejectedValueOnce(MISSING).mockResolvedValueOnce('ok')
    const a = withBrowserInstall(make(), install, () => {})
    const b = withBrowserInstall(make(), install, () => {})
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1))
    release()
    await expect(Promise.all([a, b])).resolves.toEqual(['ok', 'ok'])
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('reports the retry error when the install did not help', async () => {
    const launch = vi.fn().mockRejectedValue(MISSING)
    await expect(withBrowserInstall(launch, async () => {}, () => {})).rejects.toBe(MISSING)
    expect(launch).toHaveBeenCalledTimes(2)
  })
})

describe('isMissingBrowser', () => {
  it('matches only the missing-executable message', () => {
    expect(isMissingBrowser(MISSING)).toBe(true)
    expect(isMissingBrowser(new Error("Chromium distribution 'chrome' is not found"))).toBe(false)
    expect(isMissingBrowser('nope')).toBe(false)
  })
})

describe('installFailure', () => {
  it("carries the installer's own last lines and the command that installs it by hand", () => {
    const err = Object.assign(new Error('Command failed: node cli.js install chromium'), {
      stdout: 'Downloading Chrome for Testing\n|■■■■      |  40% of 170 MiB\n',
      stderr: "Failed to install browsers\nError: EROFS: read-only file system, mkdir '/home/u/.cache/ms-playwright/__dirlock'\n    at async install (/x/index.js:1:2)\n",
    })
    const m = installFailure(err, ['/usr/bin/node', '/home/a b/cli.js', 'install', 'chromium']).message
    expect(m).toContain('EROFS: read-only file system')
    expect(m).not.toContain('■')
    expect(m).not.toContain('Command failed')
    expect(m.endsWith('/usr/bin/node "/home/a b/cli.js" install chromium')).toBe(true)
  })

  it("falls back to Node's error, and says when it took too long", () => {
    expect(installFailure(new Error('spawn ENOENT'), ['node']).message).toContain('spawn ENOENT')
    expect(installFailure(Object.assign(new Error('Command failed'), { killed: true }), ['node']).message).toContain('it took too long')
  })
})

describe('what a first run shows while the browser downloads', () => {
  it('one line at each quarter, not every tick', () => {
    const lines: string[] = []
    const feed = downloadProgress((l) => lines.push(l))
    for (const n of [0, 10, 20, 30, 40, 50, 60, 100]) feed(`|■■  | ${n}% of 130.4 MiB\n`)
    expect(lines).toEqual([25, 50, 100].map((n) => `  downloading the browser: ${n}% of 130.4 MiB`))
  })

  it('names the connection, not the socket fields, when the download address does not answer', () => {
    const err = Object.assign(new Error('Command failed'), { stderr: "Error: connect ECONNREFUSED 127.0.0.1:1\n  syscall: 'connect',\n  port: 1\n}" })
    expect(installFailure(err, ['node', 'cli.js']).message).toContain('did not answer (check the internet connection')
    expect(installFailure({ stdout: '\u001b[2mno space\u001b[22m' }, ['node']).message).toContain('installed: no space.')
  })
})
