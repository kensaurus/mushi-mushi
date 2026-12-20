/**
 * FILE: packages/cli/src/commands/work-push.ts
 * PURPOSE: How a local run's commit leaves the machine (ADR 0087).
 *
 *          Once an agent has touched a worktree, nothing Mushi runs with the
 *          machine's git or GitHub credentials reads that worktree, its
 *          `.git` link or the repo's hooks:
 *
 *            1. the repo's pre-push hook runs like every other piece of repo
 *               code, in the sandbox with no credentials (`git hook run`, fed
 *               the same lines git would give it);
 *            2. the host takes the commit into a bare mirror Mushi owns
 *               (takeCommit, run-store.ts), checks its parents are the ones
 *               the run started from, and
 *            3. pushes it from there: the rest of the mirror's objects come
 *               from the worker clone (alternates), its config is written by Mushi
 *               (no hooks, no fsmonitor), so the credential exists only for
 *               the network transfer and no repo script ever runs beside it.
 *
 *          The hooks are never skipped: they run, in the sandbox, before the
 *          transfer, and a refusal stops the push as before.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { MushiCliError } from '../errors.js'
import { stripUserinfo, type RunFn } from '../worker/sandbox.js'

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const PUSH_TIMEOUT_MS = 10 * 60_000
/** The repo's own pre-push hook (type check, tests) gets as long as it did inside `git push`. */
const HOOK_TIMEOUT_MS = 25 * 60_000

