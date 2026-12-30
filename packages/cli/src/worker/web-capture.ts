/**
 * FILE: packages/cli/src/worker/web-capture.ts
 * PURPOSE: A local worker checks a website's signed-in pages the console
 *          queued (Screens "Check signed-in pages", ADR 0110).
 *
 *          Two steps, each `mushi-ux` started with Node itself, never a shell:
 *            1. `mushi-ux capture --request-stdin --out <dir>`: opens the
 *               address in its own browser, signs in with the test account
 *               when the claim carries one, and writes each page's picture
 *               and facts. The request (with the account) goes on stdin only:
 *               not in argv, where `ps` could read it, not in a file, and
 *               this step gets no Mushi key at all.
 *            2. `mushi-ux upload <dir> --platform web --source playwright`:
 *               the worker key uploads the pages into the run it claimed (the
 *               server binds a worker key's upload to that run, ADR 0079).
 *
 *          Nothing here logs the request or the account.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uxCommandLine, uxFolder } from '../commands/ux.js'
import { failureTail, runProc, type Proc } from '../commands/work.js'
import { freshEyesEnv } from './fresh-eyes.js'
import type { WebCaptureTarget } from './capture-protocol.js'

/** 25 pages, each loading and settling, finish well within this; a hung browser does not. An explore run's own time box is at most 18 minutes (ADR 0137). */
const CAPTURE_TIMEOUT_MS = 20 * 60_000
const UPLOAD_TIMEOUT_MS = 20 * 60_000
const NO_UX = "npm's npx was not found next to Node on this computer. Install @mushi-mushi/ux (npm i -g @mushi-mushi/ux) and set MUSHI_UX_BIN to its cli.js."

interface WebCaptureOutcome {
  result: 'ran' | 'failed' | 'timeout' | 'stopped'
  failureKind?: 'infra' | 'code'
  detail: string
}

/**
 * @internal Exported for tests only. What `mushi-ux capture` reads on stdin;
 * its own parser checks it again. An explore claim (ADR 0137) adds its
 * budget, persona and lists, and `sourceDir`: this computer's clone of the
 * app, so the code's routes are read here and never leave the machine.
 */
export function webCaptureStdin(t: WebCaptureTarget, repoDir: string | null = null): string {
  const base = { url: t.url, viewport: t.viewport, pages: t.pages, account: t.account ? { email: t.account.email, password: t.account.password, name: t.account.name } : null }
  if (!t.explore) return JSON.stringify(base)
  const e = t.explore
  return JSON.stringify({ ...base, mode: 'explore', budget: e.budget, sourceDir: repoDir, visitorRoutes: e.visitorRoutes, persona: e.persona, allowRead: e.allowRead, dontClick: e.dontClick })
}

/** The line `mushi-ux capture` prints when it explored; an older mushi-ux never does. */
const EXPLORED_RE = /^Explored \d+ state\(s\)/

/** @internal Exported for tests only. Pure: an explore claim whose mushi-ux did not explore (an older one under MUSHI_UX_BIN). */
export function exploreNotUnderstood(t: WebCaptureTarget, stdout: string): boolean {
  return !!t.explore && !stdout.split('\n').some((l) => EXPLORED_RE.test(l.trim()))
}

/** @internal Exported for tests only. The capture step's environment: the machine's, minus every Mushi credential (it uploads nothing). */
export function webCaptureEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) if (!k.startsWith('MUSHI_') || k === 'MUSHI_UX_BIN') env[k] = v
  return env
}

/** @internal Exported for tests only. The device the run row names: the browser size, as "Check my site" names it. */
export function webCaptureDevice(v: { width: number; height: number }): string {
  return v.width >= 1024 ? `Desktop browser ${v.width}x${v.height}` : 'Phone size'
}

/**
 * @internal Exported for tests only. How the check ended. A sign-in that did
 * not work is the app's or the account's (code); a browser or tool that
 * would not run is this computer's (infra); an upload the server refused is
 * the run's (code).
 */
