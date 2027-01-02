/**
 * FILE: packages/server/supabase/functions/_shared/live-proof.ts
 * PURPOSE: The reads behind E4 (ADR 0139), shared by the bug page (GET /v1/admin/reports/:id) and
 *          fix-verifier's sweep, so the page and the Bugs tabs can never disagree about whether a
 *          fix is proved to work in production.
 *
 * REGRESSION: an acceptance-confirmed or signal-confirmed report kept status `fixed`. Its page said
 * Confirmed (the route computes `liveConfirmation` on every read) while the Bugs tabs, which count
 * by status, put it under Live (ADR 0139, "Owed").
 *
 * Now `sweepLiveConfirmations` (fix-verifier, cron tick) computes the same proof for reports closed
 * as fixed whose fix went live, and when it is an automatic route (`acceptance` or `signal`) writes
 * `verified` with `resolution: { kind, proof, at, live_at, by }`:
 *   - the guards stay inside `liveConfirmation` (a reopen after live, any reporter "not fixed");
 *   - only rows still `fixed` / `resolved`, with the same regression_count (0) and reopened_at as
 *     read, move (conditional update); `verified`, `dismissed` and reopened rows are never read as
 *     candidates, so a second tick changes nothing;
 *   - `verified_at` is left alone: it is the person route's stamp (the reporter's "it works");
 *   - the caller runs the status-change side effects with no reporter notice: the reporter did
 *     not confirm, so no "Thanks for confirming" and no confirmation points.
 *
 * Pure except the readers and the sweep, which take the database as an argument: vitest imports
 * this file directly.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { CONFIRMED_BY_LINE, liveConfirmation, SIGNAL_QUIET_MS, type AcceptanceProofRun, type LiveConfirmation, type LiveProofInput } from './assessment.ts'

const DAY = 24 * 3_600_000

/** QA stories made from one report that the page reads. */
const ACCEPTANCE_STORIES_MAX = 20
/** Their runs since the fix went live, newest first, so the cap never drops the newest failure. */
const ACCEPTANCE_RUNS_MAX = 100
/** Linked Sentry issues the page reads per report. */
export const SENTRY_LINKS_MAX = 10

/** Fixes that went live this long ago or less are swept. */
const CONFIRM_LOOKBACK_DAYS = 30
/** Live attempts read per tick to find candidates. */
const CONFIRM_ATTEMPT_SCAN = 500
/** Reports whose proof is read (and maybe written) per tick. */
const CONFIRM_BATCH = 25
/** A batch read's id list. */
const ID_CHUNK = 100
/** How often the batch start moves on when there are more candidates than the batch. */
const ROTATE_MS = 10 * 60_000

/** The automatic routes the sweep writes; a person or a check already writes `verified` itself. */
const AUTO_ROUTES: ReadonlySet<string> = new Set(['acceptance', 'signal'])

type Db = SupabaseClient

export interface AcceptanceRun {
  status: string | null
  finished_at: string | null
  provider: string | null
  target_url: string | null
  /**
   * Only for a check made at triage (`acceptance_check`): its first result and when a person
   * approved it (assessment.ts baselineFalsifies). The same shape as AcceptanceProofRun's.
   */
  baseline?: AcceptanceProofRun['baseline']
}

interface AcceptanceStoryRow {
  id: string
  browser_provider: string | null
  target_url: string | null
  acceptance_check?: boolean | null
  acceptance_baseline_status?: string | null
  acceptance_baseline_at?: string | null
  acceptance_approved_at?: string | null
}

/** The first result a run of this story is judged by; undefined for a story not made at triage. */
export function storyBaseline(s: AcceptanceStoryRow): AcceptanceRun['baseline'] {
  if (s.acceptance_check !== true) return undefined
  return s.acceptance_baseline_status
    ? { status: s.acceptance_baseline_status, at: s.acceptance_baseline_at ?? null, approved_at: s.acceptance_approved_at ?? null }
    : null
}

