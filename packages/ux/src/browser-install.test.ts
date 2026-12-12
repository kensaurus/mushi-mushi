import { describe, expect, it, vi } from 'vitest'
import { isMissingBrowser, withBrowserInstall } from './browser-install.js'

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
