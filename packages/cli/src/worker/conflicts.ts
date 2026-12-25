/**
 * FILE: packages/cli/src/worker/conflicts.ts
 * PURPOSE: A local worker lane in `conflicts` mode (ADR 0049, amends ADR 0032,
 *          under ADR 0041's cap of 2 conflict agents per PR): resolve one
 *          merge-queue conflict on this machine. It replaces conflict-loop.sh
 *          (2026-10-27), which ran for a day in WSL.
 *
 *            1. The claim names a PR of the lane's own repository and the head
 *               Mushi saw. The clone's origin must be that repository, the PR
 *               must still be at that head, open, and from the same repository.
 *            2. Merge the base branch into that head in a worktree of Mushi's
 *               own cache (`--no-commit`). A clean merge needs no agent.
 *            3. The agent may edit only the files git stopped on. It runs in
 *               the sandbox (worker/sandbox.ts, ADR 0087), and so does every
 *               git command in the worktree, the install and the hooks.
 *            4. Refused when a conflict marker remains, when any other file
 *               changed (in the working tree or the index), when the merge is
 *               no longer in progress, or when HEAD moved.
 *            5. Commit with the hooks, check (from Mushi's own mirror) the
 *               commit is a plain two-parent merge of the head and the base,
 *               and push it fast-forward only, right after checking the branch
 *               is still at the head Mushi saw.
 *
 *          The server re-queues the AI review of the new head and moves the
 *          queue row on (POST /v1/worker/claims/:id/done).
 */

import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { blockedNote, commitIdentity, commitWithHooks, failureTail, git, hostGitRun, installDeps, pushChecked, runProc, stoppable, type WorkStage, classifyFailure } from '../commands/work.js'
import { agentRun, agentSpec, type LocalAgent } from '../commands/work-agents.js'
import { ensureMirror, verifyCommit } from '../commands/work-push.js'
import { agentAuthorArg } from '../commands/agent-identity.js'
import type { ConflictTarget } from './protocol.js'
import { dropRun, forgetCommit, openRun, runSource, sealRun, takeCommit } from './run-store.js'
import { emptyDir, type BoxTarget, type RunFn, type Sandbox } from './sandbox.js'

const CONFLICT_AGENT_TIMEOUT_MS = 20 * 60_000

interface ConflictOutcome {
  result: 'pushed' | 'refused' | 'skipped' | 'timeout' | 'stopped' | 'failed'
  failureKind?: 'infra' | 'code'
  detail: string
  headAfter?: string
}

// ── Pure checks (exported for tests) ────────────────────────────────────────

/** owner/name of a GitHub remote URL (https or ssh), lower case; null for anything else. */
export function repoOfRemote(url: string): string | null {
  const m = url.trim().match(/github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/)
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null
}

/** One `git ls-files -s` entry: path → staged blobs by stage (0 = merged, 1-3 = a conflict). */
type IndexEntries = Map<string, Map<number, string>>

/** @internal Exported for tests only. Parse `git ls-files -s -z` output. */
export function parseLsFiles(out: string): IndexEntries {
  const entries: IndexEntries = new Map()
  for (const rec of out.split('\0')) {
    const m = rec.match(/^(\d{6}) ([0-9a-f]{40,64}) ([0-3])\t(.+)$/s)
    if (!m) continue
    const path = m[4]!
    const stages = entries.get(path) ?? new Map<number, string>()
    stages.set(Number(m[3]), `${m[1]} ${m[2]}`)
    entries.set(path, stages)
  }
  return entries
}

/** @internal Exported for tests only. The paths git stopped on: entries with a stage above 0. */
export function conflictedPaths(entries: IndexEntries): string[] {
  return [...entries].filter(([, stages]) => [...stages.keys()].some((s) => s > 0)).map(([p]) => p).sort()
}

/** @internal Exported for tests only. Conflict-marker lines (a git conflict's `<<<<<<< `, `=======`, `>>>>>>> `) in a file's text. */
export function markerLines(text: string): number[] {
  const out: number[] = []
  text.split('\n').forEach((line, i) => {
    if (/^(?:<{7}|>{7})(?: |$)/.test(line) || /^={7}$/.test(line.replace(/\r$/, ''))) out.push(i + 1)
  })
  return out
}

/**
 * @internal Exported for tests only. Every path the agent changed that it was
 * not allowed to: a merged (stage 0) index entry whose blob or mode is not the
 * one git merged, an index path that was not there, a path git merged that is
 * gone, and any loose path (a worktree edit not in the index, an untracked
 * file) that is not a conflicted one. Conflicted paths may change, or be
 * deleted. Not `git status`: during a merge it lists every file the base
 * brought in, which the agent never touched.
 */