const STORY_COLUMNS = 'id, browser_provider, target_url'
/** D20's columns (migration 20261216123700). While it is pending, the read falls back and no story is a triage check. */
const ACCEPTANCE_COLUMNS = 'acceptance_check, acceptance_baseline_status, acceptance_baseline_at, acceptance_approved_at'

/** The report fields the proof reads. */
export interface LiveProofReport {
  id: string
  project_id: string
  status: string | null
  verified_at?: string | null
  reopened_at?: string | null
  regression_count?: number | null
  custom_metadata?: Record<string, unknown> | null
}

/** The first production deploy that carried a fix for the report: the earliest `live_at` of all its attempts. */
export function earliestLiveAt(attempts: ReadonlyArray<{ live_at?: string | null }>): string | null {
  return attempts.map((a) => a.live_at).filter((v): v is string => !!v).sort()[0] ?? null
}

/** The acceptance checks made from this report, with D20's columns when their migration is applied. */
export async function readAcceptanceStories(db: Db, projectId: string, reportId: string): Promise<AcceptanceStoryRow[]> {
  const read = (cols: string) => db.from('qa_stories').select(cols).eq('project_id', projectId).eq('origin_report_id', reportId).limit(ACCEPTANCE_STORIES_MAX)
  let res = await read(`${STORY_COLUMNS}, ${ACCEPTANCE_COLUMNS}`)
  if (res.error?.code === '42703') res = await read(STORY_COLUMNS)
  return (res.data ?? []) as unknown as AcceptanceStoryRow[]
}

/**
 * Runs of the acceptance checks made from this report (`qa_stories.origin_report_id`) that finished
 * at or after `liveAt`, each with its story's runner and address, and for a check made at triage
 * its first result (stamped on the story, so the run cap below can never drop it).
 */
export async function readAcceptanceRuns(db: Db, projectId: string, reportId: string, liveAt: string): Promise<AcceptanceRun[]> {
  const stories = await readAcceptanceStories(db, projectId, reportId)
  const byStory = new Map(stories.map((s) => [s.id, s]))
  if (!byStory.size) return []
  const { data: runs } = await db.from('qa_story_runs').select('story_id, status, finished_at').in('story_id', [...byStory.keys()]).gte('finished_at', liveAt).order('finished_at', { ascending: false }).limit(ACCEPTANCE_RUNS_MAX)
  return ((runs ?? []) as Array<{ story_id: string; status: string | null; finished_at: string | null }>).map((r) => {
    const story = byStory.get(r.story_id)
    const baseline = story ? storyBaseline(story) : undefined
    return {
      status: r.status, finished_at: r.finished_at, provider: story?.browser_provider ?? null, target_url: story?.target_url ?? null,
      ...(baseline !== undefined ? { baseline } : {}),
    }
  })
}

/**
 * The report's linked Sentry issues, oldest link first, with `last_seen_at` (sentry-ingest.ts
 * recordSentryLastSeen) beside `columns`. Read without it while its migration is pending: an issue
 * with no `last_seen_at` is then never quiet.
 */
export async function readSentryLinks(db: Db, projectId: string, reportId: string, columns = 'external_id') {
  const read = (cols: string) =>
    db
      .from('report_external_issues')
      .select(cols)
      .eq('report_id', reportId)
      .eq('project_id', projectId)
      .eq('system', 'sentry')
      .order('created_at', { ascending: true })
      .limit(SENTRY_LINKS_MAX)
  const res = await read(`${columns}, last_seen_at`)
  return res.error?.code === '42703' ? await read(columns) : res
}

/**
 * When the first visit to the app after `liveAt` began. A visit that began before the deploy may
 * still run the old version, and a bot's visit proves nothing: neither counts. Null when there is
 * none or the read failed (fail closed: the bug stays Live). An app that sends no visits is not
 * known to be used, so its bugs wait for a person or an acceptance check.
 */
export async function readFirstVisit(db: Db, projectId: string, liveAt: string): Promise<string | null> {
  const { data } = await db.from('end_user_sessions').select('started_at').eq('project_id', projectId).eq('is_bot', false).gte('started_at', liveAt).order('started_at', { ascending: true }).limit(1)
  return ((data ?? []) as Array<{ started_at: string | null }>)[0]?.started_at ?? null
}

