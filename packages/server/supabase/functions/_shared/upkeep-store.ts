/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-store.ts
 * PURPOSE: Upkeep (ADR 0161) in the database: the list a tool made, the open run and its jobs.
 *
 * Every step that changes a job names the state and the hold it expects in the statement itself, because time
 * passes between reading and writing (GitHub is asked in between). No row changed means: somebody else has the
 * job now. The tables refuse what must never be (migration 20261226100000).
 *
 * TRUST: names, files, reasons and proofs come from somebody's machine. They are cut to the tables' limits here,
 * kept as plain text and never become part of a text an agent gets.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { UPKEEP_GATE } from './gate-ids.ts'
import { upkeepKey, type UpkeepItem } from './upkeep.ts'
import { UPKEEP_HOLD, UPKEEP_JOBS_PER_DAY, upkeepHead, upkeepJobBranch, upkeepJobName, type UpkeepEnd, type UpkeepJobRow, type UpkeepList, type UpkeepListed, type UpkeepRunRow, type UpkeepSettings } from './upkeep-queue.ts'

type Db = SupabaseClient
export class UpkeepDbError extends Error {
  constructor(override readonly cause: { message?: string; code?: string }) {
    super(cause.message ?? 'database error')
  }
}
/** The rows, or the error thrown for the route to answer. */
function must<T>(r: { data: unknown; error: { message?: string; code?: string } | null }): T {
  // Without Postgres' details: they can print the whole row, and the hold is in it.
  if (r.error) throw new UpkeepDbError({ message: r.error.message, code: r.error.code })
  return r.data as T
}

const JOB_COLUMNS = 'id, skill_run_id, job, item_kind, item, finding_key, state, reason, detail, held_until, holds, start_sha, commit_sha, branch, server_check, machine_proof, proof_by_key, proof_at, created_at, finished_at'
const RUN_COLUMNS = 'id, status, base_sha, head_sha, branch, sealed_at, end_as, current_report_id, stop_reason, created_at'
const PAGE = 1000
/** Older lists are cleared away; what a person said to leave alone stays. */
const LISTS_KEPT = 5
/** jsonb prints longer than JSON.stringify, and the tables stop at 16,000. */
const JSON_ROOM = 12_000
const OPEN = ['held', 'awaiting_proof']