export function webCaptureOutcome(step: 'capture' | 'upload', r: Proc | null, o: { aborted?: boolean; summary?: string | null } = {}): WebCaptureOutcome {
  if (o.aborted) return { result: 'stopped', detail: 'The worker stopped before the check finished.' }
  if (!r) return { result: 'ran', detail: o.summary || 'The pages were taken and sent to Mushi.' }
  if (r.timedOut) return { result: 'timeout', failureKind: 'infra', detail: `The check took too long and was stopped while ${step === 'capture' ? 'taking the pages' : 'sending them to Mushi'}.` }
  const why = failureTail(r, 500)
  if (step === 'upload') return { result: 'failed', failureKind: 'code', detail: `The pages were taken but not sent to Mushi${why ? `: ${why}` : '.'}` }
  if (r.code === 2) return { result: 'failed', failureKind: 'code', detail: why || 'Could not sign in with the test account.' }
  if (r.code === null) return { result: 'failed', failureKind: 'infra', detail: `mushi-ux could not start on this computer${why ? `: ${why}` : '.'}` }
  return { result: 'failed', failureKind: 'infra', detail: `The pages could not be taken${why ? `: ${why}` : '.'}` }
}

/** Take the claim's pages in this computer's browser and upload them into its run. */
export async function runWebCaptureClaim(
  t: WebCaptureTarget,
  opts: { projectId: string; apiKey: string; endpoint: string; signal: AbortSignal; log: (line: string) => void; run?: typeof runProc; env?: NodeJS.ProcessEnv; workDir?: string; repoDir?: string | null },
): Promise<WebCaptureOutcome> {
  const base = opts.env ?? process.env
  const run = opts.run ?? runProc
  const work = opts.workDir ?? mkdtempSync(join(tmpdir(), 'mushi-web-capture-'))
  const out = join(work, 'pages-out')
  try {
    const cap = uxCommandLine(['capture', '--request-stdin', '--out', out], base)
    if (cap.shell) return { result: 'failed', failureKind: 'infra', detail: NO_UX }
    // The page count and whether it signs in; never the address's account or the password.
    opts.log(
      t.explore
        ? `exploring ${t.runId}: ${new URL(t.url).host}${t.explore.persona ? ` as ${t.explore.persona.label}` : ''}, at most ${t.explore.budget.maxStates} states${t.account ? ', with a test account' : ', signed out'}${opts.repoDir ? ', code routes from this computer' : ''}`
        : `signed-in pages ${t.runId}: ${t.pages.length} page(s) of ${new URL(t.url).host}${t.account ? ', with a test account' : ', signed out'}`,
    )
    const r = await run(cap.cmd, cap.argv, { cwd: uxFolder(), env: webCaptureEnv(base), input: webCaptureStdin(t, opts.repoDir ?? null), timeoutMs: CAPTURE_TIMEOUT_MS, signal: opts.signal })
    if (opts.signal.aborted) return webCaptureOutcome('capture', null, { aborted: true })
    if (r.timedOut || r.code !== 0) return webCaptureOutcome('capture', r)
    if (exploreNotUnderstood(t, r.stdout)) {
      // Never upload a plain page capture as if it had explored: the coverage map would claim what was not tried.
      return { result: 'failed', failureKind: 'infra', detail: 'The mushi-ux on this computer is too old to explore (it took the pages only). Update @mushi-mushi/ux, or unset MUSHI_UX_BIN, then check again.' }
    }
    const taken = r.stdout.split('\n').map((l) => l.trim()).find((l) => /^Captured \d+ of \d+ page\(s\)/.test(l))
    if (taken) opts.log(`  ${taken.replace(/ to .*$/, '')}; sending them to Mushi`)

    // --file: the check files its top causes as reports (at most 5 a run, the app's open cap). "Check my site" does not: there a person files.
    const up = uxCommandLine(['upload', out, '--platform', 'web', '--source', 'playwright', '--device', webCaptureDevice(t.viewport), '--file'], base)
    if (up.shell) return { result: 'failed', failureKind: 'infra', detail: NO_UX }
    const u = await run(up.cmd, up.argv, { cwd: uxFolder(), env: freshEyesEnv(base, { apiKey: opts.apiKey, projectId: opts.projectId, endpoint: opts.endpoint }), timeoutMs: UPLOAD_TIMEOUT_MS, signal: opts.signal })
    if (opts.signal.aborted) return webCaptureOutcome('upload', null, { aborted: true })
    if (u.timedOut || u.code !== 0) return webCaptureOutcome('upload', u)
    const summary = u.stdout.split('\n').map((l) => l.trim()).find((l) => /^Run \d{8}-\d{6}-[a-z0-9]{4}:/.test(l)) ?? null
    return webCaptureOutcome('upload', null, { summary })
  } finally {
    if (!opts.workDir) rmSync(work, { recursive: true, force: true })
  }
}
