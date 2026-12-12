/**
 * FILE: packages/ux/src/browser-install.ts
 * PURPOSE: Start a browser even right after an upgrade. `playwright` is a caret dependency, so
 *          installing a newer @mushi-mushi/ux can bring a Playwright whose browser build is not on
 *          the machine yet. Every capture then failed with "Executable doesn't exist" until someone
 *          ran `npx playwright install` by hand (the overseas-ci worker, 2026-12-12, run
 *          20261212-035302-alio). A launch that fails that way installs the browsers this
 *          Playwright needs, once per process, and tries again. Any other launch error is unchanged.
 */

import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

/**
 * True when a launch failed only because this Playwright's browser build is not installed.
 * @internal Exported for tests.
 */
export function isMissingBrowser(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return /Executable doesn't exist/.test(message)
}

/** Installs the browsers the Playwright this package resolves needs (headed and headless). */
async function installPlaywrightBrowsers(): Promise<void> {
  const require = createRequire(import.meta.url)
  // playwright does not export its CLI file; its package.json is exported.
  const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js')
  await promisify(execFile)(process.execPath, [cli, 'install', 'chromium', 'chromium-headless-shell'], {
    timeout: 15 * 60_000,
    maxBuffer: 1 << 24,
  })
}

let installing: Promise<void> | null = null

/**
 * Runs `launch`; when it fails because the browser is missing, installs it (one install shared by
 * concurrent launches) and runs `launch` once more. The retry's own error is what callers see.
 */
export async function withBrowserInstall<T>(
  launch: () => Promise<T>,
  install: () => Promise<void> = installPlaywrightBrowsers,
  log: (line: string) => void = (line) => process.stderr.write(`${line}\n`),
): Promise<T> {
  try {
    return await launch()
  } catch (err) {
    if (!isMissingBrowser(err)) throw err
    log('mushi-ux: this Playwright has no browser installed yet; installing it once (about 130 MB).')
    installing ??= install().finally(() => {
      installing = null
    })
    await installing
    return launch()
  }
}