async function sha256Hex(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
/** Foreign text on its way into a table: no control characters except line ends, and not longer than its column. */
// deno-lint-ignore no-control-regex
const foreignText = (text: string, max: number) => cut(text.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim(), max)

// ── Settings ────────────────────────────────────────────────────────────────

export async function upkeepSettings(db: Db, projectId: string): Promise<UpkeepSettings> {
  const row = must<Record<string, unknown> | null>(
    await db.from('project_settings').select('upkeep_enabled, upkeep_kinds, upkeep_run_on, upkeep_jobs_per_day, release_mode, owner_merges_only').eq('project_id', projectId).maybeSingle(),
  )
  return {
    enabled: row?.upkeep_enabled === true,
    kinds: (row?.upkeep_kinds as UpkeepSettings['kinds'] | null) ?? ['unused', 'copied'],
    runOn: row?.upkeep_run_on === 'lane' ? 'lane' : 'own_agent',
    jobsPerDay: (row?.upkeep_jobs_per_day as number | null) ?? UPKEEP_JOBS_PER_DAY.byDefault,
    trains: row?.release_mode !== 'each',
    ownerMerges: row?.owner_merges_only === true,
  }
}

// ── The list ────────────────────────────────────────────────────────────────

const KIND_TEXT: Record<UpkeepItem['kind'], (i: UpkeepItem) => string> = {
  unused: (i) => (i.wholeFile || i.names.length === 0 ? `Nothing uses ${i.files[0]}` : `Nothing uses ${i.names.join(', ')} in ${i.files[0]}`),
  copied: (i) => `The same code in ${i.files.join(' and ')}`,
  large_file: (i) => `${i.files[0]} is very large`,
  backlog: (i) => `The row ${i.names[0] ?? `on line ${i.line ?? 0}`} in ${i.files[0]} may be done already`,
}

interface UpkeepListInput {
  commit: string
  /** Tools the project does not have, in words of the CLI. */
  missing: string[]
  /** Read from a file somebody gave: a person sees it, no agent gets a job from it. */
  listedOnly: boolean
  items: Array<UpkeepItem & { tool: string; rule: string }>
}

/**
 * Stores one list, also an empty one: "found nothing" is not "never looked". It counts only once every row is in,
 * so half a list is never the newest one.
 */
export async function storeUpkeepList(db: Db, projectId: string, input: UpkeepListInput, by: string): Promise<{ id: string; stored: number }> {
  const run = must<{ id: string }>(
    await db.from('gate_runs').insert({ project_id: projectId, gate: UPKEEP_GATE, status: 'running', commit_sha: input.commit, triggered_by: by, findings_count: 0, summary: {} }).select('id').single(),
  )
  const left = await leftAloneKeys(db, projectId)
  const rows = new Map<string, Record<string, unknown>>()
  // All at once: one after the other, each hash waits for its own turn, and a list can have 5,000.
  const keys = await Promise.all(input.items.map((i) => sha256Hex(upkeepKey(i))))
  for (const [i, { tool, rule, ...item }] of input.items.entries()) {
    const key = keys[i]!
    if (rows.has(key)) continue
    rows.set(key, {
      project_id: projectId,
      gate_run_id: run.id,
      severity: 'info',
      rule_id: cut(`${tool}:${rule}`, 100),
      message: cut(KIND_TEXT[item.kind](item), 500),
      file_path: item.files[0],
      line: item.line ?? null,
      suggested_fix: { item },
      finding_key: key,
      allowlisted: left.has(key),
      allowlist_reason: left.get(key) ?? null,
    })
  }
  const all = [...rows.values()]
  for (let i = 0; i < all.length; i += 500) must(await db.from('gate_findings').insert(all.slice(i, i + 500)))
  must(
    await db
      .from('gate_runs')
      .update({ status: 'pass', findings_count: rows.size, completed_at: new Date().toISOString(), summary: { missing: input.missing, ...(input.listedOnly ? { listed_only: true } : {}) } })
      .eq('id', run.id)
      .eq('project_id', projectId)
      .eq('status', 'running'),
  )
  await clearOldLists(db, projectId, [...rows.keys()].filter((k) => left.has(k)))
  return { id: run.id, stored: rows.size }
}

/** What a person said to leave alone, in any list of the app, with the reason. */
async function leftAloneKeys(db: Db, projectId: string): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  for (let from = 0; ; from += PAGE) {
    const rows = must<Array<{ finding_key: string; allowlist_reason: string | null }>>(
      await db.from('gate_findings').select('finding_key, allowlist_reason').eq('project_id', projectId).eq('allowlisted', true).not('finding_key', 'is', null).order('id').range(from, from + PAGE - 1),
    )
    for (const r of rows) out.set(r.finding_key, r.allowlist_reason ?? out.get(r.finding_key) ?? null)
    if (rows.length < PAGE) return out
  }
}

/** Undoes "Leave this one alone" for the entry, in every list of the app: it was said about the entry, not about one list. Null: no such entry. */
export async function putBackUpkeep(db: Db, projectId: string, findingId: string): Promise<{ changed: boolean } | null> {
  const row = must<{ finding_key: string | null } | null>(await db.from('gate_findings').select('finding_key').eq('id', findingId).eq('project_id', projectId).maybeSingle())
  if (!row?.finding_key) return null
  const changed = must<Array<{ id: string }>>(
    await db.from('gate_findings').update({ allowlisted: false, allowlist_reason: null }).eq('project_id', projectId).eq('finding_key', row.finding_key).eq('allowlisted', true).select('id'),
  )
  return { changed: changed.length > 0 }
}

