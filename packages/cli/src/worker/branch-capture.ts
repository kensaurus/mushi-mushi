/**
 * FILE: packages/cli/src/worker/branch-capture.ts
 * PURPOSE: Score a fix's screens on its branch (ADR 0112). For a claim the
 *          server sent (platform 'branch'), this worker:
 *            1. fetches the fix's head commit and its base branch into its
 *               own clone, on this computer (the clone's own credentials);
 *            2. checks out the merge-base and the head as two worktrees;
 *            3. for each, in the sandbox with no secrets: installs, starts
 *               the app with its serve command on a loopback port, and takes
 *               the same pages with `mushi-ux capture` in the same sandbox
 *               (they share its network, so the browser reaches the app);
 *            4. uploads both sides into the claimed run as /__base__<path>
 *               and /__head__<path>, asking for a second judgment of every
 *               page whose picture changed (`--confirm-changed`).
 *
 *          The repo's code never runs outside the sandbox and never sees a
 *          Mushi key: the upload runs here, after both sides are done. The
 *          test account (only under a grant) goes to the capture on stdin.
 *
 *          The branch is code an agent wrote, so git here runs as everywhere
 *          else in the worker (hostGitRun: none of the repo's hooks, and the
 *          machine's credentials only for a fetch), and from what a side left
 *          behind only its plain pictures and facts are taken
 *          (copyCapturedPages).
 */

import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { uxCommandLine, uxFolder } from '../commands/ux.js'
import { failureTail, hostGitRun, runProc, type Proc } from '../commands/work.js'
import { freshEyesEnv } from './fresh-eyes.js'
import { dropRun, openRun, runSource } from './run-store.js'
import type { Sandbox } from './sandbox.js'
import type { BranchCaptureTarget } from './capture-protocol.js'
import { browsersDirFor, installCaptureBrowser } from './capture-browser.js'
import { isPlainDirInside, readBytesInside } from './worktree-files.js'

/** @internal Exported for tests. The app's loopback port inside the sandbox (its own network: no clash with this computer's). */
export const BRANCH_SERVE_PORT = 43117
const GIT_TIMEOUT_MS = 5 * 60_000
const INSTALL_TIMEOUT_MS = 20 * 60_000
/** Serve, wait for the app, open up to 8 pages three times. */
const SIDE_TIMEOUT_MS = 20 * 60_000
/** The capture's own share of it, after which it starts no new load: what is left out is "could not be compared", never a failed run. */
const CAPTURE_MINUTES = 14
const UPLOAD_TIMEOUT_MS = 20 * 60_000
const OUT = '.mushi-branch-capture'

type BranchSide = 'base' | 'head'

export interface BranchCaptureOutcome {
  result: 'ran' | 'failed' | 'timeout' | 'stopped'
  failureKind?: 'infra' | 'code'
  detail: string
}

/** @internal Exported for tests. The page key one side stores: /__base__ or /__head__/settings. */
export function sidePageKey(side: BranchSide, path: string): string {
  return `/__${side}__${path === '/' ? '' : path}`
}

/** @internal Exported for tests. The install a checkout needs, from its lockfile; one shell line. */
export function installCommand(files: readonly string[]): string {
  if (files.includes('pnpm-lock.yaml')) return 'corepack pnpm install --frozen-lockfile'
  if (files.includes('yarn.lock')) return 'corepack yarn install --frozen-lockfile'
  if (files.includes('bun.lockb') || files.includes('bun.lock')) return 'bun install --frozen-lockfile'
  if (files.includes('package-lock.json')) return 'npm ci --no-audit --no-fund'
  return 'npm install --no-audit --no-fund'
}

