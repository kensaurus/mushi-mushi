// SPDX-License-Identifier: MIT
/**
 * The agent edits a separate git worktree on its own branch, served by its
 * own dev server, so the person's checkout (and any other agent working in
 * it) is never touched. Accepted iterations are commits on that branch;
 * rejected ones are reverted.
 *
 * `.mushi-ux/` inside the worktree carries the screenshots and the prompt for
 * the agent. It is never committed.
 */

import { createHash } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { appEnv, run, start } from './proc.js'
import { printed } from './state.js'

export const SCRATCH_DIR = '.mushi-ux'

/** Windows cuts paths at 260 characters unless git is told otherwise; a worktree adds about 50 to each. */
const LONG_PATHS = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []

/** Unsigned: a signing key that asks for a password would stop the run at every kept change. */
const AS_RUN = ['-c', 'user.name=mushi-ux', '-c', 'user.email=mushi-ux@users.noreply.github.com', '-c', 'commit.gpgsign=false']

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await run('git', [...LONG_PATHS, ...args], { cwd, timeoutMs: 120_000 })
  if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.tail.trim()}`)
  return res.stdout.trim()
}

export async function repoRootOf(cwd: string): Promise<string> {
  try {
    return await git(cwd, ['rev-parse', '--show-toplevel'])
  } catch (err) {
    const message = (err as Error).message
    if (/not a git repository/i.test(message)) {
      throw new Error(`${cwd} is not in a git repository. A run keeps its changes on a git branch: run \`git init\`, commit your app once, then start again.`)
    }
    if (/ENOENT/.test(message)) throw new Error('git is not installed, or this terminal cannot find it. Install it from https://git-scm.com, open a new terminal and start again.')
    throw err
  }
}

/**
 * Before anything slow: can a run branch from `baseRef`? Throws in plain words
 * when it cannot. Returns the person's uncommitted files, which the run does
 * not see: it starts from a commit.
 */