/** `carried`: left-alone keys the new list holds itself, so an old list need not remember them. */
async function clearOldLists(db: Db, projectId: string, carried: readonly string[]): Promise<void> {
  const runs = must<Array<{ id: string }>>(
    await db.from('gate_runs').select('id').eq('project_id', projectId).eq('gate', UPKEEP_GATE).order('started_at', { ascending: false }).range(LISTS_KEPT, LISTS_KEPT + 50),
  )
  if (runs.length === 0) return
  const old = runs.map((r) => r.id)
  must(await db.from('gate_findings').delete().eq('project_id', projectId).in('gate_run_id', old).eq('allowlisted', false))
  for (let i = 0; i < carried.length; i += 100) must(await db.from('gate_findings').delete().eq('project_id', projectId).in('gate_run_id', old).in('finding_key', carried.slice(i, i + 100)))
}

interface UpkeepListInfo extends UpkeepList {
  missing: string[]
  listedOnly: boolean
}

/** The newest complete list; `forJobs` passes over one that was only given to be seen. */
export async function newestUpkeepList(db: Db, projectId: string, forJobs: boolean): Promise<UpkeepListInfo | null> {
  const runs = must<Array<{ id: string; commit_sha: string | null; started_at: string; completed_at: string | null; summary: { missing?: string[]; listed_only?: boolean } | null }>>(
    await db.from('gate_runs').select('id, commit_sha, started_at, completed_at, summary').eq('project_id', projectId).eq('gate', UPKEEP_GATE).eq('status', 'pass').order('started_at', { ascending: false }).limit(LISTS_KEPT),
  )
  const run = runs.find((r) => !forJobs || r.summary?.listed_only !== true)
  if (!run) return null
  // By key, not by run: "leave this one alone" may have been said on another list.
  const left = await leftAloneKeys(db, projectId)
  const items: UpkeepListed[] = []
  for (let from = 0; ; from += PAGE) {
    const rows = must<Array<{ id: string; finding_key: string; suggested_fix: { item: UpkeepItem } }>>(
      await db.from('gate_findings').select('id, finding_key, suggested_fix').eq('project_id', projectId).eq('gate_run_id', run.id).order('id').range(from, from + PAGE - 1),
    )
    for (const r of rows) items.push({ id: r.id, key: r.finding_key, item: r.suggested_fix.item, leftAlone: left.has(r.finding_key) })
    if (rows.length < PAGE) break
  }
  return { commit: run.commit_sha, at: run.completed_at ?? run.started_at, items, missing: run.summary?.missing ?? [], listedOnly: run.summary?.listed_only === true }
}

/** Files that an open fix of this app changes, as far as Mushi Mushi opened it; one that is still a draft too. */
export async function filesInOpenFixes(db: Db, projectId: string): Promise<Set<string>> {
  const out = new Set<string>()
  // All of them: one that is missed means a job on a file somebody is changing.
  for (let from = 0; ; from += PAGE) {
    const rows = must<Array<{ files_changed: unknown }>>(
      await db.from('fix_attempts').select('files_changed').eq('project_id', projectId).in('pr_state', ['open', 'draft']).is('merged_at', null).order('id').range(from, from + PAGE - 1),
    )
    for (const r of rows) if (Array.isArray(r.files_changed)) for (const f of r.files_changed) if (typeof f === 'string') out.add(f)
    if (rows.length < PAGE) return out
  }
}

// ── The run and its jobs ────────────────────────────────────────────────────

export async function openUpkeepRun(db: Db, projectId: string): Promise<UpkeepRunRow | null> {
  return must<UpkeepRunRow | null>(await db.from('skill_runs').select(RUN_COLUMNS).eq('project_id', projectId).eq('kind', 'upkeep').eq('status', 'collecting').maybeSingle())
}

/** The jobs of the open run, and those of the last 30 days, the newest first. At most 1,000: with 50 jobs a day, the oldest 10 days could be missing, and an item may be tried again before its 30 days are over. */
export async function upkeepJobs(db: Db, projectId: string, run: UpkeepRunRow | null, now: Date): Promise<UpkeepJobRow[]> {
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60_000).toISOString()
  const recent = `created_at.gte.${since}`
  let q = db.from('skill_run_rounds').select(JOB_COLUMNS).eq('project_id', projectId)
  q = run ? q.or(`${recent},skill_run_id.eq.${run.id}`) : q.gte('created_at', since)
  return must<UpkeepJobRow[]>(await q.order('created_at', { ascending: false }).limit(PAGE))
}