function tail(r: { stdout: string; stderr: string }, max = 600): string {
  const t = `${r.stdout}\n${r.stderr}`.replace(/\u001b\[[0-9;]*m/g, '').trim()
  return t.length > max ? `[…] ${t.slice(-max)}` : t
}

/** Config text for git: values quoted, backslashes kept (Windows paths). */
function q(v: string): string {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** @internal Exported for tests. The mirror's whole config: Mushi's, never the clone's. */
function mirrorConfig(o: { noHooksDir: string; objectFormat: string | null; partial: boolean }): string {
  const sha256 = o.objectFormat === 'sha256'
  return [
    '[core]',
    `\trepositoryformatversion = ${sha256 || o.partial ? 1 : 0}`,
    '\tbare = true',
    `\thooksPath = ${q(o.noHooksDir)}`,
    '\tfsmonitor = false',
    ...(sha256 || o.partial ? ['[extensions]'] : []),
    ...(sha256 ? ['\tobjectformat = sha256'] : []),
    // A clone made without every file's content: what it left out on purpose is not missing.
    ...(o.partial ? ['\tpartialclone = origin', '[remote "origin"]', '\tpromisor = true'] : []),
    '',
  ].join('\n')
}

/**
 * The bare mirror a run's commit is pushed from: `~/.cache/mushi/push/…`. It
 * reads the worker clone's objects (`source`, run-store.ts) through
 * alternates and holds what takeCommit brought in. Its config is rewritten on
 * every call.
 */
export async function ensureMirror(o: { source: string; noHooksDir: string; run: RunFn; root?: string }): Promise<string> {
  const id = createHash('sha256').update(o.source).digest('hex').slice(0, 10)
  const dir = join(o.root ?? join(homedir(), '.cache', 'mushi', 'push'), `${basename(o.source, '.git').replace(/[^\w.-]/g, '_')}-${id}.git`)
  if (!existsSync(join(dir, 'objects'))) {
    mkdirSync(dir, { recursive: true })
    const init = await o.run('git', ['-c', `core.hooksPath=${o.noHooksDir}`, 'init', '--bare', '--quiet', dir], { timeoutMs: 60_000, env: hostGitEnvNoCreds() })
    if (init.code !== 0) throw new MushiCliError('E_INTERNAL', `git init of the push mirror failed: ${tail(init, 300)}`)
  }
  const setting = async (key: string) => {
    const r = await o.run('git', ['config', '--get', key], { cwd: o.source, timeoutMs: 30_000, env: hostGitEnvNoCreds() })
    return r.code === 0 ? r.stdout.trim() || null : null
  }
  writeFileSync(join(dir, 'config'), mirrorConfig({ noHooksDir: o.noHooksDir, objectFormat: await setting('extensions.objectformat'), partial: (await setting('extensions.partialclone')) !== null }))
  mkdirSync(join(dir, 'objects', 'info'), { recursive: true })
  // What runs brought in and was pushed is tidied away here, in the foreground (hostGitRun).
  await o.run('git', ['-c', `core.hooksPath=${o.noHooksDir}`, '-c', 'gc.autoDetach=false', '-c', 'gc.pruneExpire=2.weeks.ago', '--git-dir', dir, 'gc', '--auto', '--quiet'], { timeoutMs: 10 * 60_000, env: hostGitEnvNoCreds() })
  writeFileSync(join(dir, 'objects', 'info', 'alternates'), `${join(o.source, 'objects').replace(/\\/g, '/')}\n`)
  return dir
}

/** owner/name of a GitHub remote address (https or ssh, with or without a user in it), or null. */
export function githubRepo(url: string): string | null {
  const m = stripUserinfo(url.trim()).match(/github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/)
  return m ? `${m[1]}/${m[2]}` : null
}

/** Host git without credentials: what reads the mirror. */
export function hostGitEnvNoCreds(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  for (const k of Object.keys(env)) if (/^(?:GH_|GITHUB_|MUSHI_|CURSOR_API_KEY(?:_[A-Z0-9_]+)?$|SSH_AUTH_SOCK$|GIT_ASKPASS$)/i.test(k)) delete env[k]
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '' }
}

/** Read the mirror: object ids only, no credentials. */
async function mirrorGit(mirror: string, args: string[], run: RunFn): Promise<string> {
  const r = await run('git', ['--git-dir', mirror, ...args], { timeoutMs: 60_000, env: hostGitEnvNoCreds() })
  if (r.code !== 0) throw new MushiCliError('E_INTERNAL', `git ${args[0]} on the push mirror failed: ${tail(r, 300)}`)
  return r.stdout.trim()
}

/**
 * The commit the sandbox made is a commit whose parents are exactly the
 * ones the run started from (one for a fix or a review round; the PR head
 * and the base for a merge). Anything else is refused before a push.
 */
export async function verifyCommit(mirror: string, sha: string, parents: readonly string[], run: RunFn): Promise<void> {
  if (!SHA_RE.test(sha)) throw new MushiCliError('E_INTERNAL', `the worktree's HEAD is not a commit id (${sha.slice(0, 80)})`)
  if ((await mirrorGit(mirror, ['cat-file', '-t', sha], run)) !== 'commit') throw new MushiCliError('E_INTERNAL', `${sha.slice(0, 9)} is not a commit`)
  const got = (await mirrorGit(mirror, ['rev-list', '--parents', '-n', '1', sha], run)).split(' ').slice(1)
  if (got.length !== parents.length || got.some((p, i) => p !== parents[i])) {
    throw new MushiCliError('E_INTERNAL', `the commit's parents are ${got.map((p) => p.slice(0, 9)).join(', ') || 'none'}, not ${parents.map((p) => p.slice(0, 9)).join(', ')}: the run rewrote history, so nothing is pushed`)
  }
}

/** `git diff --numstat` between two commits, read from the mirror. */
export function mirrorNumstat(mirror: string, from: string, to: string, run: RunFn): Promise<string> {
  return mirrorGit(mirror, ['diff', '--numstat', '--no-renames', from, to], run)
}

/** @internal Exported for tests. The lines git feeds a pre-push hook on stdin. */
export function prePushLines(o: { localRef: string; sha: string; remoteRef: string; remoteSha: string | null }): string {
  const zero = '0'.repeat(o.sha.length)
  return `${o.localRef} ${o.sha} ${o.remoteRef} ${o.remoteSha ?? zero}\n`
}

/** @internal Exported for tests. A failed pre-push hook, worded so isHookRejection (work.ts) knows it. */
function prePushFailure(detail: string): MushiCliError {
  return new MushiCliError('E_INTERNAL', `git push failed: the repo's pre-push hook refused the change: ${detail}`)
}

/**
 * Run the repo's pre-push hook in the sandbox (`box`), as `git push` would:
 * remote name and address as arguments, the ref lines on stdin. A hook that
 * fails once runs once more (a test that timed out under load, 2026-10-28);
 * a second failure is the change's. No hook: nothing runs.
 */
export async function runPrePushHook(
  box: RunFn,
  o: { wt: string; store: string; url: string; lines: string; log: (line: string) => void; detail?: (r: { stdout: string; stderr: string }) => string | null },
): Promise<void> {
  const stdinFile = join(o.store, 'MUSHI_PRE_PUSH')
  // A fresh file, never through a link the sandbox may have left at that name.
  rmSync(stdinFile, { force: true })
  writeFileSync(stdinFile, o.lines, { flag: 'wx' })
  const args = ['hook', 'run', '--ignore-missing', `--to-stdin=${stdinFile}`, 'pre-push', '--', 'origin', o.url]
  const once = () => box('git', args, { cwd: o.wt, timeoutMs: HOOK_TIMEOUT_MS })
  let r = await once()
  if (r.code !== 0 && /usage: git hook|is not a git command|unknown option.*to-stdin/i.test(`${r.stderr}${r.stdout}`)) {
    throw new MushiCliError('E_INTERNAL', 'git is too old to run the pre-push hook on its own (git hook run --to-stdin needs git 2.41 or newer); update git on this machine')
  }
  if (r.timedOut) throw new MushiCliError('E_INTERNAL', `git push timed out after ${HOOK_TIMEOUT_MS / 60_000} min (the repo's pre-push hook did not finish); stopped it`)
  if (r.code !== 0) {
    o.log(`  push: the pre-push hook failed (${(o.detail?.(r) ?? tail(r, 200)).slice(0, 200)}); running it once more on the same commit`)
    r = await once()
    if (r.timedOut) throw new MushiCliError('E_INTERNAL', `git push timed out after ${HOOK_TIMEOUT_MS / 60_000} min (the repo's pre-push hook did not finish); stopped it`)
    if (r.code !== 0) throw prePushFailure(o.detail?.(r) ?? tail(r))
    o.log('  push: the hook passed the second time, so the first failure was this machine, not the change')
  }
}

/**
 * Push one commit id to one branch from the mirror, with the machine's git
 * credentials and no hooks (they ran in the sandbox). Not forced: a branch
 * that moved is refused by the remote, as before.
 */
export async function pushFromMirror(o: { mirror: string; url: string; sha: string; ref: string; noHooksDir: string; run: RunFn; base?: NodeJS.ProcessEnv }): Promise<void> {
  if (!SHA_RE.test(o.sha)) throw new MushiCliError('E_INTERNAL', `not a commit id: ${o.sha.slice(0, 80)}`)
  if (!/^refs\/heads\/(?!-)[A-Za-z0-9._\/-]{1,200}$/.test(o.ref)) throw new MushiCliError('E_INTERNAL', `not a branch ref: ${o.ref.slice(0, 80)}`)
  const r = await o.run('git', ['-c', `core.hooksPath=${o.noHooksDir}`, '-c', 'core.fsmonitor=false', '--git-dir', o.mirror, 'push', '--quiet', o.url, `${o.sha}:${o.ref}`], {
    timeoutMs: PUSH_TIMEOUT_MS,
    env: { ...(o.base ?? process.env), GIT_TERMINAL_PROMPT: '0' },
  })
  if (r.timedOut) throw new MushiCliError('E_INTERNAL', `git push timed out after ${PUSH_TIMEOUT_MS / 60_000} min; stopped it`)
  if (r.code !== 0) throw new MushiCliError('E_INTERNAL', `git push failed: ${tail(r)}`)
}