export async function checkRepo(repoRoot: string, baseRef = 'HEAD'): Promise<string[]> {
  const known = async (ref: string) => (await run('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: repoRoot, timeoutMs: 60_000 })).exitCode === 0
  if (!(await known('HEAD'))) {
    throw new Error('This repository has no commit yet, and a run starts from one. Commit your app once (`git add -A`, then `git commit -m "First version"`), then start again.')
  }
  if (baseRef !== 'HEAD' && !(baseRef.startsWith('-')) && !(await known(baseRef))) {
    throw new Error(`There is no branch or commit called ${baseRef} here. Run \`git fetch\` if it is on GitHub, or start from another one.`)
  }
  return (await changedFiles(repoRoot)).filter((f) => !/^\.(mushi|worktrees)\//.test(f))
}

export interface Worktree {
  path: string
  branch: string
  baseSha: string
}

/**
 * Branch `mushi-ux/<runId>` from `baseRef` (default HEAD) in `.worktrees/`.
 * A stale or dirty checkout stays untouched: pass `origin/main` to start from
 * the remote's tip instead of whatever the checkout is on.
 */
export async function createWorktree(repoRoot: string, runId: string, baseRef = 'HEAD'): Promise<Worktree> {
  const branch = `mushi-ux/${runId}`
  const path = join(repoRoot, '.worktrees', `mushi-ux-${runId}`)
  if (!/^[\w./@^~-]{1,200}$/.test(baseRef) || baseRef.startsWith('-')) throw new Error(`Not a git ref: ${baseRef}`)
  const baseSha = await git(repoRoot, ['rev-parse', '--verify', `${baseRef}^{commit}`])
  await ensureLocalExcludes(repoRoot)
  mkdirSync(dirname(path), { recursive: true })
  await git(repoRoot, ['worktree', 'add', '-b', branch, path, baseSha])
  await copyEnvFiles(repoRoot, path)
  return { path, branch, baseSha }
}

/** Paths the loop writes that must never show up in `git status` or a commit. */
const LOCAL_EXCLUDES = ['/.mushi/', '/.worktrees/', `/${SCRATCH_DIR}/`]

/**
 * Add the loop's own directories to `.git/info/exclude` (local to this clone,
 * shared by its worktrees, never committed), so a run leaves the person's
 * `git status` clean without touching their `.gitignore`.
 */
async function ensureLocalExcludes(repoRoot: string): Promise<void> {
  let common = await git(repoRoot, ['rev-parse', '--git-common-dir'])
  if (!isAbsolute(common)) common = join(repoRoot, common)
  const file = join(common, 'info', 'exclude')
  mkdirSync(dirname(file), { recursive: true })
  let current = ''
  try {
    current = readFileSync(file, 'utf8')
  } catch {
    // No exclude file yet: append creates it.
  }
  const lines = new Set(current.split(/\r?\n/).map((l) => l.trim()))
  const missing = LOCAL_EXCLUDES.filter((p) => !lines.has(p))
  if (missing.length === 0) return
  const lead = current && !current.endsWith('\n') ? '\n' : ''
  appendFileSync(file, `${lead}# mushi-ux (local only)\n${missing.join('\n')}\n`)
}

/**
 * Local `.env*` files are untracked, so a fresh worktree lacks them. Only
 * files git already ignores are copied: an env file the repo does not ignore
 * would otherwise land in the run's commits (`git add -A`) and in the PR.
 */
async function copyEnvFiles(from: string, to: string, maxDepth = 4): Promise<string[]> {
  const candidates: string[] = []
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '.git' || name === '.worktrees' || name === '.mushi') continue
      const abs = join(dir, name)
      let isDir = false
      try {
        isDir = statSync(abs).isDirectory()
      } catch {
        continue
      }
      if (isDir) walk(abs, depth + 1)
      else if (/^\.env(\..+)?$/.test(name) && !name.endsWith('.example')) {
        candidates.push(relative(from, abs).replace(/\\/g, '/'))
      }
    }
  }
  walk(from, 0)
  if (candidates.length === 0) return []
  // check-ignore exits 1 when nothing matches; stdout lists the ignored paths.
  const res = await run('git', ['check-ignore', '--', ...candidates], { cwd: from, timeoutMs: 60_000 })
  const ignored = new Set(res.stdout.split(/\r?\n/).map((l) => l.trim().replace(/\\/g, '/')).filter(Boolean))
  const copied: string[] = []
  for (const rel of candidates) {
    if (!ignored.has(rel)) continue
    const dest = join(to, rel)
    if (existsSync(dest)) continue
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(join(from, rel), dest)
    copied.push(rel)
  }
  return copied
}

/**
 * Pure: the paths in `git status --porcelain -z`. Names come as they are, so a
 * Japanese or accented file name stays readable; a rename lists its new name,
 * then its old one.
 * @internal Exported for tests only.
 */
export function statusPaths(out: string): string[] {
  const parts = out.split('\0')
  const paths: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!
    if (entry.length < 4) continue
    paths.push(entry.slice(3))
    if (/^[RC]|^.[RC]/.test(entry)) {
      const from = parts[++i]
      if (from && entry.slice(0, 2).includes('R')) paths.push(from)
    }
  }
  return paths
}

/** Files that differ from the last commit, ignoring the scratch dir. */
async function changedFiles(wt: string): Promise<string[]> {
  // Not git(): its trim() would eat the leading status column of line one.
  const res = await run('git', [...LONG_PATHS, 'status', '--porcelain', '-z', '--untracked-files=all'], {
    cwd: wt,
    timeoutMs: 120_000,
  })
  if (res.exitCode !== 0) throw new Error(`git status failed: ${res.tail.trim()}`)
  return statusPaths(res.stdout).filter((f) => !f.startsWith(`${SCRATCH_DIR}/`))
}

/** What an attempt starts from: the commit, and the files that already differ from it, with their content. */
interface TreeMark {
  head: string
  files: Map<string, string>
}

const fingerprint = (wt: string, file: string): string => {
  try {
    return createHash('sha1').update(readFileSync(join(wt, file))).digest('hex')
  } catch {
    return 'gone'
  }
}

/**
 * The worktree just before an agent starts. A dev server writes files of its
 * own (next-env.d.ts, a generated route tree); those were there first, so they
 * are neither the agent's edit nor part of its commit.
 */