/** A new run's row. `status` is never "active": that word belongs to the runs older servers work on. */
export const upkeepRunRow = (projectId: string, base: string, by: string | null, runOn: UpkeepSettings['runOn']) => ({
  project_id: projectId,
  skill_slug: 'upkeep',
  scope: 'whole repository',
  kind: 'upkeep',
  run_on: runOn,
  status: 'collecting',
  auto_merge: false,
  base_sha: base,
  created_by: by,
})

/** Null: somebody opened one at the same moment. */
export async function startUpkeepRun(db: Db, projectId: string, base: string, by: string | null, runOn: UpkeepSettings['runOn']): Promise<UpkeepRunRow | null> {
  const r = await db.from('skill_runs').insert(upkeepRunRow(projectId, base, by, runOn)).select(RUN_COLUMNS).single()
  if (r.error?.code === '23505') return null
  return must<UpkeepRunRow>(r)
}

export interface HeldJob extends UpkeepJobRow {
  hold_id: string
}

/** Null: a worker holds the job through its claim (work_claims.skill_run_round_id), else this key does. */
type HolderKey = string | null
const heldBy = (key: HolderKey) => (key ? ('key' as const) : ('worker' as const))

export const upkeepJobRow = (projectId: string, runId: string, job: number, listed: UpkeepListed, start: string, key: HolderKey, now: Date) => {
  const { forPerson: _forPerson, ...item } = listed.item
  return {
    project_id: projectId,
    skill_run_id: runId,
    job,
    item_kind: item.kind,
    item,
    finding_key: listed.key,
    state: 'held' as const,
    hold_id: crypto.randomUUID(),
    held_by: heldBy(key),
    held_by_key: key,
    held_until: new Date(now.getTime() + UPKEEP_HOLD.change * 60_000).toISOString(),
    holds: 1,
    start_sha: start,
  }
}

/** Null: another caller got a job of this run at the same moment, or the run was closed just now. */
export async function giveUpkeepJob(db: Db, row: ReturnType<typeof upkeepJobRow>): Promise<HeldJob | null> {
  const r = await db.from('skill_run_rounds').insert(row).select(`${JOB_COLUMNS}, hold_id`).single()
  if (r.error?.code === '23505' || r.error?.code === '23514') return null
  return must<HeldJob>(r)
}

/** The job, if its time had run out: held again by the one who asks, or given back for good after the second time. */
export async function takeOverUpkeepJob(db: Db, projectId: string, runId: string, key: HolderKey): Promise<HeldJob | null> {
  const rows = must<HeldJob[] | null>(await db.rpc('take_over_upkeep_job', { p_project: projectId, p_run: runId, p_held_by: heldBy(key), p_key: key, p_minutes: UPKEEP_HOLD.change }))
  const job = rows?.[0]
  return job?.state === 'held' ? job : null
}

export type HeldRow = UpkeepJobRow & { project_id: string; hold_id: string | null; held_by: 'key' | 'worker' | null; held_by_key: string | null }

export async function upkeepJob(db: Db, projectId: string, jobId: string): Promise<HeldRow | null> {
  return must<HeldRow | null>(await db.from('skill_run_rounds').select(`${JOB_COLUMNS}, project_id, hold_id, held_by, held_by_key`).eq('id', jobId).eq('project_id', projectId).maybeSingle())
}

/** The name a person gave the key, for "proven by". A key that is gone has none. */
export async function keyNames(db: Db, projectId: string, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const rows = must<Array<{ id: string; label: string | null }>>(await db.from('project_api_keys').select('id, label').eq('project_id', projectId).in('id', [...new Set(ids)]))
  return new Map(rows.map((r) => [r.id, cut(r.label ?? '', 100)]))
}