export function outsideChanges(input: { before: IndexEntries; after: IndexEntries; conflicted: readonly string[]; loosePaths: readonly string[] }): string[] {
  const allowed = new Set(input.conflicted)
  const bad = new Set<string>()
  for (const [path, stages] of input.before) {
    if (allowed.has(path)) continue
    const now = input.after.get(path)
    if (!now || now.get(0) !== stages.get(0) || now.size !== 1) bad.add(path)
  }
  for (const path of input.after.keys()) if (!allowed.has(path) && !input.before.has(path)) bad.add(path)
  for (const path of input.loosePaths) if (!allowed.has(path)) bad.add(path)
  return [...bad].sort()
}

/** @internal Exported for tests only. NUL-separated paths (`-z` output). */
export function nulPaths(out: string): string[] {
  return out.split('\0').map((p) => p.replace(/^\n+|\n+$/g, '')).filter(Boolean)
}

/** Worktree edits the index does not have, and untracked files git does not ignore (read in the sandbox: `box`). */
async function loosePaths(wt: string, box: RunFn): Promise<string[]> {
  const [edited, untracked] = await Promise.all([
    box('git', ['diff', '--name-only', '-z'], { cwd: wt }),
    box('git', ['ls-files', '--others', '--exclude-standard', '-z'], { cwd: wt }),
  ])
  if (edited.code !== 0 || untracked.code !== 0) throw new Error(`git could not list the worktree's changes: ${failureTail(edited.code !== 0 ? edited : untracked, 200)}`)
  return [...nulPaths(edited.stdout), ...nulPaths(untracked.stdout)]
}

/** The largest conflicted file (a lockfile, usually) whose markers are looked for; a bigger one is refused. */
const MAX_RESOLVED_BYTES = 50_000_000

/**
 * @internal Exported for tests only. The files whose staged text still holds a
 * conflict marker. Read from the index with git in the sandbox: that is what
 * the commit will hold, and a path the agent left in the worktree may be a
 * link to somewhere else. A deleted file has no staged text and passes.
 */
export async function stagedWithMarkers(wt: string, files: readonly string[], box: RunFn): Promise<string[]> {
  const staged = parseLsFiles(await git(wt, ['--literal-pathspecs', 'ls-files', '-s', '-z', '--', ...files], box))
  const marked: string[] = []
  for (const f of files) {
    const blob = staged.get(f)?.get(0)?.split(' ')[1]
    if (!blob) continue
    const r = await box('git', ['cat-file', 'blob', blob], { cwd: wt, timeoutMs: 60_000, maxBytes: MAX_RESOLVED_BYTES })
    if (r.code !== 0 || r.timedOut || r.stdout.length >= MAX_RESOLVED_BYTES) throw new Error(`git could not read the resolved ${f}: ${failureTail(r, 200) || 'it is too big'}`)
    if (markerLines(r.stdout).length > 0) marked.push(f)
  }
  return marked
}

/** @internal Exported for tests only. The agent's task: these files only, both intents kept, no git commands. */
export function conflictPromptLocal(t: { repo: string; prNumber: number; base: string; files: readonly string[] }): string {
  return [
    `This worktree is in the middle of 'git merge origin/${t.base}' into the branch of pull request #${t.prNumber} (${t.repo}). Git stopped on conflicts in these files:`,
    ...t.files.map((f) => `- ${f}`),
    '',
    `Resolve every conflict in those files only. Keep what the pull request changes AND what ${t.base} changed since; where they touch the same lines, combine them so both intents hold. Remove every conflict marker.`,
    `If a lockfile is conflicted, take ${t.base}'s version and regenerate only the lockfile with the repo's package manager (no upgrades).`,
    'Do not edit, create or delete any other file. Do not run git commit, git merge, git checkout, git reset, git stash or git add. The worker checks every file afterwards and refuses the whole result if anything else changed.',
    'When done, reply with one line per file saying what you kept.',
  ].join('\n')
}

// ── The run ─────────────────────────────────────────────────────────────────

interface ConflictRunOptions {
  repoDir: string
  /** The local agent (worker.json `agent`); default cursor. */
  agent?: LocalAgent
  model?: string
  log: (line: string) => void
  signal?: AbortSignal
  /** Where the agent and the worktree's code run (ADR 0087). */
  sandbox: Sandbox
}