export async function markTree(wt: string): Promise<TreeMark> {
  const files = await changedFiles(wt)
  return { head: await headSha(wt), files: new Map(files.map((f) => [f, fingerprint(wt, f)])) }
}

/** The files the agent changed since `mark`. Commits it made itself are undone first (its edits stay), so they are measured like any other edit. */
export async function agentEdits(wt: string, mark: TreeMark): Promise<string[]> {
  if ((await headSha(wt)) !== mark.head) await git(wt, ['reset', '--mixed', '--quiet', mark.head])
  return editsSince(wt, mark)
}

/** Read-only: the files changed since `mark`, while an agent is still working. */
export async function editsSince(wt: string, mark: TreeMark): Promise<string[]> {
  return (await changedFiles(wt)).filter((f) => mark.files.get(f) !== fingerprint(wt, f))
}

/**
 * The agent's uncommitted edits as text, for a reviewer: tracked changes from
 * `git diff HEAD` and new files in full, capped. Stages nothing, so
 * revertAll still restores the tree.
 */
export async function diffText(wt: string, maxChars = 20_000): Promise<string> {
  const tracked = await run('git', ['diff', 'HEAD', '--', '.', `:(exclude)${SCRATCH_DIR}`], { cwd: wt, timeoutMs: 120_000 })
  let out = tracked.stdout
  const untracked = await run('git', ['ls-files', '--others', '--exclude-standard'], { cwd: wt, timeoutMs: 120_000 })
  for (const f of untracked.stdout.split(/\r?\n/).filter((x) => x && !x.startsWith(SCRATCH_DIR))) {
    if (out.length >= maxChars) break
    try {
      out += `\n--- new file ${f} ---\n${readFileSync(join(wt, f), 'utf8').slice(0, 4000)}\n`
    } catch {
      out += `\n--- new file ${f} (unreadable) ---\n`
    }
  }
  return out.slice(0, maxChars)
}

/** Commit exactly these files (agentEdits), nothing a dev server or an install left beside them. */
export async function commitFiles(wt: string, files: readonly string[], message: string): Promise<string> {
  await git(wt, ['reset', '--quiet'])
  // In parts: Windows caps a command line at 32,000 characters.
  for (let i = 0; i < files.length; i += 50) await git(wt, ['--literal-pathspecs', 'add', '-A', '--', ...files.slice(i, i + 50)])
  await git(wt, [...AS_RUN, 'commit', '--no-verify', '-m', message])
  return git(wt, ['rev-parse', 'HEAD'])
}

export async function headSha(wt: string): Promise<string> {
  return git(wt, ['rev-parse', 'HEAD'])
}

/**
 * Move the run's own branch back to a commit it already had (a resume after a
 * crash between an attempt's commit and the state save). Only ever called on
 * the run's worktree, never the person's checkout.
 */
export async function resetRunBranch(wt: string, sha: string): Promise<void> {
  await git(wt, ['merge-base', '--is-ancestor', sha, 'HEAD'])
  await git(wt, ['reset', '--hard', sha])
}

/**
 * Puts the run's commits after `after` on top of `onto`, lets `use` send them (HEAD is the newest; the map
 * leads from each commit to its copy, newest first), and puts the worktree back as it was. The run branch
 * never moves, so a resume finds its commit. Only ever in the run's own worktree.
 */