/** The change of one job, only from the state and the hold it was read with. False: somebody else has it now. */
async function moveJob(db: Db, job: HeldRow, to: Record<string, unknown>): Promise<boolean> {
  if (!job.hold_id) return false
  let q = db.from('skill_run_rounds').update({ ...to, updated_at: new Date().toISOString() }).eq('id', job.id).eq('project_id', job.project_id).eq('state', job.state).eq('hold_id', job.hold_id)
  if (job.commit_sha) q = q.eq('commit_sha', job.commit_sha)
  return must<unknown[]>(await q.select('id')).length > 0
}

const ended = (state: UpkeepJobRow['state'], now: Date) => ({ state, held_until: null, finished_at: now.toISOString() })

/** Something from outside, cut until it fits its column: lists lose their end first. */
function fitJson(value: Record<string, unknown>): Record<string, unknown> {
  const size = (v: unknown) => JSON.stringify(v).length
  let out = value
  for (let keep = 50; size(out) > JSON_ROOM && keep > 0; keep = Math.floor(keep / 2)) {
    const shorten = (v: unknown): unknown =>
      Array.isArray(v) ? v.slice(0, keep).map(shorten) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shorten(x)])) : v
    out = { ...(shorten(value) as Record<string, unknown>), cut: true }
  }
  return out
}

/** `check` is null when the server cannot read this repository at all. */
export async function awaitProof(db: Db, job: HeldRow, commit: string, check: Record<string, unknown> | null, now: Date): Promise<boolean> {
  return await moveJob(db, job, {
    state: 'awaiting_proof',
    commit_sha: commit,
    branch: upkeepJobBranch(upkeepJobName(job)),
    server_check: check && fitJson(check),
    held_until: new Date(now.getTime() + UPKEEP_HOLD.proof * 60_000).toISOString(),
  })
}

/** "accepted" only when the server had read the commit itself; else it says that a machine did. */
export async function acceptJob(db: Db, job: HeldRow, proof: Record<string, unknown>, keyId: string, now: Date): Promise<'accepted' | 'machine_only' | null> {
  const state = job.server_check ? 'accepted' : 'machine_only'
  const moved = await moveJob(db, job, { ...ended(state, now), machine_proof: fitJson(proof), proof_by_key: keyId, proof_at: now.toISOString() })
  return moved ? state : null
}

export async function endJob(
  db: Db,
  job: HeldRow,
  state: 'refused' | 'nothing_to_do' | 'given_back',
  why: { reason: string; detail?: string | null; commit?: string; check?: Record<string, unknown> },
  now: Date,
): Promise<boolean> {
  return await moveJob(db, job, {
    ...ended(state, now),
    reason: why.reason,
    detail: why.detail ? foreignText(why.detail, 1000) || null : null,
    ...(why.commit ? { commit_sha: why.commit, branch: upkeepJobBranch(upkeepJobName(job)) } : {}),
    ...(why.check ? { server_check: fitJson(why.check) } : {}),
  })
}

/** Upkeep was switched off, or its run closed: whatever job is open goes back. */
export async function giveBackOpenJobs(db: Db, projectId: string, reason: string, now: Date): Promise<number> {
  const rows = must<Array<{ id: string }>>(await db.from('skill_run_rounds').update({ ...ended('given_back', now), reason, detail: null, updated_at: now.toISOString() }).eq('project_id', projectId).in('state', OPEN).select('id'))
  for (const r of rows) await endWorkerClaim(db, r.id, now)
  return rows.length
}

// ── A job a worker holds ────────────────────────────────────────────────────

/** Whether this key is the one of the worker whose running claim is on the job. */
export async function workerHoldsJob(db: Db, jobId: string, keyId: string, now: Date): Promise<boolean> {
  const claim = must<{ host_id: string } | null>(
    await db.from('work_claims').select('host_id').eq('skill_run_round_id', jobId).eq('status', 'active').gt('lease_until', now.toISOString()).maybeSingle(),
  )
  if (!claim) return false
  return must<unknown>(await db.from('work_hosts').select('id').eq('id', claim.host_id).eq('api_key_id', keyId).is('revoked_at', null).maybeSingle()) !== null
}

