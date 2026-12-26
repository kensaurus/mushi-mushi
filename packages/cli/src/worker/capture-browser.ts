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
 *
 *          Any Chromium passes that check, but each Playwright wants a build of its
 *          own: after an update a sandboxed capture found only the older one and
 *          could not download the new one (2026-12-25). So the worker installs it
 *          itself, outside the sandbox, when it starts and before such a capture.
 */

import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { UX_PACKAGE, uxCommandLine, uxFolder } from '../commands/ux.js'
import { failureTail, runProc } from '../commands/work.js'
import { webCaptureEnv } from './web-capture.js'

/** Installs the Chromium the capture's own Playwright (the one @mushi-mushi/ux resolves to) looks for. */
export const BROWSER_INSTALL_COMMAND = `npx --yes --package ${UX_PACKAGE} playwright install chromium-headless-shell`

/** Playwright's browsers folder on this computer, or null (none found). */
export function browsersDirFor(env: NodeJS.ProcessEnv = process.env, home: string = homedir(), exists: (p: string) => boolean = existsSync): string | null {
  const set = env.PLAYWRIGHT_BROWSERS_PATH?.trim()
  if (set && set !== '0' && exists(set)) return set
  const d = join(home, '.cache', 'ms-playwright')
  return exists(d) ? d : null
}

/** Longer than mushi-ux's own limit for the download, so its message arrives. */
const INSTALL_TIMEOUT_MS = 16 * 60_000

let installing: Promise<string | null> | null = null
/** The Chromium revision this release's mushi-ux launches, once an install has named it. */
let wantedRevision: string | null = null

async function install(o: { env?: NodeJS.ProcessEnv; run?: typeof runProc }): Promise<string | null> {
  const env = o.env ?? process.env
  const line = uxCommandLine(['install-browser'], env)
  // No npx beside Node: the capture itself says what to install.
  if (line.shell) return null
  const r = await (o.run ?? runProc)(line.cmd, line.argv, { cwd: uxFolder(), env: webCaptureEnv(env), timeoutMs: INSTALL_TIMEOUT_MS })
  wantedRevision = /Chromium revision (\d+)/.exec(r.stdout)?.[1] ?? wantedRevision
  // An older mushi-ux (MUSHI_UX_BIN) has no such command; its captures go on as before.
  if (r.code === 0 || /unknown command/i.test(r.stderr)) return null
  return r.timedOut ? `The browser for captures did not install within ${INSTALL_TIMEOUT_MS / 60_000} minutes. Install it as this user: ${BROWSER_INSTALL_COMMAND}` : failureTail(r, 800) || `The browser for captures did not install. Install it as this user: ${BROWSER_INSTALL_COMMAND}`
}

/**
 * Installs the browser this release's mushi-ux launches, as the worker's user and outside the
 * sandbox. Quick when it is there; one install for callers at the same time. Null, or why it failed.
 */
export function installCaptureBrowser(o: { env?: NodeJS.ProcessEnv; run?: typeof runProc } = {}): Promise<string | null> {
  installing ??= install(o).finally(() => {
    installing = null
  })
  return installing
}

export interface CaptureBrowserCheck {
  result: 'ok' | 'missing'
  detail: string
}

/**
 * Pure apart from the folder listing: is a Chromium Playwright can launch headless on this machine?
 * The headless shell (Playwright's default for headless) or full Chromium, in the revision this
 * release launches; any revision until an install has named it.
 */
export function captureBrowserCheck(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  io: { exists: (p: string) => boolean; list: (dir: string) => string[] } = { exists: existsSync, list: (d) => readdirSync(d) },
  wanted: string | null = wantedRevision,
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
  if (!found.length) return { result: 'missing', detail: 'no Chromium in the Playwright browsers folder' }
  const label = (ms: RegExpExecArray[]) => ms.map((m) => `${m[1] === 'chromium' ? 'Chromium' : 'Chromium headless shell'} ${m[2]}`).sort().join(', ')
  if (wanted && !found.some((m) => m[2] === wanted)) return { result: 'missing', detail: `captures need Chromium ${wanted}, and this computer has ${label(found)}` }
  return { result: 'ok', detail: label(found) }
}