export async function replayOnto<T>(wt: string | null, branch: string, after: string, onto: string, use: (moved: ReadonlyMap<string, string>) => Promise<T>): Promise<T> {
  const kept = `They are still on the branch ${branch}.`
  // A leftover folder has no .git of its own: git would work in the person's checkout around it.
  if (!wt || !existsSync(join(wt, '.git')) || (await git(wt, ['rev-parse', '--abbrev-ref', 'HEAD'])) !== branch) {
    throw new Error(`The folder of this run is gone or was changed, so its newer changes cannot be sent. ${kept}`)
  }
  const commits = async (range: string) =>
    (await git(wt, ['log', '--format=%H %at %s', range])).split('\n').filter(Boolean).map((l) => ({ sha: l.slice(0, l.indexOf(' ')), key: l.slice(l.indexOf(' ') + 1) }))
  const before = new Map((await commits(`${after}..${branch}`)).map((c) => [c.key, c.sha]))
  // What a dev server left in tracked files, as a loose commit: the person's list of stashes stays as it is.
  const unsaved = await git(wt, [...AS_RUN, 'stash', 'create'])
  try {
    if (unsaved) await git(wt, ['reset', '--hard', '--quiet'])
    try {
      // ^0: the commit, not the branch, so the branch stays; updateRefs would move it all the same.
      await git(wt, [...AS_RUN, '-c', 'rebase.updateRefs=false', 'rebase', '--no-verify', '--onto', onto, after, `${branch}^0`])
    } catch (err) {
      const files = (await git(wt, ['-c', 'core.quotepath=false', 'diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean)
      await git(wt, ['rebase', '--abort']).catch(() => undefined)
      if (files.length === 0) throw err
      throw new Error(`The newer changes do not fit on the newest version of your app: ${files.slice(0, 5).join(', ')} changed there too. Nothing was sent. ${kept}`)
    }
    return await use(new Map((await commits(`${onto}..HEAD`)).map((c) => [before.get(c.key) ?? c.sha, c.sha])))
  } finally {
    await git(wt, ['checkout', '--quiet', '--force', branch])
    if (unsaved) await git(wt, ['stash', 'apply', '--index', '--quiet', unsaved])
  }
}

/** Pure: a path as a gitignore pattern that matches only itself (`app/[id]/x.ts`). */
const asPattern = (path: string) => `/${path.replace(/[\\*?[\]!# ]/g, '\\$&')}`

/**
 * Throw away the agent's edits, staged ones and its own commits too; keeps the
 * scratch dir, ignored files (.env) and the untracked files that were there
 * before it started (`mark`).
 */
export async function revertAll(wt: string, mark?: TreeMark): Promise<void> {
  await git(wt, ['reset', '--hard', '--quiet', mark?.head ?? 'HEAD'])
  const keep = [...(mark?.files.keys() ?? [])].slice(0, 200).flatMap((f) => ['-e', asPattern(f)])
  const clean = () => git(wt, ['clean', '-fd', '-e', SCRATCH_DIR, ...keep])
  // On Windows a dev server can hold a file for a moment after it changed.
  await clean().catch(async () => {
    await new Promise((r) => setTimeout(r, 1000))
    await clean()
  })
}

/** Null also when there is nothing to install. An app without a lockfile gets none from us: it would end up in the first commit. */
export function detectInstallCommand(dir: string): string | null {
  if (existsSync(join(dir, 'pnpm-lock.yaml'))) return 'pnpm install --frozen-lockfile --prefer-offline'
  if (existsSync(join(dir, 'bun.lockb')) || existsSync(join(dir, 'bun.lock'))) return 'bun install --frozen-lockfile'
  if (existsSync(join(dir, 'yarn.lock'))) return 'yarn install --frozen-lockfile'
  if (existsSync(join(dir, 'package-lock.json'))) return 'npm ci'
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>
    const some = (v: unknown) => typeof v === 'object' && v !== null && Object.keys(v).length > 0
    if (some(pkg.dependencies) || some(pkg.devDependencies)) return 'npm install --no-package-lock --no-audit --no-fund'
  } catch {
    // No package.json, or one npm could not read either.
  }
  return null
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

export interface DevServer {
  url: string
  /** False once its process ended (an edit can crash it). */
  alive(): boolean
  /** Its last output, from the first error on: why it stopped or fails. */
  tail(): string
  stop(): void
}

const stripAnsi = (l: string) => l.replace(/\u001b\[[0-9;]*m/g, '')

/**
 * Pure: the local address a dev server prints ("Local: http://localhost:5173/"),
 * when its port is not `port`; null otherwise.
 * @internal Exported for tests only.
 */
export function printedAddress(lines: readonly string[], port: number): string | null {
  for (const line of lines) {
    const m = stripAnsi(line).match(/\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b/i)
    if (m && Number(m[1]) !== port) return `${m[0].startsWith('https') ? 'https' : 'http'}://localhost:${m[1]}`
  }
  return null
}

/** One request may take this long: a page's first compile, not a server that never answers. */
const ANSWER_MS = 90_000
/** How long its own address goes unanswered before the one it printed is tried; longer when the command names {port} (`npm run dev --port 1` without `--` loses it). */
const OTHER_PORT_AFTER_MS = { noPort: 4000, port: 15_000 }

/**
 * Start `command` in the worktree. `{port}` in the command and the PORT env
 * var both carry the chosen port; resolves once `url` answers. A command that
 * takes no port (plain `vite`) is followed to the address it prints.
 */
export async function startDevServer(
  wt: string,
  command: string,
  opts: { port?: number; path?: string; timeoutMs?: number; onLine?: (l: string) => void; signal?: AbortSignal; otherPortAfterMs?: number } = {},
): Promise<DevServer> {
  const port = opts.port ?? (await freePort())
  const cmd = command.replace(/\{port\}/g, String(port))
  // Keep the last lines, so a failure says why instead of only "no answer".
  const recent: string[] = []
  const server = start(cmd, {
    cwd: wt,
    env: { ...appEnv(), PORT: String(port) },
    onLine: (l) => {
      recent.push(l)
      if (recent.length > 40) recent.shift()
      opts.onLine?.(l)
    },
  })
  let url = `http://localhost:${port}`
  const startedAt = Date.now()
  const otherAfter = opts.otherPortAfterMs ?? (command.includes('{port}') ? OTHER_PORT_AFTER_MS.port : OTHER_PORT_AFTER_MS.noPort)
  const timeoutMs = opts.timeoutMs ?? 180_000
  const deadline = Date.now() + timeoutMs
  const tail = () => {
    // The first error line and what follows is usually the cause; ANSI colours dropped.
    const lines = recent.map(stripAnsi)
    const at = lines.findIndex((l) => /error|⨯|failed|cannot|can't/i.test(l))
    return (at >= 0 ? lines.slice(at, at + 12) : lines.slice(-12)).join('\n')
  }
  const ask = (base: string) => {
    const limits = [AbortSignal.timeout(Math.max(1, Math.min(ANSWER_MS, deadline - Date.now()))), ...(opts.signal ? [opts.signal] : [])]
    return fetch(new URL(opts.path ?? '/', base), { redirect: 'manual', signal: AbortSignal.any(limits) }).then(
      (r) => {
        void r.body?.cancel().catch(() => undefined)
        return { status: r.status, page: r.status < 400 && (r.status >= 300 || /text\/html/i.test(r.headers.get('content-type') ?? '')) }
      },
      (err: Error) => {
        if (err.name === 'TimeoutError') hung = true
        return null
      },
    )
  }
  let lastStatus: number | null = null
  let hung = false
  while (Date.now() < deadline) {
    if (opts.signal?.aborted) {
      server.stop()
      throw new Error('Stopped.')
    }
    if (!server.alive()) throw new Error(`Dev server exited with code ${server.child.exitCode}: ${cmd}${printed(tail())}`)
    lastStatus = (await ask(url))?.status ?? lastStatus
    if (lastStatus === null && Date.now() - startedAt > otherAfter) {
      const other = printedAddress(recent, port)
      const answer = other ? await ask(other) : null
      // Only a page: an API beside the app prints its address too.
      if (other && answer?.page) {
        opts.onLine?.(`It did not take port ${port} and answers on ${other}, so the run uses that. Put {port} in the dev command to choose the port.`)
        url = other
        lastStatus = answer.status
      }
    }
    if (lastStatus !== null && lastStatus < 500) return { url, alive: server.alive, tail, stop: server.stop }
    await new Promise((r) => setTimeout(r, 300))
  }
  server.stop()
  const why = lastStatus !== null
    ? `answered HTTP ${lastStatus} on ${url}${opts.path ?? '/'}`
    : hung
      ? `took the request for ${url}${opts.path ?? '/'} but never answered it`
      : `did not answer on ${url}`
  const hint = lastStatus === null && !hung && !command.includes('{port}') ? '\nThe command has no {port}, so it may listen on another port. Add it the way your dev server takes one, for example `vite --port {port}`.' : ''
  throw new Error(`The dev server ${why} for ${Math.round(timeoutMs / 1000)}s: ${cmd}${hint}${printed(tail())}`)
}