/** POSIX single-quoting for one shell word. */
function q(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * @internal Exported for tests. The script one side runs in the sandbox:
 * start the app (stdin closed, output kept for the failure line), wait until
 * its port answers (3 minutes at most), take the pages with the request on
 * this script's stdin, and stop the app whatever happened. Exit 3 = the app
 * never answered.
 */
export function sideScript(o: { serveCommand: string; port: number; captureArgv: readonly string[] }): string {
  const serve = o.serveCommand.replace(/\{port\}/g, String(o.port))
  const wait = `const u='http://127.0.0.1:${o.port}/';let n=0;const t=setInterval(async()=>{n++;try{await fetch(u,{redirect:'manual'});clearInterval(t);process.exit(0)}catch{if(n>180){clearInterval(t);process.exit(3)}}},1000)`
  return [
    'set -u',
    `export PORT=${o.port} HOST=127.0.0.1 BROWSER=none CI=1 NODE_ENV=development`,
    `( ${serve} ) </dev/null >${OUT}/serve.log 2>&1 &`,
    'SERVER=$!',
    `trap 'kill $SERVER 2>/dev/null; pkill -P $SERVER 2>/dev/null' EXIT`,
    `node -e ${q(wait)} </dev/null || { echo "The app did not answer on port ${o.port} within 3 minutes."; tail -c 1500 ${OUT}/serve.log; exit 3; }`,
    o.captureArgv.map(q).join(' '),
  ].join('\n')
}

/** @internal Exported for tests. What `mushi-ux capture` reads on stdin for one side: the side's keys, the real paths. */
export function sideRequest(t: BranchCaptureTarget, side: BranchSide, port: number, linkKey: string, commit: string): string {
  return JSON.stringify({
    url: `http://127.0.0.1:${port}/`,
    viewport: t.viewport,
    pages: t.pages.map((p) => ({ key: sidePageKey(side, p.path), path: p.path, label: `${side === 'base' ? 'Before' : 'After'}: ${p.label}` })),
    account: t.account ? { email: t.account.email, password: t.account.password, name: t.account.name } : null,
    linkKey,
    // An older mushi-ux ignores these and takes each page once.
    loads: 2,
    minutes: CAPTURE_MINUTES,
    commit,
  })
}

/** @internal Exported for tests. How a side or the upload ended, as the claim's result. */
export function branchOutcome(step: 'git' | 'install' | 'serve' | 'capture' | 'upload', r: Proc | null, o: { aborted?: boolean; side?: BranchSide; summary?: string | null } = {}): BranchCaptureOutcome {
  if (o.aborted) return { result: 'stopped', detail: 'The worker stopped before the capture finished.' }
  if (!r) return { result: 'ran', detail: o.summary || "Both sides of the fix were captured and sent to Mushi." }
  const where = o.side ? ` (${o.side === 'base' ? 'the base' : 'the fix'})` : ''
  if (r.timedOut) return { result: 'timeout', failureKind: 'infra', detail: `The ${step} step${where} took too long and was stopped.` }
  const why = failureTail(r, 500)
  switch (step) {
    case 'git':
      return { result: 'failed', failureKind: 'infra', detail: `The fix's commits could not be fetched on this computer${why ? `: ${why}` : '.'}` }
    case 'install':
      return { result: 'failed', failureKind: 'code', detail: `The app's packages did not install${where}${why ? `: ${why}` : '.'}` }
    case 'serve':
      return { result: 'failed', failureKind: 'code', detail: `The app did not start with its serve command${where}${why ? `: ${why}` : '.'} Check Fixes → Quality gate in the console.` }
    case 'capture':
      return { result: 'failed', failureKind: r.code === 2 ? 'code' : 'infra', detail: `The pages${where} could not be taken${why ? `: ${why}` : '.'}` }
    default:
      return { result: 'failed', failureKind: 'code', detail: `The pages were taken but not sent to Mushi${why ? `: ${why}` : '.'}` }
  }
}

/** What `mushi-ux upload` reads in a page's folder, and the most each may hold (a picture: the uploader's own 8 MB). */
const PAGE_FILES: Record<string, number> = {
  'settled.png': 8 * 1024 * 1024,
  'early.png': 8 * 1024 * 1024,
  'facts.json': 4 * 1024 * 1024,
  'not-checked.txt': 64 * 1024,
}
/** A side takes at most 8 pages (capture-protocol.ts); far more folders than that is not a capture. */
const MAX_PAGE_FOLDERS = 60

/**
 * @internal Exported for tests. Copy one side's pages out of its worktree
 * (`wt`) for the upload, which runs outside the sandbox with the worker's key.
 * The app's own code ran beside the capture and could write there, so the copy
 * takes only plain files with the names the uploader reads, under folders that
 * are folders. A link at any level stops it: a capture never makes one. Other
 * plain files are left out.
 */
export function copyCapturedPages(wt: string, to: string): void {
  const pages = join(wt, OUT, 'out', 'pages')
  const refuse = (what: string): never => {
    throw new Error(`The captured pages hold ${what}, which a capture never makes, so nothing was sent.`)
  }
  for (const dir of [join(wt, OUT), join(wt, OUT, 'out'), pages]) {
    if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) return
    if (!isPlainDirInside(wt, dir)) refuse(`a link or a file in place of the folder ${OUT}${dir.slice(join(wt, OUT).length)}`)
  }
  const folders = readdirSync(pages, { withFileTypes: true })
  if (folders.length > MAX_PAGE_FOLDERS) refuse(`${folders.length} entries`)
  for (const f of folders) {
    if (f.isFile()) continue
    if (!f.isDirectory()) refuse(`something that is not a plain file or folder (${f.name})`)
    for (const e of readdirSync(join(pages, f.name), { withFileTypes: true })) {
      if (!e.isFile() && !e.isDirectory()) refuse(`something that is not a plain file (${f.name}/${e.name})`)
      const max = PAGE_FILES[e.name]
      if (max === undefined) continue
      const bytes = readBytesInside(wt, join(pages, f.name, e.name), max)
      if (!bytes) return refuse(`a ${f.name}/${e.name} that is not a plain file of at most ${max / 1024} KB`)
      mkdirSync(join(to, f.name), { recursive: true })
      writeFileSync(join(to, f.name, e.name), bytes, { flag: 'wx' })
    }
  }
}

