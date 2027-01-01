/**
 * FILE: packages/cli/src/upkeep/server.ts
 * PURPOSE: What upkeep on a machine asks and tells the server (ADR 0161): the list, the job behind a
 *          number, and what `prove` measured.
 *
 *          Taking a job, giving its commit and giving it back are the same three calls the MCP tools
 *          `get_next_upkeep_job` and `finish_upkeep_job` make, with the key that holds the job. Reading a
 *          job and proving a commit need only a key of the app, so they work on any machine.
 */

import { setTimeout as wait } from 'node:timers/promises'
import { apiCall, die, requireConfig, type ApiResult } from '../cli-shared.js'
import { resolveProjectId } from '../command-helpers.js'
import { MushiCliError } from '../errors.js'
import { parseJob, type FoundItem, type UpkeepJob } from './job.js'
import type { UpkeepProof, UpkeepResult } from './run.js'

/** The server takes this many entries in one list. */
const LIST_MAX = 5_000
const POST_TRIES = 3

export interface ServerJob {
  /** The job as the other steps read it. */
  job: UpkeepJob
  id: string
  number: number
  state: string
  commit: string | null
}

const appOf = (projectFlag: string | undefined): string => resolveProjectId(projectFlag, requireConfig().projectId)

/**
 * A bad moment of the network must not lose a proof or a job. Every upkeep call may be said twice: the server answers
 * the second one with the state there is, and `next` with the job this key has already.
 */
export async function steadily<T>(call: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
  for (let i = 1; ; i++) {
    const r = await call()
    // GitHub can need a moment to show a branch that was just pushed.
    if (r.ok || (r.httpStatus !== undefined && r.httpStatus < 500 && r.error.code !== 'NOT_PUSHED') || i === POST_TRIES) return r
    await wait(i * 1_000)
  }
}

async function upkeepCall<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const config = requireConfig()
  const r = await steadily(() => apiCall<T>(path, config, method === 'GET' ? {} : { method, body: JSON.stringify(body) }))
  if (r.ok) return r.data as T
  // An older server knows none of these addresses; this one names what it did not find.
  if (r.httpStatus === 404 && !/project not found|no such upkeep job/i.test(r.error.message)) {
    throw new MushiCliError('E_INVALID_INPUT', 'This server has no upkeep yet. Update it.', 'Nothing was changed.')
  }
  return die(r)
}

/** Sends a list: names, places and sizes, never code. The largest entries when there are more than the server takes. */
export async function sendList(list: { found: readonly FoundItem[]; missing: readonly string[] }, o: { commit: string; listedOnly: boolean; projectId?: string }): Promise<{ stored: number; left: number }> {
  const items = [...list.found].sort((a, b) => b.size - a.size).slice(0, LIST_MAX)
  const r = await upkeepCall<{ stored: number }>('POST', `/v1/admin/projects/${appOf(o.projectId)}/upkeep/items`, { commit: o.commit, items, missing: list.missing.slice(0, 20).map((m) => m.slice(0, 300)), listedOnly: o.listedOnly })
  return { stored: r.stored, left: list.found.length - items.length }
}

interface Shown { id: string; number: number; name: string; state: string; item: unknown; start: string; commit: string | null }

/** The job with this number in the app's open run. */
export async function serverJob(number: number, projectId?: string): Promise<ServerJob> {
  const { run } = await upkeepCall<{ run: { jobs: Shown[] } | null }>('GET', `/v1/admin/projects/${appOf(projectId)}/upkeep`)
  const j = run?.jobs.find((x) => x.number === number)
  if (!j) {
    throw new MushiCliError('E_INVALID_INPUT', run ? `The open run of this app has no job ${number}.` : 'This app has no open upkeep run.', 'npx mushi-mushi upkeep next gives the next job and its number. So does the MCP tool get_next_upkeep_job.')
  }
  return { job: parseJob(JSON.stringify({ id: j.name, start: j.start, item: j.item })), id: j.id, number: j.number, state: j.state, commit: j.commit }
}

export interface TakenJob { number: number; holdId: string; heldUntil: string; job: UpkeepJob; again: boolean }

/** The next job for this key, or the server's words why there is none now. */
export async function takeJob(projectId?: string): Promise<TakenJob | { why: string; text: string }> {
  const r = await upkeepCall<{ job: { number: number; holdId: string; heldUntil: string; job: unknown } | null; again?: boolean; why?: string; text?: string }>('POST', `/v1/admin/projects/${appOf(projectId)}/upkeep/next`, {})
  if (!r.job) return { why: r.why ?? 'none', text: r.text ?? 'There is no job now.' }
  return { number: r.job.number, holdId: r.job.holdId, heldUntil: r.job.heldUntil, job: parseJob(JSON.stringify(r.job.job)), again: r.again === true }
}

export interface GivenCommit { state: string; text?: string; reason?: string; problems?: string[] }
export const giveCommit = (j: ServerJob, holdId: string, commit: string, projectId?: string): Promise<GivenCommit> => upkeepCall<GivenCommit>('POST', `/v1/admin/projects/${appOf(projectId)}/upkeep/jobs/${j.id}/send`, { holdId, commit })

export const giveBack = (j: ServerJob, holdId: string, why: { reason: string; detail?: string; nothingToDo?: boolean }, projectId?: string): Promise<{ state: string }> =>
  upkeepCall<{ state: string }>('POST', `/v1/admin/projects/${appOf(projectId)}/upkeep/jobs/${j.id}/give-back`, { holdId, ...why })

/** What `prove` measured on this commit, as the server takes it. */
export const proofBody = (commit: string, r: UpkeepResult<UpkeepProof>): { commit: string; result: UpkeepResult<UpkeepProof> } => ({ commit, result: r.outcome === 'ok' ? { ...r, usedBy: r.usedBy.slice(0, 200) } : { ...r, problems: r.problems.slice(0, 100) } })

/** Tells the server what `prove` measured on this commit. */
export async function reportProof(j: ServerJob & { commit: string }, r: UpkeepResult<UpkeepProof>, projectId?: string): Promise<{ state: string }> {
  return await upkeepCall<{ state: string }>('POST', `/v1/admin/projects/${appOf(projectId)}/upkeep/jobs/${j.id}/prove`, proofBody(j.commit, r))
}