/** Resolve one claimed conflict. Never throws: every end is an outcome the daemon reports. */
export async function resolveConflict(t: ConflictTarget, o: ConflictRunOptions): Promise<ConflictOutcome> {
  let stage: WorkStage = 'prepare'
  const root = join(homedir(), '.cache', 'mushi', 'conflicts', basename(o.repoDir))
  const wt = join(root, `pr-${t.prNumber}`)
  let keep = false
  let target: BoxTarget | null = null
  try {
    const origin = await git(o.repoDir, ['remote', 'get-url', 'origin'])
    if (repoOfRemote(origin) !== t.repo.toLowerCase()) {
      return { result: 'skipped', detail: `this lane's clone is ${repoOfRemote(origin) ?? 'not a GitHub clone'}, not ${t.repo}` }
    }
    const view = await runProc('gh', ['pr', 'view', String(t.prNumber), '-R', t.repo, '--json', 'state,headRefName,headRefOid,baseRefName,isCrossRepository'], { timeoutMs: 60_000 })
    if (view.code !== 0) return { result: 'failed', failureKind: 'infra', detail: `gh pr view failed: ${failureTail(view, 200)}` }
    const pr = JSON.parse(view.stdout) as { state: string; headRefName: string; headRefOid: string; baseRefName: string; isCrossRepository: boolean }
    if (pr.state !== 'OPEN') return { result: 'skipped', detail: `the pull request is ${pr.state.toLowerCase()}` }
    if (pr.isCrossRepository) return { result: 'skipped', detail: 'the pull request comes from a fork; Mushi never pushes to one' }
    if (pr.headRefName !== t.headRef) return { result: 'skipped', detail: `the pull request's branch is ${pr.headRefName}, not ${t.headRef}` }
    if (pr.headRefOid !== t.headSha) return { result: 'skipped', detail: `the branch moved to ${pr.headRefOid.slice(0, 7)} after Mushi saw ${t.headSha.slice(0, 7)}` }
    if (!/^[A-Za-z0-9._/-]{1,200}$/.test(pr.baseRefName) || pr.baseRefName.startsWith('-')) return { result: 'skipped', detail: 'the base branch name is not a plain branch name' }
    const base = pr.baseRefName

    const source = await runSource(o.repoDir, o.log)
    await git(source, ['fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`, t.headSha])
    const baseSha = await git(source, ['rev-parse', `refs/remotes/origin/${base}`])
    // A checkout with its own git folder; from here its code runs in the sandbox: the install, git, the agent, the hooks (ADR 0087).
    target = await openRun({ source, repoDir: o.repoDir, wt, sha: t.headSha, base, identity: await commitIdentity(o.repoDir), fullConfig: o.sandbox.state === 'off' })
    const box = o.sandbox.repo(target)
    // The commit hooks (lint, types, tests) need the dependencies.
    const live = stoppable(box, o.signal)
    await installDeps(wt, o.log, live)

    stage = 'agent'
    const merge = await box('git', ['merge', '--no-ff', '--no-commit', `refs/remotes/origin/${base}`], { cwd: wt, timeoutMs: 5 * 60_000 })
    const before = parseLsFiles(await git(wt, ['ls-files', '-s', '-z'], box))
    const files = conflictedPaths(before)
    if (merge.code !== 0 && files.length === 0) {
      return { result: 'failed', failureKind: 'code', detail: `git merge stopped without a conflicted file: ${failureTail(merge, 200)}` }
    }
    const mergeHead = () => box('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: wt })
    if ((await mergeHead()).code !== 0) return { result: 'skipped', detail: `the PR already contains ${base}; nothing to merge` }

    let agentNote = 'merged cleanly; no agent was needed'
    if (files.length) {
      // What the dependency install or the merge left loose is not the agent's doing.
      const conflictedSet = new Set(files)
      const looseBefore = new Set((await loosePaths(wt, box)).filter((p) => !conflictedSet.has(p)))
      o.log(`  conflicts in ${files.length} file(s): ${files.slice(0, 6).join(', ')}${files.length > 6 ? ', …' : ''}`)
      const agent = o.agent ?? 'cursor'
      const inv = agentRun(agent, { mode: 'edit', workspace: wt, model: o.model, prompt: conflictPromptLocal({ repo: t.repo, prNumber: t.prNumber, base, files }) })
      const blockedBefore = o.sandbox.refusedCount()
      const run = await o.sandbox.agent(agent, target)(inv.cmd, inv.args, { cwd: wt, timeoutMs: CONFLICT_AGENT_TIMEOUT_MS, ...(o.signal ? { signal: o.signal } : {}), ...(inv.input !== undefined ? { input: inv.input } : {}) })
      const blocked = blockedNote(o.sandbox, blockedBefore)
      if (blocked) o.log(`  ${blocked}`)
      if (o.signal?.aborted) {
        keep = true
        return { result: 'stopped', detail: `stopped (lost the lease); the worktree is kept in ${wt}` }
      }
      if (run.timedOut) return { result: 'timeout', failureKind: 'code', detail: `the agent did not finish within ${CONFLICT_AGENT_TIMEOUT_MS / 60_000} min` }
      if (run.code !== 0) return { result: 'failed', failureKind: classifyFailure(failureTail(run, 300), 'agent'), detail: `${agentSpec(agent).bin} exited ${run.code}: ${failureTail(run, 200)}${blocked ? `; ${blocked}` : ''}` }
      agentNote = run.stdout.trim().split('\n').filter((l) => l.trim()).slice(-3).join(' ').slice(0, 300) || 'the agent resolved the conflicts'

      // The rules the result must pass before anything is staged or committed.
      if ((await mergeHead()).code !== 0) return { result: 'refused', detail: 'the merge is no longer in progress (the agent committed, aborted or reset it)' }
      if ((await git(wt, ['rev-parse', 'HEAD'], box)) !== t.headSha) return { result: 'refused', detail: 'HEAD moved during the agent run' }
      await git(wt, ['add', '-A', '--', ...files], box)
      const marked = await stagedWithMarkers(wt, files, box)
      if (marked.length) return { result: 'refused', detail: `conflict markers remain in ${marked.slice(0, 5).join(', ')}` }
      const after = parseLsFiles(await git(wt, ['ls-files', '-s', '-z'], box))
      if (conflictedPaths(after).length) return { result: 'refused', detail: `still unmerged: ${conflictedPaths(after).slice(0, 5).join(', ')}` }
      const changed = outsideChanges({ before, after, conflicted: files, loosePaths: (await loosePaths(wt, box)).filter((p) => !looseBefore.has(p)) })
      if (changed.length) return { result: 'refused', detail: `the agent changed files that had no conflict: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', …' : ''}` }
    }

    stage = 'commit'
    // The merge keeps git's own message; the agent identity is its author (ADR 0093).
    const author = agentAuthorArg(agentSpec(o.agent ?? 'cursor').label)
    await commitWithHooks(wt, ['--no-edit', '--quiet', ...(author ? [author] : [])], o.log, live)
    // The host has only the commit, and checks its parents in Mushi's own mirror.
    const mirror = await ensureMirror({ source, noHooksDir: emptyDir(), run: runProc })
    const sha = await takeCommit({ box, target, mirror, bases: [t.headSha, baseSha] })
    try {
      await verifyCommit(mirror, sha, [t.headSha, baseSha], runProc)
    } catch {
      return { result: 'refused', detail: 'the commit is not a plain merge of the PR head and the base branch' }
    }

    stage = 'push'
    // Pinned to the head Mushi saw: read the remote branch right before a fast-forward-only push.
    const remote = await hostGitRun('git', ['ls-remote', 'origin', `refs/heads/${t.headRef}`], { cwd: source, timeoutMs: 60_000 })
    const remoteSha = remote.stdout.split(/\s/)[0] ?? ''
    if (remote.code !== 0) return { result: 'failed', failureKind: 'infra', detail: `git ls-remote failed: ${failureTail(remote, 200)}` }
    if (remoteSha !== t.headSha) return { result: 'skipped', detail: `the branch moved to ${remoteSha.slice(0, 7) || 'nothing'} while the agent worked; nothing pushed` }
    await pushChecked({ box: live, target, mirror, url: origin, sha, branch: t.headRef, localRef: 'HEAD', remoteSha: t.headSha, log: o.log, run: stoppable(runProc, o.signal) })
    await forgetCommit(mirror, target)
    return { result: 'pushed', headAfter: sha, detail: `merged ${base} (${baseSha.slice(0, 7)}) into the PR and pushed ${sha.slice(0, 7)}: ${agentNote}` }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    keep = stage !== 'prepare'
    if (o.signal?.aborted) return { result: 'stopped', detail: `stopped (lost the lease)${keep ? `; the worktree is kept in ${wt}` : ''}` }
    return { result: 'failed', failureKind: classifyFailure(message, stage), detail: `${message.slice(0, 600)}${keep ? ` (the worktree is kept in ${wt})` : ''}` }
  } finally {
    if (keep && target) await sealRun(target, t.headSha)
    else if (!keep) dropRun(wt)
  }
}