/** `liveConfirmation`'s input from a report row and the reads above. */
export function liveProofInput(
  report: Omit<LiveProofReport, 'id' | 'project_id'>,
  proof: { liveAt: string | null; acceptanceRuns: readonly AcceptanceRun[]; sentryLinks: ReadonlyArray<{ last_seen_at?: string | null }> | null; firstVisitAt: string | null; now?: number },
): LiveProofInput {
  const resolution = (report.custom_metadata as { resolution?: { kind?: unknown; at?: unknown } } | null | undefined)?.resolution
  return {
    status: report.status,
    verified_at: report.verified_at ?? null,
    resolution_kind: typeof resolution?.kind === 'string' ? resolution.kind : null,
    resolution_at: typeof resolution?.at === 'string' ? resolution.at : null,
    live_at: proof.liveAt,
    reopened_at: report.reopened_at ?? null,
    regression_count: report.regression_count ?? null,
    acceptance_runs: proof.acceptanceRuns,
    sentry_links: proof.sentryLinks,
    first_visit_at: proof.firstVisitAt,
    ...(proof.now !== undefined ? { now: proof.now } : {}),
  }
}

// ── The sweep ───────────────────────────────────────────────────────────────

export interface LiveConfirmSummary {
  /** Reports closed as fixed, live, with an acceptance check or a Sentry link. */
  candidates: number
  checked: number
  acceptance: number
  signal: number
  /** Proved, but the row had moved on by write time (left alone). */
  raced: number
}

export interface LiveConfirmDeps {
  now: Date
  /**
   * Runs after a row moved to `verified`: the status-change side effects, never a reporter notice
   * (fix-verifier passes `notifyReporter: false`).
   */
  afterVerified: (report: LiveProofReport, previousStatus: string, confirmation: LiveConfirmation) => void
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

function must<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return (res.data ?? []) as T
}

/**
 * One tick: reports closed as fixed whose fix went live in the last 30 days, and that could ever
 * reach an automatic route (an acceptance check made from them, or a linked Sentry issue quiet for
 * long enough), get their proof read with the bug page's own readers. An acceptance or signal proof
 * moves the row to `verified`. Every failure is per report: one bad read never stops the rest.
 */
