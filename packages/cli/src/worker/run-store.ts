/**
 * FILE: packages/cli/src/worker/run-store.ts
 * PURPOSE: Each run's own git storage (ADR 0087, amended 2026-12-17).
 *
 *          Code an agent wrote runs git, so it can write whatever git folder
 *          it sees. It therefore never sees one that another run, or host git,
 *          reads afterwards:
 *
 *            - `runSource`: Mushi's own bare clone of the repo, made fresh
 *              from origin. Only host git writes it; a sandbox sees its
 *              objects read-only. The person's clone gives the address, the
 *              settings and the hooks, and nothing else: one that ran agents
 *              before this is not read for objects or refs.
 *            - `openRun`: a checkout of one commit with a git folder next to
 *              it. Objects, refs, logs, index and hooks there are the run's,
 *              and its objects read through to the source (alternates).
 *              Host git never opens that folder.
 *            - `takeCommit`: the one thing that comes back. The sandbox packs
 *              the new commits into a file; host git takes them into the push
 *              mirror, where every object is named by the hash of what it
 *              holds and the whole commit must be there.
 *            - `dropRun`: both folders go. A run that was killed leaves them;
 *              the next run on that path deletes them unread.
 */

import { createHash, randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { MushiCliError } from '../errors.js'
import { failureTail, git, hostGitRun, runProc } from '../commands/work.js'
import { hostGitEnvNoCreds } from '../commands/work-push.js'
import { sanitizedGitConfig, stripUserinfo, type BoxTarget, type RunFn } from './sandbox.js'
import { copyPlainFile } from './worktree-files.js'

/** A first copy of a big repo over a slow line. */
const CLONE_TIMEOUT_MS = 45 * 60_000
const LOCAL_TIMEOUT_MS = 60_000
/** Checking a big repo out, or tidying it. */
const CHECKOUT_TIMEOUT_MS = 10 * 60_000
/** The most new commits may weigh, packed. */
const MAX_BUNDLE_BYTES = 1024 ** 3
const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/** Git wants forward slashes in the files that name other folders, on Windows too. */
const slashes = (p: string) => p.replace(/\\/g, '/')

/** One local git command on the host; its output, or an error that names the step. */
async function local(args: string[], what: string, o: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; run?: RunFn } = {}): Promise<string> {
  const r = await hostGitRun('git', args, { cwd: o.cwd, timeoutMs: o.timeoutMs ?? LOCAL_TIMEOUT_MS, ...(o.env ? { env: o.env } : {}) }, o.run)
  if (r.timedOut) throw new MushiCliError('E_INTERNAL', `git timed out (${what})`)
  if (r.code !== 0) throw new MushiCliError('E_INTERNAL', `${what} failed: ${failureTail(r, 300)}`)
  return r.stdout.trim()
}

const commonDirOf = (repoDir: string, run?: RunFn) => local(['rev-parse', '--path-format=absolute', '--git-common-dir'], `reading the clone ${repoDir}`, { cwd: repoDir, run })

// ── The source ──────────────────────────────────────────────────────────────

/** Copies being made in this process, so two jobs on one repo make one. */
const making = new Map<string, Promise<void>>()

/**
 * The bare clone runs read their objects from: `~/.cache/mushi/clones/…`. Made
 * from origin the first time (said in one line), with the settings of the
 * person's clone (`repoDir`) taken again on every call.
 */
export async function runSource(repoDir: string, log: (line: string) => void, run?: RunFn): Promise<string> {
  const commonDir = await commonDirOf(repoDir, run)
  const url = await local(['remote', 'get-url', 'origin'], `reading the origin of ${repoDir}`, { cwd: repoDir, run })
  const id = createHash('sha256').update(`${commonDir}\0${stripUserinfo(url)}`).digest('hex').slice(0, 10)
  const root = join(homedir(), '.cache', 'mushi', 'clones')
  const dir = join(root, `${basename(repoDir).replace(/[^\w.-]/g, '_')}-${id}.git`)
  if (!existsSync(dir)) {
    const started = making.get(dir) ?? makeSource({ dir, root, repoDir, commonDir, log, run }).finally(() => making.delete(dir))
    making.set(dir, started)
    await started
  } else {
    await writeSourceConfig(dir, commonDir, run)
    await tidySource(dir, run)
  }
  return dir
}

