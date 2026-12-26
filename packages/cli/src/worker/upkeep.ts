/**
 * FILE: packages/cli/src/worker/upkeep.ts
 * PURPOSE: One upkeep job on a worker lane (ADR 0161): the same limits, the same single commit and the same proof
 *          as `mushi upkeep` on a person's machine (upkeep/run.ts), with everything that comes from the
 *          repository or from an agent in the sandbox (ADR 0087).
 *
 *            1. The host reads the job's commit in the worker clone: is the item there, and is it for an agent.
 *            2. A checkout of its own: the install, then Cursor with the fixed text for this item.
 *            3. One commit, made in the sandbox without hooks. The host checks its limits in the push mirror
 *               and only then pushes it to the job's own branch.
 *            4. A new checkout: the finder, the type check and the tests, before and after the change.
 *
 *          The server hears each step over the upkeep routes. A job that ends early goes back with its reason;
 *          one this machine cannot report goes back when its claim ends. A claim that names a commit owes only
 *          step 4: the machine that made the change went away before its proof.
 */

import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ApiResult } from '../cli-shared.js'
import { agentAuthorArg } from '../commands/agent-identity.js'
import { agentRun, agentSpec } from '../commands/work-agents.js'
import { ensureMirror, pushFromMirror, verifyCommit } from '../commands/work-push.js'
import { blockedNote, classifyFailure, commitIdentity, failureTail, git, runProc, stoppable, type WorkStage } from '../commands/work.js'
import { MushiCliError } from '../errors.js'
import { COMMAND_TIMEOUT_MS, MAX_BYTES, passed, tail, type Place } from '../upkeep/find.js'
import type { UpkeepJob } from '../upkeep/job.js'
import { checkCommit } from '../upkeep/repo.js'
import { branchOf, bring, commitMessage, installWords, jobConfigAt, notForAnAgent, proveCommit, taskOf } from '../upkeep/run.js'
import { proofBody, steadily, type GivenCommit } from '../upkeep/server.js'
import { dropRun, forgetCommit, openRun, runSource, takeCommit } from './run-store.js'
import { emptyDir, type RunFn, type Sandbox } from './sandbox.js'
import { readTextInside } from './worktree-files.js'

const AGENT_TIMEOUT_MS = 20 * 60_000
/** What the commit, its checks and the push may take of the hold once the agent is done. */
const SEND_MS = 4 * 60_000
const LEFTOVER_MS = 2 * 24 * 60 * 60_000
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']

export interface UpkeepTarget {
  jobId: string
  number: number
  holdId: string
  heldUntil: string
  job: UpkeepJob
  /** Already on origin and sent: only its proof is owed. */
  commit?: string
}

interface UpkeepOutcome {
  /** `refused`: the change does not pass. `skipped`: the project or this machine was the cause, so nothing is said about the change. */
  result: 'pushed' | 'refused' | 'skipped' | 'no_change' | 'timeout' | 'stopped' | 'failed'
  failureKind?: 'infra' | 'code'
  detail: string
  headAfter?: string
}

interface UpkeepRunOptions {
  call: <T>(path: string, init?: RequestInit) => Promise<ApiResult<T>>
  projectId: string
  repoDir: string
  model?: string
  log: (line: string) => void
  signal?: AbortSignal
  sandbox: Sandbox
}

/** @internal Exported for tests. A checkout whose commands run in the sandbox; its files are read as data, never through a link. */
export function boxPlace(folder: string, box: RunFn): Place {
  const start = (words: readonly string[]) => box(words[0]!, words.slice(1), { cwd: folder, env: { CI: 'true' }, timeoutMs: COMMAND_TIMEOUT_MS, maxBytes: MAX_BYTES })
  return {
    folder,
    // The sandbox passes no MUSHI_ variable on, so extra ones are set inside it.
    run: (command, more) => start(more ? ['env', ...Object.entries(more).map(([k, v]) => `${k}=${v}`), ...command] : command),
    text: (file) => readTextInside(folder, join(folder, file)),
    // Looked up inside: node_modules is written by install scripts, and its folders are often links.
    tool: async (name) => {
      const r = await start(['node', '-e', "const fs = require('fs'), n = process.argv[1], d = 'node_modules/' + n + '/', b = JSON.parse(fs.readFileSync(d + 'package.json', 'utf8')).bin, f = d + (typeof b === 'string' ? b : b[n]); fs.accessSync(f); process.stdout.write(f)", name])
      return passed(r) ? ['node', r.stdout] : null
    },
    // One command, because each one gets an empty /tmp.
    report: async (command, file) => {
      const out = '/tmp/mushi-report'
      const r = await start(['sh', '-c', 'mkdir -p "$1" && f="$1/$2" && shift 2 && "$@" >&2; cat "$f"', 'sh', out, file, ...command(out)])
      return { r, text: passed(r) ? r.stdout : null }
    },
  }
}