interface Opts {
  projectId: string
  repoDir: string
  apiKey: string
  endpoint: string
  signal: AbortSignal
  log: (line: string) => void
  sandbox: Sandbox
  run?: typeof runProc
  env?: NodeJS.ProcessEnv
  /** Where Playwright keeps its browsers (shown read-only in the sandbox); null: none found. */
  browsersDir?: string | null
}

/** Take both sides of the claim's fix and upload them into its run. */
export async function runBranchCaptureClaim(t: BranchCaptureTarget, opts: Opts): Promise<BranchCaptureOutcome> {
  const run = opts.run ?? runProc
  const base = opts.env ?? process.env
  let source = ''
  const git = (args: string[]) => hostGitRun('git', args, { cwd: source, timeoutMs: GIT_TIMEOUT_MS, signal: opts.signal }, run)
  const workRoot = join(homedir(), '.cache', 'mushi', 'work', `branch-${t.runId}`)
  const combined = mkdtempSync(join(tmpdir(), 'mushi-branch-capture-'))
  const trees: string[] = []
  // Both sides fingerprint their links with it (ADR 0152). Made for this pair, never stored or sent to Mushi.
  const linkKey = randomBytes(32).toString('hex')
  try {
    opts.log(`fix screens ${t.runId}: ${t.repo} at ${t.headSha.slice(0, 7)}, ${t.pages.length} page(s)${t.account ? ', with a test account' : ', signed out'}`)
    source = await runSource(opts.repoDir, opts.log, run)
    // 1. The base branch's tip and the fix's head, then their merge-base.
    const tracked = t.baseRef ? `refs/remotes/origin/${t.baseRef}` : null
    const fb = await git(['fetch', '--no-tags', '--quiet', 'origin', tracked ? `+refs/heads/${t.baseRef}:${tracked}` : 'HEAD'])
    if (opts.signal.aborted) return branchOutcome('git', null, { aborted: true })
    if (fb.timedOut || fb.code !== 0) return branchOutcome('git', fb)
    const tip = await git(['rev-parse', tracked ?? 'FETCH_HEAD'])
    const fh = await git(['fetch', '--no-tags', '--quiet', 'origin', t.headSha])
    if (fh.timedOut || fh.code !== 0) return branchOutcome('git', fh)
    const mb = await git(['merge-base', t.headSha, tip.stdout.trim()])
    if (mb.code !== 0 || !/^[0-9a-f]{40}$/.test(mb.stdout.trim())) return branchOutcome('git', mb)
    const baseSha = mb.stdout.trim()

    // The sandbox can neither download a browser nor write one, so it has to be there before (2026-12-25).
    // The install is shared with other captures, so a stop leaves it running and stops waiting.
    const stopped = new Promise<null>((r) => opts.signal.addEventListener('abort', () => r(null), { once: true }))
    const noBrowser = await Promise.race([installCaptureBrowser({ env: base, run }), stopped])
    if (opts.signal.aborted) return branchOutcome('capture', null, { aborted: true })
    if (noBrowser) return { result: 'failed', failureKind: 'infra', detail: noBrowser }
    const browsers = opts.browsersDir === undefined ? browsersDirFor(base) : opts.browsersDir

    for (const [side, sha] of [['base', baseSha], ['head', t.headSha]] as const) {
      const wt = join(workRoot, side)
      trees.push(wt)
      const target = await openRun({ source, repoDir: opts.repoDir, wt, sha, run })
      // Made fresh: the branch may hold something of its own at this name.
      rmSync(join(wt, OUT), { recursive: true, force: true })
      mkdirSync(join(wt, OUT))
      const box = opts.sandbox.screens ? opts.sandbox.screens(target, browsers) : opts.sandbox.repo(target)
      // 2. Install, in the sandbox, from the checkout's lockfile.
      const inst = await box('sh', ['-c', installCommand(readdirSync(wt))], { cwd: wt, timeoutMs: INSTALL_TIMEOUT_MS, signal: opts.signal })
      if (opts.signal.aborted) return branchOutcome('install', null, { aborted: true })
      if (inst.timedOut || inst.code !== 0) return branchOutcome('install', inst, { side })
      // 3. Serve and capture in one sandbox (one network): the request, with any account, on stdin only.
      const cap = uxCommandLine(['capture', '--request-stdin', '--out', join(wt, OUT, 'out')], base)
      if (cap.shell) return { result: 'failed', failureKind: 'infra', detail: "npm's npx was not found next to Node on this computer. Install @mushi-mushi/ux and set MUSHI_UX_BIN to its cli.js." }
      const script = sideScript({ serveCommand: t.serveCommand, port: BRANCH_SERVE_PORT, captureArgv: [cap.cmd, ...cap.argv] })
      const r = await box('sh', ['-c', script], { cwd: wt, timeoutMs: SIDE_TIMEOUT_MS, signal: opts.signal, input: sideRequest(t, side, BRANCH_SERVE_PORT, linkKey, sha) })
      if (opts.signal.aborted) return branchOutcome('capture', null, { aborted: true })
      if (r.timedOut || r.code !== 0) return branchOutcome(r.code === 3 ? 'serve' : 'capture', r, { side })
      try {
        copyCapturedPages(wt, join(combined, 'pages'))
      } catch (err) {
        return { result: 'failed', failureKind: 'code', detail: err instanceof Error ? err.message : String(err) }
      }
      opts.log(`  ${side}: captured at ${sha.slice(0, 7)}`)
    }

    // 4. Upload here (the worker key, never in the sandbox), judging changed pairs twice.
    const up = uxCommandLine(['upload', combined, '--platform', 'web', '--source', 'playwright', '--device', 'Fix branch (base and head)', '--commit', t.headSha, '--confirm-changed'], base)
    if (up.shell) return { result: 'failed', failureKind: 'infra', detail: "npm's npx was not found next to Node on this computer." }
    const u = await run(up.cmd, up.argv, { cwd: uxFolder(), env: freshEyesEnv(base, { apiKey: opts.apiKey, projectId: opts.projectId, endpoint: opts.endpoint }), timeoutMs: UPLOAD_TIMEOUT_MS, signal: opts.signal })
    if (opts.signal.aborted) return branchOutcome('upload', null, { aborted: true })
    if (u.timedOut || u.code !== 0) return branchOutcome('upload', u)
    const summary = u.stdout.split('\n').map((l) => l.trim()).find((l) => /^Run \d{8}-\d{6}-[a-z0-9]{4}:/.test(l)) ?? null
    return branchOutcome('upload', null, { summary })
  } catch (err) {
    // The worker's copy of the repo or a checkout could not be made: this computer's problem.
    return { result: 'failed', failureKind: 'infra', detail: `The fix's commits could not be checked out on this computer: ${err instanceof Error ? err.message : String(err)}` }
  } finally {
    for (const wt of trees) dropRun(wt)
    rmSync(workRoot, { recursive: true, force: true })
    rmSync(combined, { recursive: true, force: true })
  }
}