/** Every claim there was on this job. */
export async function claimsOfJob(db: Db, jobId: string): Promise<Array<{ status: string }>> {
  return must(await db.from('work_claims').select('status').eq('skill_run_round_id', jobId).limit(10))
}

/** The job was taken away from its worker: with its claim ended, the machine stops at its next heartbeat. */
export async function endWorkerClaim(db: Db, jobId: string, now: Date): Promise<void> {
  const at = now.toISOString()
  must(await db.from('work_claims').update({ status: 'done', outcome: 'stopped', failure_kind: null, detail: 'This upkeep job was stopped in the console.', finished_at: at, updated_at: at }).eq('skill_run_round_id', jobId).eq('status', 'active'))
}

/**
 * The job of a claim, read before the claim ends: afterwards another worker may have it, with another hold.
 * The column is read on its own, because a database without it still has workers.
 */
export async function jobOfClaim(db: Db, claimId: string, projectId: string): Promise<HeldRow | null> {
  const claim = must<{ skill_run_round_id: string | null } | null>(await db.from('work_claims').select('skill_run_round_id').eq('id', claimId).maybeSingle())
  return claim?.skill_run_round_id ? await upkeepJob(db, projectId, claim.skill_run_round_id) : null
}

/** The worker is gone: whoever asks next may take the job over now. A sent commit keeps its time, any machine may prove it. */
export async function letJobGo(db: Db, job: HeldRow, now: Date): Promise<void> {
  if (job.state === 'held') await moveJob(db, job, { held_until: now.toISOString() })
}

/**
 * Keeps the run's own note of its last commit true to its jobs. The jobs are the truth: the next job starts from
 * them, so a note that could not be written costs nothing and is made good at the next request.
 */
export async function noteUpkeepHead(db: Db, run: UpkeepRunRow, jobs: readonly UpkeepJobRow[]): Promise<void> {
  const head = upkeepHead(run, jobs.filter((j) => j.skill_run_id === run.id))
  if (!head.branch || head.sha === run.head_sha) return
  must(await db.from('skill_runs').update({ head_sha: head.sha, branch: head.branch, updated_at: new Date().toISOString() }).eq('id', run.id).eq('kind', 'upkeep').eq('status', 'collecting'))
}

/** Closes the run for new jobs and says how it ends. `by_hand` and `drop` end it at once, and so does a run that took nothing in. */
export async function closeUpkeepRun(db: Db, projectId: string, runId: string, end: { as: UpkeepEnd; by: string | null; note: string | null }): Promise<'closed' | 'job_open' | 'not_open'> {
  const said = must<string>(await db.rpc('seal_upkeep_run', { p_project: projectId, p_run: runId, p_end_as: end.as, p_end_by: end.by, p_note: end.note }))
  return said === 'sealed' ? 'closed' : said === 'job_open' ? 'job_open' : 'not_open'
}

/** Another end for a run that is closed and has no pull request yet. False: it has one, or it is being opened right now. */
export async function changeUpkeepEnd(db: Db, projectId: string, runId: string, end: { as: UpkeepEnd; by: string | null; note: string | null }, now: Date): Promise<boolean> {
  const over = end.as === 'by_hand' ? { status: 'done' } : end.as === 'drop' ? { status: 'stopped' } : {}
  const rows = must<unknown[]>(
    await db
      .from('skill_runs')
      .update({ end_as: end.as, end_by: end.by, stop_reason: end.note, ...over, updated_at: now.toISOString() })
      .eq('id', runId)
      .eq('project_id', projectId)
      .eq('kind', 'upkeep')
      .eq('status', 'collecting')
      .is('current_report_id', null)
      .not('sealed_at', 'is', null)
      // The function that opens the pull request holds the run while it works on it.
      .or(`claimed_until.is.null,claimed_until.lt.${now.toISOString()}`)
      .select('id'),
  )
  return rows.length > 0
}