export async function sweepLiveConfirmations(db: Db, deps: LiveConfirmDeps): Promise<LiveConfirmSummary> {
  const summary: LiveConfirmSummary = { candidates: 0, checked: 0, acceptance: 0, signal: 0, raced: 0 }
  const nowMs = deps.now.getTime()
  const nowIso = deps.now.toISOString()

  // 1. Reports with a fix that went live lately.
  const since = new Date(nowMs - CONFIRM_LOOKBACK_DAYS * DAY).toISOString()
  const recent = must(await db.from('fix_attempts').select('report_id, live_at').not('live_at', 'is', null).gte('live_at', since).order('live_at', { ascending: false }).limit(CONFIRM_ATTEMPT_SCAN)) as Array<{ report_id: string | null }>
  const ids = [...new Set(recent.map((a) => a.report_id).filter((v): v is string => !!v))]
  if (ids.length === 0) return summary

  // 2. Still closed as fixed, never reopened by a reporter's "not fixed" (liveConfirmation fails closed on it).
  const reports: LiveProofReport[] = []
  const liveAtOf = new Map<string, string>()
  const withStory = new Set<string>()
  const withLink = new Set<string>()
  for (const part of chunk(ids, ID_CHUNK)) {
    const rows = must(await db.from('reports').select('id, project_id, status, verified_at, reopened_at, regression_count, custom_metadata').in('id', part).in('status', ['fixed', 'resolved'])) as LiveProofReport[]
    const open = rows.filter((r) => (r.regression_count ?? 0) === 0)
    if (open.length === 0) continue
    const openIds = open.map((r) => r.id)
    const [attempts, stories, links] = await Promise.all([
      // Every attempt, not only the recent ones: the page takes the earliest live_at of them all.
      db.from('fix_attempts').select('report_id, live_at').in('report_id', openIds).not('live_at', 'is', null),
      db.from('qa_stories').select('origin_report_id').in('origin_report_id', openIds),
      db.from('report_external_issues').select('report_id').in('report_id', openIds).eq('system', 'sentry'),
    ])
    const byReport = new Map<string, Array<{ live_at: string | null }>>()
    for (const a of must(attempts) as Array<{ report_id: string; live_at: string | null }>) {
      const list = byReport.get(a.report_id) ?? []
      list.push(a)
      byReport.set(a.report_id, list)
    }
    for (const s of must(stories) as Array<{ origin_report_id: string }>) withStory.add(s.origin_report_id)
    for (const l of must(links) as Array<{ report_id: string }>) withLink.add(l.report_id)
    for (const r of open) {
      const liveAt = earliestLiveAt(byReport.get(r.id) ?? [])
      if (liveAt) liveAtOf.set(r.id, liveAt)
      reports.push(r)
    }
  }

  // 3. Only those an automatic route could ever confirm: no read is spent on the rest.
  const candidates = reports
    .filter((r) => {
      const liveAt = liveAtOf.get(r.id)
      if (!liveAt) return false
      const reopened = r.reopened_at ? Date.parse(r.reopened_at) : NaN
      if (Number.isFinite(reopened) && reopened >= Date.parse(liveAt)) return false
      return withStory.has(r.id) || (withLink.has(r.id) && nowMs - Date.parse(liveAt) >= SIGNAL_QUIET_MS)
    })
    .sort((a, b) => a.id.localeCompare(b.id))
  summary.candidates = candidates.length
  // More candidates than a batch: start further along each period, so none waits forever behind the rest.
  const start = candidates.length > CONFIRM_BATCH ? (Math.floor(nowMs / ROTATE_MS) * CONFIRM_BATCH) % candidates.length : 0
  const batch = [...candidates.slice(start), ...candidates.slice(0, start)].slice(0, CONFIRM_BATCH)

  // 4. The bug page's proof, then the conditional write.
  for (const r of batch) {
    const liveAt = liveAtOf.get(r.id) as string
    try {
      summary.checked++
      const acceptanceRuns = withStory.has(r.id) ? await readAcceptanceRuns(db, r.project_id, r.id, liveAt) : []
      const links = withLink.has(r.id) ? await readSentryLinks(db, r.project_id, r.id) : { data: [], error: null }
      const confirmation = liveConfirmation(liveProofInput(r, {
        liveAt,
        acceptanceRuns,
        sentryLinks: links.error ? null : ((links.data ?? []) as unknown as Array<{ last_seen_at?: string | null }>),
        firstVisitAt: withLink.has(r.id) ? await readFirstVisit(db, r.project_id, liveAt) : null,
        now: nowMs,
      }))
      if (!confirmation || !AUTO_ROUTES.has(confirmation.by)) continue
      const previousStatus = r.status as string
      const resolution = { kind: confirmation.by, proof: CONFIRMED_BY_LINE[confirmation.by], at: confirmation.at ?? nowIso, live_at: liveAt, by: 'fix-verifier' }
      // Only the row as read: a reporter's "not fixed" keeps status `fixed` but bumps
      // regression_count and stamps reopened_at (mushi_apply_reporter_feedback), so both are pinned too.
      const pinned = db
        .from('reports')
        .update({ status: 'verified', updated_at: nowIso, custom_metadata: { ...(r.custom_metadata ?? {}), resolution } })
        .eq('id', r.id)
        .eq('status', previousStatus)
        .eq('regression_count', 0)
      const { data: moved, error } = await (r.reopened_at ? pinned.eq('reopened_at', r.reopened_at) : pinned.is('reopened_at', null)).select('id')
      if (error) continue
      if (!moved || (moved as unknown[]).length === 0) {
        summary.raced++
        continue
      }
      if (confirmation.by === 'acceptance') summary.acceptance++
      else summary.signal++
      deps.afterVerified(r, previousStatus, confirmation)
    } catch {
      // Read again next tick.
    }
  }
  return summary
}
