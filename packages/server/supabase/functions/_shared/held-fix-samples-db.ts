/**
 * FILE: packages/server/supabase/functions/_shared/held-fix-samples-db.ts
 * PURPOSE: Acceptance sampling of an app's unread low and medium risk shipped fixes (ADR 0142, Proposed;
 *          the math is acceptance-sampling.ts). Never high or unknown risk.
 *
 *   sampleView     the list a sample would cover now, what each limit costs to prove, and the run
 *                  that is open.
 *   startSample    fixes the list and a random sample of it (held_fix_samples). Refused while a run is
 *                  open, or while one found a fault and its list is not read yet: sampling again until
 *                  it comes out clean proves nothing.
 *   acceptSample   once every sampled fix was read with no fault, a verified person accepts the rest.
 *                  Each is stored as 'accepted_sample': its own kind, never a read.
 *
 *          A sampled fix is read when a verified person said it is fine AND its diff was opened on that
 *          head (diff-read-db.ts). Any "needs a fix" in the list, from anyone, is a fault.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { mostFaulty, pickSample, sampleOptions, sampleSizeFor, sampleState, type SampleOption, type SampleState } from './acceptance-sampling.ts'
import { holdState, stillUnread } from './fold-holds.ts'
import { loadHeldShips, readHoldDecisions, recordHoldDecision } from './hold-decisions-db.ts'
import { readDiffReadEvidence } from './diff-read-db.ts'

export interface SampleRun {
  id: string
  population: number
  sampleSize: number
  limit: number
  /** What reading the whole sample with no fault proves: at most this many of the list are faulty. */
  atMost: number
  readCount: number
  state: SampleState
  /** The fixes to read. */
  attemptIds: string[]
}

export interface SampleView {
  population: number
  options: SampleOption[]
  run: SampleRun | null
}

interface RunRow {
  id: string
  max_faulty: number | string
  population: string[]
  sample: string[]
  accepted_at: string | null
}

const RUN_COLUMNS = 'id, max_faulty, population, sample, accepted_at'

/** The app's unread low and medium risk shipped fixes. Throws when they could not be read. */
async function unreadLowRisk(db: SupabaseClient, projectId: string): Promise<string[]> {
  const { rows } = await loadHeldShips(db, projectId)
  return rows.filter((r) => !r.pending && !r.high && !r.reverted && stillUnread(r.person)).map((r) => r.attemptId)
}

async function heads(db: SupabaseClient, projectId: string, ids: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('fix_attempts').select('id, commit_sha').eq('project_id', projectId).in('id', ids.slice(i, i + 100))
    if (error) throw new Error(`sample: fixes read failed: ${error.message}`)
    for (const a of (data ?? []) as Array<{ id: string; commit_sha: string | null }>) out.set(a.id, a.commit_sha)
  }
  return out
}

/** Where a run stands, and the fixes of its list that are still unread. */
async function readRun(db: SupabaseClient, projectId: string, row: RunRow): Promise<{ run: SampleRun; unread: string[] }> {
  const head = await heads(db, projectId, row.population)
  const decisions = await readHoldDecisions(db, row.population)
  const onHead = (id: string) => {
    const d = decisions.get(id) ?? null
    return d && (d.headSha ?? null) === (head.get(id) ?? null) ? d : null
  }
  const faults = row.population.filter((id) => onHead(id)?.outcome === 'needs_fix').length
  const said = row.sample.filter((id) => holdState(onHead(id), head.get(id)) === 'cleared')
  const opened = await Promise.all(
    said.map((id) => readDiffReadEvidence(db, { projectId, attemptIds: [id], headSha: head.get(id) ?? null }).then((e) => e.status === 'read', () => false)),
  )
  const readCount = opened.filter(Boolean).length
  const run: SampleRun = {
    id: row.id,
    population: row.population.length,
    sampleSize: row.sample.length,
    limit: Number(row.max_faulty),
    atMost: mostFaulty(row.population.length, row.sample.length),
    readCount,
    state: sampleState({ accepted: row.accepted_at !== null, sampleSize: row.sample.length, read: readCount, faults }),
    attemptIds: row.sample,
  }
  // A fix that is gone from the app's list (its attempt deleted) has nothing left to accept.
  return { run, unread: row.population.filter((id) => head.has(id) && stillUnread(holdState(onHead(id), head.get(id)))) }
}

