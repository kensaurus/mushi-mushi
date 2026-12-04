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
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { uxCommandLine } from '../commands/ux.js'
import { failureTail, runProc, type Proc } from '../commands/work.js'
import { freshEyesEnv } from './fresh-eyes.js'
import { prepareTarget, type Sandbox } from './sandbox.js'
import type { BranchCaptureTarget } from './capture-protocol.js'

/** @internal Exported for tests. The app's loopback port inside the sandbox (its own network: no clash with this computer's). */
export const BRANCH_SERVE_PORT = 43117
const GIT_TIMEOUT_MS = 5 * 60_000
const INSTALL_TIMEOUT_MS = 20 * 60_000
/** Serve, wait for the app, take up to 8 pages. */
const SIDE_TIMEOUT_MS = 20 * 60_000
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
export function sideRequest(t: BranchCaptureTarget, side: BranchSide, port: number): string {
  return JSON.stringify({
    url: `http://127.0.0.1:${port}/`,
    viewport: t.viewport,
    pages: t.pages.map((p) => ({ key: sidePageKey(side, p.path), path: p.path, label: `${side === 'base' ? 'Before' : 'After'}: ${p.label}` })),
    account: t.account ? { email: t.account.email, password: t.account.password, name: t.account.name } : null,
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
      return { result: 'failed', failureKind: 'code', detail: `The app did not start with its serve command${where}${why ? `: ${why}` : '.'} Check Settings, Quality gate.` }
    case 'capture':
      return { result: 'failed', failureKind: r.code === 2 ? 'code' : 'infra', detail: `The pages${where} could not be taken${why ? `: ${why}` : '.'}` }
    default:
      return { result: 'failed', failureKind: 'code', detail: `The pages were taken but not sent to Mushi${why ? `: ${why}` : '.'}` }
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
  const git = (args: string[]) => run('git', args, { cwd: opts.repoDir, timeoutMs: GIT_TIMEOUT_MS, signal: opts.signal })
  const browsers = opts.browsersDir === undefined ? defaultBrowsersDir(base) : opts.browsersDir
  const workRoot = join(homedir(), '.cache', 'mushi', 'work', `branch-${t.runId}`)
  const combined = mkdtempSync(join(tmpdir(), 'mushi-branch-capture-'))
  const trees: string[] = []
  try {
    opts.log(`fix screens ${t.runId}: ${t.repo} at ${t.headSha.slice(0, 7)}, ${t.pages.length} page(s)${t.account ? ', with a test account' : ', signed out'}`)
    // 1. The base branch's tip and the fix's head, then their merge-base.
    const fb = await git(['fetch', '--no-tags', '--quiet', 'origin', t.baseRef ?? 'HEAD'])
    if (opts.signal.aborted) return branchOutcome('git', null, { aborted: true })
    if (fb.timedOut || fb.code !== 0) return branchOutcome('git', fb)
    const tip = await git(['rev-parse', 'FETCH_HEAD'])
    const fh = await git(['fetch', '--no-tags', '--quiet', 'origin', t.headSha])
    if (fh.timedOut || fh.code !== 0) return branchOutcome('git', fh)
    const mb = await git(['merge-base', t.headSha, tip.stdout.trim()])
    if (mb.code !== 0 || !/^[0-9a-f]{40}$/.test(mb.stdout.trim())) return branchOutcome('git', mb)
    const baseSha = mb.stdout.trim()
    mkdirSync(workRoot, { recursive: true })

    for (const [side, sha] of [['base', baseSha], ['head', t.headSha]] as const) {
      const wt = join(workRoot, side)
      rmSync(wt, { recursive: true, force: true })
      const add = await git(['worktree', 'add', '--detach', '--force', wt, sha])
      if (add.code !== 0) return branchOutcome('git', add)
      trees.push(wt)
      mkdirSync(join(wt, OUT), { recursive: true })
      const target = await prepareTarget(run, opts.repoDir, wt)
      const box = opts.sandbox.screens ? opts.sandbox.screens(target, browsers) : opts.sandbox.repo(target)
      // 2. Install, in the sandbox, from the checkout's lockfile.
      const inst = await box('sh', ['-c', installCommand(readdirSync(wt))], { cwd: wt, timeoutMs: INSTALL_TIMEOUT_MS, signal: opts.signal })
      if (opts.signal.aborted) return branchOutcome('install', null, { aborted: true })
      if (inst.timedOut || inst.code !== 0) return branchOutcome('install', inst, { side })
      // 3. Serve and capture in one sandbox (one network): the request, with any account, on stdin only.
      const cap = uxCommandLine(['capture', '--request-stdin', '--out', join(wt, OUT, 'out')], base)
      if (cap.shell) return { result: 'failed', failureKind: 'infra', detail: "npm's npx was not found next to Node on this computer. Install @mushi-mushi/ux and set MUSHI_UX_BIN to its cli.js." }
      const script = sideScript({ serveCommand: t.serveCommand, port: BRANCH_SERVE_PORT, captureArgv: [cap.cmd, ...cap.argv] })
      const r = await box('sh', ['-c', script], { cwd: wt, timeoutMs: SIDE_TIMEOUT_MS, signal: opts.signal, input: sideRequest(t, side, BRANCH_SERVE_PORT) })
      if (opts.signal.aborted) return branchOutcome('capture', null, { aborted: true })
      if (r.timedOut || r.code !== 0) return branchOutcome(r.code === 3 ? 'serve' : 'capture', r, { side })
      const pages = join(wt, OUT, 'out', 'pages')
      if (existsSync(pages)) cpSync(pages, join(combined, 'pages'), { recursive: true })
      opts.log(`  ${side}: captured at ${sha.slice(0, 7)}`)
    }

    // 4. Upload here (the worker key, never in the sandbox), judging changed pairs twice.
    const up = uxCommandLine(['upload', combined, '--platform', 'web', '--source', 'playwright', '--device', 'Fix branch (base and head)', '--commit', t.headSha, '--confirm-changed'], base)
    if (up.shell) return { result: 'failed', failureKind: 'infra', detail: "npm's npx was not found next to Node on this computer." }
    const u = await run(up.cmd, up.argv, { env: freshEyesEnv(base, { apiKey: opts.apiKey, projectId: opts.projectId, endpoint: opts.endpoint }), timeoutMs: UPLOAD_TIMEOUT_MS, signal: opts.signal })
    if (opts.signal.aborted) return branchOutcome('upload', null, { aborted: true })
    if (u.timedOut || u.code !== 0) return branchOutcome('upload', u)
    const summary = u.stdout.split('\n').map((l) => l.trim()).find((l) => /^Run \d{8}-\d{6}-[a-z0-9]{4}:/.test(l)) ?? null
    return branchOutcome('upload', null, { summary })
  } finally {
    for (const wt of trees) await git(['worktree', 'remove', '--force', wt]).catch(() => null)
    rmSync(workRoot, { recursive: true, force: true })
    rmSync(combined, { recursive: true, force: true })
  }
}

/** Playwright's browsers folder on this computer, or null (the capture then installs its own, slower). */
function defaultBrowsersDir(env: NodeJS.ProcessEnv): string | null {
  const set = env.PLAYWRIGHT_BROWSERS_PATH?.trim()
  if (set && set !== '0' && existsSync(set)) return set
  const d = join(homedir(), '.cache', 'ms-playwright')
  return existsSync(d) ? d : null
}
