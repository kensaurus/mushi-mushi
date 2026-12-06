/**
 * FILE: packages/cli/src/worker/capture-browser.ts
 * PURPOSE: The browser web and fix-branch Screens captures need (Playwright's
 *          Chromium), checked where the worker runs. A sandboxed capture sees
 *          only this machine's Playwright browsers folder (read-only) and has no
 *          network to download one, so without it every capture failed with
 *          "Executable doesn't exist … ms-playwright" (worker overseas-ci,
 *          2026-12-05). The worker reports the check in its heartbeat; the
 *          console's Workers page says "Can't capture: browser missing" with the
 *          command that installs it.
 */

import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Installs the Chromium the capture's own Playwright (the one @mushi-mushi/ux resolves to) looks for. */
export const BROWSER_INSTALL_COMMAND = 'npx --yes --package @mushi-mushi/ux playwright install chromium-headless-shell'

/** Playwright's browsers folder on this computer, or null (none found). */
export function browsersDirFor(env: NodeJS.ProcessEnv = process.env, home: string = homedir(), exists: (p: string) => boolean = existsSync): string | null {
  const set = env.PLAYWRIGHT_BROWSERS_PATH?.trim()
  if (set && set !== '0' && exists(set)) return set
  const d = join(home, '.cache', 'ms-playwright')
  return exists(d) ? d : null
}

export interface CaptureBrowserCheck {
  result: 'ok' | 'missing'
  detail: string
}

/**
 * Pure apart from the folder listing: is a Chromium Playwright can launch headless on this machine?
 * The headless shell (Playwright's default for headless) or full Chromium, any revision.
 */
export function captureBrowserCheck(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  io: { exists: (p: string) => boolean; list: (dir: string) => string[] } = { exists: existsSync, list: (d) => readdirSync(d) },
): CaptureBrowserCheck {
  const dir = browsersDirFor(env, home, io.exists)
  if (!dir) return { result: 'missing', detail: "no Playwright browsers folder for the worker's user" }
  let names: string[] = []
  try {
    names = io.list(dir)
  } catch {
    return { result: 'missing', detail: "the Playwright browsers folder could not be read" }
  }
  const found = names
    .map((n) => /^(chromium_headless_shell|chromium)-(\d+)$/.exec(n))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => `${m[1] === 'chromium' ? 'Chromium' : 'Chromium headless shell'} ${m[2]}`)
  if (!found.length) return { result: 'missing', detail: 'no Chromium in the Playwright browsers folder' }
  return { result: 'ok', detail: found.sort().join(', ') }
}