async function latestRun(db: SupabaseClient, projectId: string): Promise<RunRow | null> {
  const { data, error } = await db.from('held_fix_samples').select(RUN_COLUMNS).eq('project_id', projectId).order('started_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(`sample: run read failed: ${error.message}`)
  return (data as RunRow | null) ?? null
}

/** The run that still stands in the way of a new one: open, or faulty with its list not read yet. */
async function openRun(db: SupabaseClient, projectId: string): Promise<SampleRun | null> {
  const row = await latestRun(db, projectId)
  if (!row || row.accepted_at) return null
  const { run, unread } = await readRun(db, projectId, row)
  return run.state === 'fault_found' && unread.length === 0 ? null : run
}

export async function sampleView(db: SupabaseClient, projectId: string): Promise<SampleView> {
  const [ids, run] = await Promise.all([unreadLowRisk(db, projectId), openRun(db, projectId)])
  return { population: ids.length, options: sampleOptions(ids.length), run }
}

export type StartOutcome = { ok: true; run: SampleRun } | { ok: false; code: 'NOTHING_TO_SAMPLE' | 'SAMPLE_OPEN' | 'READ_THE_REST'; message: string }

export async function startSample(db: SupabaseClient, projectId: string, userId: string, limit: number): Promise<StartOutcome> {
  const open = await openRun(db, projectId)
  if (open?.state === 'fault_found') {
    return { ok: false, code: 'READ_THE_REST', message: 'A fix in the last sample needed a fix, so the sample proves nothing about the rest. Read the rest of that list first.' }
  }
  if (open) return { ok: false, code: 'SAMPLE_OPEN', message: 'A sample is already open for this app. Finish it first.' }
  const ids = await unreadLowRisk(db, projectId)
  if (ids.length === 0) return { ok: false, code: 'NOTHING_TO_SAMPLE', message: 'No low or medium risk fix is waiting to be read on this app.' }
  const sample = pickSample(ids, sampleSizeFor(ids.length, limit))
  const { data, error } = await db.from('held_fix_samples').insert({ project_id: projectId, started_by: userId, max_faulty: limit, population: ids, sample }).select(RUN_COLUMNS).single()
  if (error || !data) throw new Error(`sample: not stored: ${error?.message ?? 'no row'}`)
  return { ok: true, run: (await readRun(db, projectId, data as RunRow)).run }
}

/** The run by id, with the fixes of its list that are still unread; null when it is not this app's. */
export async function findRun(db: SupabaseClient, projectId: string, runId: string): Promise<{ run: SampleRun; unread: string[] } | null> {
  const { data, error } = await db.from('held_fix_samples').select(RUN_COLUMNS).eq('project_id', projectId).eq('id', runId).maybeSingle()
  if (error) throw new Error(`sample: run read failed: ${error.message}`)
  return data ? readRun(db, projectId, data as RunRow) : null
}

/** Accept the rest of a clean sample's list. The run closes only once every fix of it is stored. */
export async function acceptRest(db: SupabaseClient, input: { runId: string; unread: readonly string[]; userId: string; proofId: string }): Promise<{ accepted: number; failed: number }> {
  let accepted = 0
  let failed = 0
  for (const attemptId of input.unread) {
    const r = await recordHoldDecision(db, { attemptId, outcome: 'accepted_sample', userId: input.userId, note: null, proofId: input.proofId })
    if (r.ok && r.result !== 'no_attempt' && r.result !== 'not_shipped') accepted++
    else failed++
  }
  if (failed === 0) {
    const { error } = await db.from('held_fix_samples').update({ accepted_at: new Date().toISOString(), proof_id: input.proofId }).eq('id', input.runId)
    if (error) failed = 1
  }
  return { accepted, failed }
}
