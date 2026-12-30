/**
 * FILE: packages/ux/src/browser-install.ts
 * PURPOSE: Start a browser even right after an upgrade. `playwright` is a caret dependency, so
 *          installing a newer @mushi-mushi/ux can bring a Playwright whose browser build is not on
 *          the machine yet. Every capture then failed with "Executable doesn't exist" until someone
 *          ran `npx playwright install` by hand (the overseas-ci worker, 2026-12-12, run
 *          20261212-035302-alio). A launch that fails that way installs the browsers this
 *          Playwright needs, once per process, and tries again. Any other launch error is unchanged.
 *          `mushi-ux install-browser` does the same ahead of time: a worker's sandbox cannot download
 *          one (the browsers folder is read-only there and the download host is not reachable).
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

/** Terminal colours in the installer's output. */
const ANSI_RE = new RegExp(String.raw`\u001b\[[0-9;]*m`, 'g')

/**
 * @internal Exported for tests. Turns the installer's progress bars into a line at each quarter of a
 * download, so a first run that fetches 130 MB does not look stuck. Feed it the output as it comes.
 */
export function downloadProgress(say: (line: string) => void): (chunk: string) => void {
  let last = ''
  return (chunk) => {
    for (const m of chunk.replace(ANSI_RE, '').matchAll(/(\d{1,3})% of ([\d.]+ \w+)/g)) {
      const quarter = Math.floor(Number(m[1]) / 25) * 25
      const line = `  downloading the browser: ${quarter}% of ${m[2]}`
      if (quarter === 0 || line === last) continue
      last = line
      say(line)
    }
  }
}

/**
 * @internal Exported for tests. Why an install failed: the last lines of the installer's own output
 * (Node's error names only the command), then the one command that installs it by hand.
 */
export function installFailure(err: unknown, command: readonly string[]): Error {
  const e = err as { message?: string; stdout?: string; stderr?: string; killed?: boolean }
  const said = `${e?.stdout ?? ''}\n${e?.stderr ?? ''}`
    .replace(ANSI_RE, '')
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    // Progress bars and stack lines say nothing about the cause.
    .filter((l) => l && !/^\||^at .+:\d+:\d+\)?$/.test(l))
    .slice(-4)
    .join(' / ')
    .slice(-400)
  const offline = /ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ENETUNREACH/.test(`${e?.stdout ?? ''}\n${e?.stderr ?? ''}`)
  const why = offline ? 'its download address did not answer (check the internet connection, a firewall or a proxy)' : e?.killed ? `it took too long${said ? ` (${said})` : ''}` : said || e?.message || String(err)
  const byHand = command.map((a) => (/^[\w./:\\=@-]+$/.test(a) ? a : `"${a}"`)).join(' ')
  return new Error(`The browser this Playwright needs could not be installed: ${why}. Install it by hand as the same user, outside any sandbox: ${byHand}`, { cause: err })
}

/** Installs the browsers the Playwright this package resolves needs (headed and headless); quick when they are there. */
export async function installPlaywrightBrowsers(): Promise<void> {
  const require = createRequire(import.meta.url)
  // playwright does not export its CLI file; its package.json is exported.
  const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js')
  const args = [cli, 'install', 'chromium', 'chromium-headless-shell']
  try {
    const installing = promisify(execFile)(process.execPath, args, { timeout: 15 * 60_000, maxBuffer: 1 << 24 })
    const show = downloadProgress((line) => process.stderr.write(`${line}\n`))
    installing.child.stdout?.on('data', (d: Buffer | string) => show(String(d)))
    await installing
  } catch (err) {
    throw installFailure(err, [process.execPath, ...args])
  }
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
    log('The browser for the pictures is not on this computer yet. Downloading it once (about 130 MB, a few minutes).')
    installing ??= install().finally(() => {
      installing = null
    })
    await installing
    return launch()
  }
}