async function makeSource(o: { dir: string; root: string; repoDir: string; commonDir: string; log: (line: string) => void; run?: RunFn }): Promise<void> {
  mkdirSync(o.root, { recursive: true })
  sweepHalfMade(o.root)
  o.log(`  clone: making a fresh copy of ${basename(o.repoDir)} from origin for the worker, once; runs use it instead of ${o.repoDir}`)
  // Made under another name and moved in whole: a copy that stopped half-way is never used.
  const tmp = join(o.root, `.making-${process.pid}-${randomBytes(4).toString('hex')}`)
  try {
    const format = await hostGitRun('git', ['config', '--get', 'extensions.objectformat'], { cwd: o.repoDir, timeoutMs: LOCAL_TIMEOUT_MS }, o.run)
    await local(['init', '--bare', '--quiet', ...(format.code === 0 && format.stdout.trim() === 'sha256' ? ['--object-format=sha256'] : []), tmp], 'making the worker clone', { run: o.run })
    await writeSourceConfig(tmp, o.commonDir, o.run)
    await git(tmp, ['fetch', '--quiet', '--tags', 'origin', '+refs/heads/*:refs/remotes/origin/*'], (cmd, args, opts) => hostGitRun(cmd, args, { ...opts, timeoutMs: CLONE_TIMEOUT_MS }, o.run))
    // Another process may have made it meanwhile; either copy is as good.
    if (!existsSync(o.dir)) renameSync(tmp, o.dir)
  } catch (err) {
    if (!existsSync(o.dir)) throw err
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** Half-made copies of processes that are gone. */
function sweepHalfMade(root: string): void {
  for (const name of readdirSync(root)) {
    const pid = Number(/^\.making-(\d+)-/.exec(name)?.[1])
    if (!pid || pid === process.pid) continue
    try {
      process.kill(pid, 0)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH') rmSync(join(root, name), { recursive: true, force: true })
    }
  }
}

/** The person's clone's own settings (credentials for its remote, filters, line endings), as a bare repo's. */
async function writeSourceConfig(dir: string, commonDir: string, run?: RunFn): Promise<void> {
  const tmp = join(dir, `config.mushi-${randomBytes(4).toString('hex')}`)
  writeFileSync(tmp, readFileSync(join(commonDir, 'config'), 'utf8'), { mode: 0o600 })
  await local(['config', '--file', tmp, 'core.bare', 'true'], "writing the worker clone's settings", { run })
  for (const key of ['core.worktree', 'extensions.worktreeconfig']) await hostGitRun('git', ['config', '--file', tmp, '--unset-all', key], { timeoutMs: LOCAL_TIMEOUT_MS }, run)
  renameSync(tmp, join(dir, 'config'))
}

/**
 * Git's own tidying of the source. Host git runs with it off, because left to
 * itself it goes on in the background after the command that started it; here
 * it runs to its end. It does nothing until there is enough to tidy. Objects
 * a live run still needs are safe: git keeps unreferenced ones for two weeks.
 */
async function tidySource(source: string, run?: RunFn): Promise<void> {
  await hostGitRun('git', ['gc', '--auto', '--quiet'], { cwd: source, timeoutMs: CHECKOUT_TIMEOUT_MS }, run)
}

// ── One run ─────────────────────────────────────────────────────────────────

/** A run's git folder, next to its checkout. */
const storeOf = (wt: string) => `${wt}.git`

/** Delete a run's checkout and git folder, whatever is in them. Nothing in them is read. */
export function dropRun(wt: string): void {
  for (const dir of [wt, storeOf(wt)]) rmSync(dir, { recursive: true, force: true })
}

/**
 * Make a run that is kept for a person safe to look at: its `.git` file names
 * its own git folder again, and no hook the run left there can start when they
 * use git in it.
 */
export function sealRun(t: BoxTarget): void {
  if (!t.git || !t.gitFile) return
  try {
    rmSync(join(t.git.store, 'hooks'), { recursive: true, force: true })
    rmSync(join(t.wt, '.git'), { recursive: true, force: true })
    writeFileSync(join(t.wt, '.git'), t.gitFile, { flag: 'wx' })
  } catch {
    // The folder is gone or not ours to change: nothing to keep safe.
  }
}

interface RunOptions {
  source: string
  /** The person's clone: its hooks, ignore list and settings. */
  repoDir: string
  wt: string
  /** The commit to check out, in the source. */
  sha: string
  /** The branch the run commits on; none for a detached checkout. */
  branch?: string
  /** The repo's default branch, shown to the run as a local branch too. */
  base?: string | null
  /** The commit's author (ensureCommitIdentity), for a run that commits. */
  identity?: { name: string; email: string }
  /**
   * The whole config instead of the short one: with `"sandbox": "off"` the
   * run's git works with the person's own settings, filters included.
   */
  fullConfig?: boolean
  run?: RunFn
}

/** Check `sha` out at `wt` with a git folder of its own, from nothing: what an earlier run left there is deleted first. */
export async function openRun(o: RunOptions): Promise<BoxTarget> {
  if (!SHA_RE.test(o.sha)) throw new MushiCliError('E_INTERNAL', `not a commit id: ${o.sha.slice(0, 80)}`)
  const store = storeOf(o.wt)
  dropRun(o.wt)
  for (const d of ['objects/info', 'objects/pack', 'refs/heads', 'refs/tags', 'refs/remotes/origin', 'info', 'hooks']) mkdirSync(join(store, d), { recursive: true })
  const commonDir = await commonDirOf(o.repoDir, o.run)
  writeFileSync(join(store, 'objects', 'info', 'alternates'), `${slashes(join(o.source, 'objects'))}\n`)

  await writeStoreConfig(store, o)
  if (existsSync(join(commonDir, 'hooks'))) cpSync(join(commonDir, 'hooks'), join(store, 'hooks'), { recursive: true })
  if (existsSync(join(commonDir, 'info', 'exclude'))) cpSync(join(commonDir, 'info', 'exclude'), join(store, 'info', 'exclude'))

  // The remote's branches and tags; not the person's own branches, stash or other runs' refs.
  const refs = await local(['for-each-ref', '--format=%(objectname) %(refname) %(symref)', 'refs/remotes/origin/', 'refs/tags/'], "listing the worker clone's refs", { cwd: o.source, run: o.run })
  const packed = refs.split('\n').map((l) => l.split(' ')).filter(([sha, name, symref]) => sha && name && !symref).map(([sha, name]) => `${sha} ${name}`)
  const baseTip = o.base ? packed.find((l) => l.endsWith(` refs/remotes/origin/${o.base}`))?.split(' ')[0] : undefined
  if (baseTip && o.base !== o.branch) packed.push(`${baseTip} refs/heads/${o.base}`)
  if (baseTip) writeFileSync(join(store, 'refs', 'remotes', 'origin', 'HEAD'), `ref: refs/remotes/origin/${o.base}\n`)
  if (o.branch) packed.push(`${o.sha} refs/heads/${o.branch}`)
  writeFileSync(join(store, 'packed-refs'), packed.length ? `${packed.join('\n')}\n` : '')
  writeFileSync(join(store, 'HEAD'), o.branch ? `ref: refs/heads/${o.branch}\n` : `${o.sha}\n`)

  // The checkout, by host git from the source: no code of the repo runs (no hooks), and only the index is the run's.
  mkdirSync(o.wt, { recursive: true })
  await local(['--git-dir', o.source, '--work-tree', o.wt, 'read-tree', '--reset', '-u', o.sha], `checking out ${o.sha.slice(0, 9)}`, {
    cwd: o.wt,
    env: { ...hostGitEnvNoCreds(), GIT_INDEX_FILE: join(store, 'index') },
    timeoutMs: CHECKOUT_TIMEOUT_MS,
    run: o.run,
  })
  const gitFile = `gitdir: ${slashes(store)}\n`
  writeFileSync(join(o.wt, '.git'), gitFile, { flag: 'wx' })
  return { wt: o.wt, repoDir: o.repoDir, git: { store, objects: join(o.source, 'objects') }, gitFile }
}

/** The config the run's git reads: short (sanitizedGitConfig), or the person's whole one with the sandbox off. */
async function writeStoreConfig(store: string, o: RunOptions): Promise<void> {
  const file = join(store, 'config')
  if (o.fullConfig) {
    writeFileSync(file, readFileSync(join(o.source, 'config'), 'utf8'), { mode: 0o600 })
    await local(['config', '--file', file, 'core.bare', 'false'], "writing the run's settings", { run: o.run })
  } else {
    // Effective settings: the machine's and the clone's. Not through hostGitRun, whose own switches would be in the list.
    const r = await (o.run ?? runProc)('git', ['config', '--null', '--list'], { cwd: o.repoDir, timeoutMs: LOCAL_TIMEOUT_MS, env: { ...process.env, GIT_CONFIG_PARAMETERS: undefined } })
    writeFileSync(file, sanitizedGitConfig(r.code === 0 ? r.stdout : ''))
  }
  if (!o.identity) return
  await local(['config', '--file', file, 'user.name', o.identity.name], "writing the run's settings", { run: o.run })
  await local(['config', '--file', file, 'user.email', o.identity.email], "writing the run's settings", { run: o.run })
}

/**
 * The commit a run made, taken into the push mirror; its id as host git reads
 * it there. The sandbox packs what is new since `bases` into one file. The
 * file is copied as a plain file, and `git fetch` unpacks it: an object is
 * stored under the hash of its content, whatever the run called it, and a
 * commit with anything missing or malformed is refused.
 */
export async function takeCommit(o: { box: RunFn; target: BoxTarget; mirror: string; bases: readonly string[]; run?: RunFn }): Promise<string> {
  if (!o.target.git) throw new MushiCliError('E_INTERNAL', 'the run has no git folder to take a commit from')
  const { store } = o.target.git
  const packed = join(store, 'mushi-new-commits')
  const r = await o.box('git', ['bundle', 'create', '--quiet', packed, 'HEAD', ...o.bases.map((b) => `^${b}`)], { cwd: o.target.wt, timeoutMs: CHECKOUT_TIMEOUT_MS })
  if (r.code !== 0) throw new MushiCliError('E_INTERNAL', `the run's commit could not be packed: ${failureTail(r, 300)}`)
  const incoming = join(dirname(o.mirror), `.incoming-${process.pid}-${randomBytes(4).toString('hex')}`)
  const ref = `refs/mushi/${basename(o.target.wt).replace(/[^\w-]/g, '_')}`
  try {
    if (!copyPlainFile(store, packed, incoming, MAX_BUNDLE_BYTES)) throw new MushiCliError('E_INTERNAL', `the run's packed commit is not a plain file of at most ${MAX_BUNDLE_BYTES / 1024 ** 2} MB`)
    const run = o.run ?? runProc
    const opts = { timeoutMs: CHECKOUT_TIMEOUT_MS, env: hostGitEnvNoCreds() }
    const got = await run(
      'git',
      ['--git-dir', o.mirror, '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'fetch.fsckObjects=true', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', incoming, `+HEAD:${ref}`],
      opts,
    )
    if (got.code !== 0) throw new MushiCliError('E_INTERNAL', `the run's commit is not whole, so it is not used: ${failureTail(got, 300)}`)
    const sha = (await run('git', ['--git-dir', o.mirror, 'rev-parse', '--verify', `${ref}^{commit}`], opts)).stdout.trim()
    if (!SHA_RE.test(sha)) throw new MushiCliError('E_INTERNAL', "the run's commit could not be read from the push mirror")
    return sha
  } finally {
    rmSync(incoming, { force: true })
  }
}
