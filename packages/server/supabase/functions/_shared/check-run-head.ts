/**
 * FILE: packages/server/supabase/functions/_shared/check-run-head.ts
 * PURPOSE: What a check_run delivery stores on fix_attempts.
 *
 * The report page reads one conclusion for the PR head. GitHub's delivery is
 * one check, and an older failed run of a workflow stays on the list after a
 * re-run GitHub already scores as green (report 9e2ec6f0). Both webhook
 * paths (the GitHub App indexer and the repo App webhook in public.ts) store
 * the head rollup from fetchLatestCheckRun. A green rollup also clears
 * fix_attempts.ci_infra so a stale infra flag cannot outlive the failure.
 *
 * The timeline event still describes the delivery itself; only the columns
 * the report page reads are the rollup.
 */

import { fetchLatestCheckRun, type GithubRepoRef } from './github.ts'

export interface StoredHeadCheck {
  status: string | null
  conclusion: string | null
  /** True when fetchLatestCheckRun returned a snapshot for this head. */
  rolledUp: boolean
  /** The stored update must set ci_infra to null. */
  clearInfra: boolean
}

type HeadCheckWrite = { error?: { message: string } | null }

interface HeadCheckUpdate {
  eq(column: string, value: string): PromiseLike<HeadCheckWrite>
  in(column: string, values: readonly string[]): PromiseLike<HeadCheckWrite>
}

export interface HeadCheckDb {
  from(table: string): {
    update(values: Record<string, unknown>): HeadCheckUpdate
  }
}

const GREEN_ROLLUP = new Set(['success', 'neutral', 'skipped'])

function normalize(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase()
}

export async function resolveStoredHeadCheck(input: {
  eventStatus: string | null
  eventConclusion: string | null
  token: string | null
  ref: GithubRepoRef | null
  sha: string | null
  onRollupError?: (err: unknown) => void
}): Promise<StoredHeadCheck> {
  let status = normalize(input.eventStatus)
  let conclusion = normalize(input.eventConclusion)
  let rolledUp = false
  // A queued or running check means the head is still running: no GitHub call.
  // Each completed delivery costs the rollup's reads (installation tokens get
  // 5,000 an hour, shared with everything else the App does).
  if (status && status !== 'completed') {
    return { status, conclusion: null, rolledUp: false, clearInfra: false }
  }
  let readFailed = false
  if (input.token && input.ref && input.sha) {
    try {
      const snapshot = await fetchLatestCheckRun(input.token, input.ref, input.sha)
      if (snapshot) {
        rolledUp = true
        status = normalize(snapshot.status)
        conclusion = normalize(snapshot.conclusion)
      }
    } catch (err) {
      readFailed = true
      input.onRollupError?.(err)
    }
  }
  // One passing job says nothing about the head: when the rollup could not be
  // read (rate limit, outage), store "running" and let ci-sync read it later,
  // never this job's success as the PR's. A failing job is still news.
  if (readFailed && GREEN_ROLLUP.has(conclusion)) {
    return { status: 'in_progress', conclusion: null, rolledUp: false, clearInfra: false }
  }
  const storedConclusion = conclusion || null
  return {
    status: status || null,
    conclusion: storedConclusion,
    rolledUp,
    clearInfra: rolledUp && GREEN_ROLLUP.has(storedConclusion ?? ''),
  }
}

/** Columns written on fix_attempts. A green rollup wins over an infra verdict. */
export function headCheckPatch(
  head: StoredHeadCheck,
  infra: unknown,
  now: string,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    check_run_status: head.status,
    check_run_conclusion: head.conclusion,
    check_run_updated_at: now,
  }
  if (head.clearInfra) patch.ci_infra = null
  else if (infra) patch.ci_infra = infra
  return patch
}

/**
 * Read the head rollup and write it onto these fix attempts.
 * `one` matches a single id (the indexer). `many` matches every id (one
 * delivery can hit several attempts that share the commit).
 */
export async function applyHeadCheckRollup<T>(
  db: HeadCheckDb,
  ids: readonly string[],
  match: 'one' | 'many',
  input: {
    eventStatus: string | null
    eventConclusion: string | null
    token: string | null
    ref: GithubRepoRef | null
    sha: string | null
    now?: Date
    onRollupError?: (err: unknown) => void
    /** Skipped by the caller when the rollup is already green. */
    classifyInfra?: (head: StoredHeadCheck) => Promise<T | null>
    /**
     * The one attempt's stored columns (match 'one'). When the rollup says the
     * same thing, nothing is written: every check_run delivery of a PR's jobs
     * re-stored the same rollup (~235 PATCHes an hour on 2026-11-29), and
     * check_run_updated_at, which the timeline shows, then keeps the time the
     * head reached that state.
     */
    stored?: { check_run_status: string | null; check_run_conclusion: string | null; ci_infra: unknown } | null
  },
): Promise<{ head: StoredHeadCheck; infra: T | null; written: boolean }> {
  const head = await resolveStoredHeadCheck(input)
  const infra = input.classifyInfra ? await input.classifyInfra(head) : null
  if (ids.length === 0) return { head, infra, written: false }
  const patch = headCheckPatch(head, infra, (input.now ?? new Date()).toISOString())
  if (match === 'one' && input.stored && headCheckUnchanged(patch, input.stored)) return { head, infra, written: false }
  const query = db.from('fix_attempts').update(patch)
  const { error } = await (match === 'one' ? query.eq('id', ids[0]!) : query.in('id', [...ids]))
  if (error) throw new Error(`Storing the check result failed: ${error.message}`)
  return { head, infra, written: true }
}

/** True when `patch` would store what the row already holds (ignoring the timestamp). */
export function headCheckUnchanged(
  patch: Record<string, unknown>,
  stored: { check_run_status: string | null; check_run_conclusion: string | null; ci_infra: unknown },
): boolean {
  if ((patch.check_run_status ?? null) !== (stored.check_run_status ?? null)) return false
  if ((patch.check_run_conclusion ?? null) !== (stored.check_run_conclusion ?? null)) return false
  if (!('ci_infra' in patch)) return true
  return JSON.stringify(patch.ci_infra ?? null) === JSON.stringify(stored.ci_infra ?? null)
}