/** Do one claimed upkeep job. Never throws: every end is an outcome the daemon reports. */
export async function runUpkeepJob(t: UpkeepTarget, o: UpkeepRunOptions): Promise<UpkeepOutcome> {
  const { job } = t
  let stage: WorkStage = 'prepare'
  /** From then on the change is never given back for a fault of this machine. */
  let sentAlready = t.commit !== undefined
  const root = join(homedir(), '.cache', 'mushi', 'upkeep-runs')
  const wt = join(root, o.projectId, job.id)
  const post = <T>(step: string, body: unknown) => steadily(() => o.call<T>(`/v1/admin/projects/${o.projectId}/upkeep/jobs/${t.jobId}/${step}`, { method: 'POST', body: JSON.stringify(body) }))
  const goBack = async (result: UpkeepOutcome['result'], why: { reason: string; problems: string[]; detail?: string; nothingToDo?: true }): Promise<UpkeepOutcome> => {
    const detail = [...why.problems, why.detail ?? ''].filter(Boolean).join('\n')
    const r = await post('give-back', { holdId: t.holdId, reason: why.reason, detail: detail.slice(0, 20_000), ...(why.nothingToDo ? { nothingToDo: true } : {}) })
    if (!r.ok) o.log(`  upkeep: the server did not take the job back: ${r.error.code} ${r.error.message}`)
    return { result, ...(result === 'failed' ? { failureKind: 'infra' as const } : {}), detail: `${why.reason}: ${detail}`.slice(0, 600) }
  }
  const stopped = (): UpkeepOutcome => ({ result: 'stopped', detail: 'stopped (lost the lease)' })
  try {
    sweepLeftovers(root)
    const url = await git(o.repoDir, ['remote', 'get-url', 'origin'])
    const source = await runSource(o.repoDir, o.log)
    await bring(source, job.start, null)
    // What is measured is the commit that origin has, in a checkout no agent has touched.
    const prove = async (commit: string): Promise<UpkeepOutcome> => {
      stage = 'prepare'
      sentAlready = true
      await bring(source, commit, branchOf(job))
      const proof = await proveCommit(job, commit, {
        repo: source,
        log: o.log,
        open: async () => {
          const clean = await openRun({ source, repoDir: o.repoDir, wt, sha: job.start })
          const run = stoppable(o.sandbox.repo(clean), o.signal)
          return { place: boxPlace(wt, run), to: async (c) => void (await git(wt, [...NO_HOOKS, 'checkout', '--quiet', '--force', '--detach', c], run)) }
        },
      })
      // A command that was stopped looks like a red one.
      if (o.signal?.aborted) return stopped()
      const told = await post<{ state: string }>('prove', proofBody(commit, proof))
      if (!told.ok) return { result: 'failed', failureKind: 'infra', detail: `the server did not take the proof: ${told.error.code} ${told.error.message}` }
      if (proof.outcome === 'given_back') return { result: 'skipped', detail: `The project or this machine stopped the proof, not the change. ${proof.reason}: ${proof.problems.join(' ')}`.slice(0, 600) }
      if (proof.outcome !== 'ok') return { result: 'refused', detail: `${proof.reason}: ${proof.problems.join(' ')}`.slice(0, 600) }
      return { result: 'pushed', headAfter: commit, detail: `job ${t.number} is ${commit.slice(0, 7)}, proven on this machine` }
    }
    if (t.commit) return await prove(t.commit)
    let config: Awaited<ReturnType<typeof jobConfigAt>>
    try {
      config = await jobConfigAt(source, job.start)
    } catch (err) {
      if (!(err instanceof MushiCliError)) throw err
      return await goBack('skipped', { reason: 'no_config', problems: [err.message], ...(err.hint ? { detail: err.hint } : {}) })
    }
    const no = await notForAnAgent(source, job, config)
    if (no) return await goBack('no_change', no)

    // From here the checkout's own code runs, all of it in the sandbox.
    const target = await openRun({ source, repoDir: o.repoDir, wt, sha: job.start, identity: await commitIdentity(o.repoDir) })
    const box = stoppable(o.sandbox.repo(target), o.signal)
    const beforeAgent = () => Date.parse(t.heldUntil) - Date.now() - AGENT_TIMEOUT_MS - SEND_MS
    const install = job.item.kind === 'backlog' ? undefined : installWords(config, wt)
    if (install && beforeAgent() > 0) {
      o.log(`  install: ${install.join(' ')}`)
      const r = await box(install[0]!, install.slice(1), { cwd: wt, env: { CI: 'true' }, timeoutMs: beforeAgent(), maxBytes: MAX_BYTES })
      if (o.signal?.aborted) return stopped()
      if (!passed(r)) return await goBack('skipped', { reason: 'install_failed', problems: ['The install failed, so no agent was started.'], detail: r.timedOut ? 'It left no time for the change.' : tail(r) })
      // What an install writes into the project is not the agent's change.
      await git(wt, [...NO_HOOKS, 'reset', '--quiet', '--hard', job.start], box)
      await git(wt, [...NO_HOOKS, 'clean', '--quiet', '--force', '-d'], box)
    }
    if (beforeAgent() <= 0) return await goBack('failed', { reason: 'worker_failed', problems: [`The job is held until ${t.heldUntil}, which leaves no time for an agent.`] })

    stage = 'agent'
    const inv = agentRun('cursor', { mode: 'edit', workspace: wt, model: o.model, prompt: await taskOf(source, job) })
    const blockedBefore = o.sandbox.refusedCount()
    const run = await o.sandbox.agent('cursor', target)(inv.cmd, inv.args, { cwd: wt, timeoutMs: AGENT_TIMEOUT_MS, ...(o.signal ? { signal: o.signal } : {}), ...(inv.input !== undefined ? { input: inv.input } : {}) })
    const blocked = blockedNote(o.sandbox, blockedBefore)
    if (blocked) o.log(`  ${blocked}`)
    if (o.signal?.aborted) return stopped()
    // These two go back when the claim ends, with the reason that belongs to the outcome.
    if (run.timedOut) return { result: 'timeout', failureKind: 'code', detail: `the agent did not finish within ${AGENT_TIMEOUT_MS / 60_000} min` }
    if (run.code !== 0) return { result: 'failed', failureKind: classifyFailure(failureTail(run, 300), 'agent'), detail: `${agentSpec('cursor').bin} exited ${run.code}: ${failureTail(run, 200)}${blocked ? `; ${blocked}` : ''}` }

    stage = 'commit'
    // Whatever the agent did with git: what counts is how its files differ from the start commit.
    await git(wt, [...NO_HOOKS, 'reset', '--quiet', '--soft', job.start], box)
    await git(wt, [...NO_HOOKS, 'add', '--all'], box)
    if ((await git(wt, ['write-tree'], box)) === (await git(source, ['rev-parse', `${job.start}^{tree}`]))) {
      return await goBack('no_change', { reason: 'agent_changed_nothing', problems: [run.stdout.trim().slice(-1_000) || 'The agent changed nothing and gave no reason.'], nothingToDo: true })
    }
    const author = agentAuthorArg(agentSpec('cursor').label)
    // No hooks: the proof runs the project's checks, before and after the change.
    await git(wt, [...NO_HOOKS, 'commit', '--quiet', '--no-verify', '--no-gpg-sign', '-m', commitMessage(job), ...(author ? [author] : [])], box)
    const mirror = await ensureMirror({ source, noHooksDir: emptyDir(), run: runProc })
    const commit = await takeCommit({ box, target, mirror, bases: [job.start] })
    await verifyCommit(mirror, commit, [job.start], runProc)
    const { problems } = await checkCommit(mirror, job, commit, config)
    if (problems.length > 0) return await goBack('refused', { reason: problems[0]!.code, problems: problems.map((p) => p.text) })
    if (o.signal?.aborted) return stopped()

    stage = 'push'
    await pushFromMirror({ mirror, url, sha: commit, ref: branchOf(job), noHooksDir: emptyDir(), run: stoppable(runProc, o.signal) })
    await forgetCommit(mirror, target)
    const sent = await post<GivenCommit>('send', { holdId: t.holdId, commit })
    if (!sent.ok) return { result: 'failed', failureKind: 'infra', detail: `the server did not take the commit: ${sent.error.code} ${sent.error.message}` }
    if (sent.data.state === 'refused') return { result: 'refused', detail: `${sent.data.reason ?? 'refused'}: ${(sent.data.problems ?? []).join(' ')}`.slice(0, 600) }
    return await prove(commit)
  } catch (err) {
    if (o.signal?.aborted) return stopped()
    const message = err instanceof Error ? err.message : String(err)
    if (stage === 'prepare' && !sentAlready) return await goBack('failed', { reason: 'worker_failed', problems: [message] })
    return { result: 'failed', failureKind: classifyFailure(message, stage), detail: message.slice(0, 600) }
  } finally {
    dropRun(wt)
  }
}

/** Checkouts of runs that were killed: a job's name never comes again, so nobody else would remove them. */
function sweepLeftovers(root: string): void {
  const names = (dir: string) => (existsSync(dir) ? readdirSync(dir) : [])
  for (const dir of names(root).flatMap((app) => names(join(root, app)).map((name) => join(root, app, name)))) {
    try {
      if (Date.now() - statSync(dir).mtimeMs > LEFTOVER_MS) rmSync(dir, { recursive: true, force: true })
    } catch {
      // Another lane removed it just now, or it cannot be removed: no reason to lose a job.
    }
  }
}
