/**
 * FILE: packages/server/supabase/functions/_shared/fix-report-truth-load.ts
 * PURPOSE: Load what `deriveReportFixTruths` needs for a set of reports:
 *          the report rows, EVERY attempt on those reports (not just the
 *          ones inside a count window — a merged sibling outside the window
 *          still fixes the report), and which AI providers have a working
 *          key on file now.
 *
 * Callers pick the report ids (usually the reports touched by attempts in
 * their window) and then count with `summarizeFixTruths`.
 */

import { scopeIsOnlyObjection } from './scope-decision.ts'
import {
  deriveReportFixTruths,
  type ReportFixTruth,
  type TruthAttempt,
  type TruthReport,
} from './fix-report-truth.ts'
import { isBugFix } from './upkeep-link.ts'
import { keyStatusRows, type KeyStatusRow } from './byok-scope.ts'
import { readAllPages, type PageCount, type PageResult, readRows } from './paged-read.ts'
import { reportTitle } from './report-display-title.ts'
import type { AskStatus } from './person-changes-status.ts'
import { loadAskStatuses } from './person-changes-db.ts'
import { isHookRefusal, repoCheckBlocks, REPO_CHECK_WINDOW_DAYS, type HookFailureRow, type RepoCheckBlock } from './repo-hook-check.ts'

/** Columns every truth derivation needs from fix_attempts. */
export const TRUTH_ATTEMPT_COLUMNS =
  'id, report_id, project_id, status, pr_url, pr_number, pr_state, merged_at, shipped_at, merged_via_pr_number, check_run_conclusion, ci_infra, failure_category, error, created_at, started_at, completed_at, live_at, live_checked_at, updated_at, auto_decide_checked_at, combined_into, regressed_at'

const ID_CHUNK = 100

/**
 * One window for every fix count: a report is counted when it had a fix
 * attempt in the last 30 days (UTC, today included). The dashboard, /inbox,
 * /fixes, nav badges and project rows all pick their reports through
 * `loadRecentFixTruths`, so a report never ages out of one surface while
 * another still counts it.
 */
export const FIX_TRUTH_WINDOW_DAYS = 30

export function fixTruthWindowStart(now: Date = new Date()): string {
  const since = new Date(now)
  since.setUTCDate(since.getUTCDate() - (FIX_TRUTH_WINDOW_DAYS - 1))
  since.setUTCHours(0, 0, 0, 0)
  return since.toISOString()
}

// Structural type: the Supabase builder is awaited after `.in()` (or after a
// trailing `.limit()`), which keeps this module free of the client import.
type QueryResult = PromiseLike<{ data: unknown[] | null; error?: unknown }>
type WindowRow = { report_id: string; agent?: string | null }
interface TruthDb {
  from: (table: string) => {
    select: (cols: string, opts?: { count?: PageCount }) => {
      in: (col: string, values: string[]) => QueryResult & {
        limit: (n: number) => QueryResult
        or: (filters: string) => {
          order: (col: string) => { range: (from: number, to: number) => PromiseLike<PageResult<WindowRow>> }
        }
      }
    }
  }
}

function groupByReport<A extends { report_id: string }>(attempts: readonly A[]): Map<string, A[]> {
  const out = new Map<string, A[]>()
  for (const a of attempts) {
    const list = out.get(a.report_id)
    if (list) list.push(a)
    else out.set(a.report_id, [a])
  }
  return out
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

export interface ReportTitleRow {
  id: string
  project_id?: string | null
  status?: string | null
  /** A fix that shipped before this is history (fix-report-truth.ts isFixUndone). */
  reopened_at?: string | null
  title?: string | null
  summary?: string | null
  description?: string | null
  /** Set when the report came from a Sentry issue; the Fixes page links to it. */
  sentry_issue_url?: string | null
  /** Coarse product-area label. The reports narrative counts fixes for one area. */
  component?: string | null
}

export interface LoadedFixTruths {
  truths: Map<string, ReportFixTruth>
  reports: Map<string, ReportTitleRow>
  attemptsByReport: Map<string, Array<TruthAttempt & { project_id?: string }>>
  /**
   * The latest AI review verdict per attempt with an open PR (`reviews: true`
   * only): deriveBugState reads it so a PR the review held is never
   * "Ready to review" (live bug page, 2026-12-01).
   */
  reviewVerdicts?: Map<string, string | null>
  /** With `reviews`: the scope note of each attempt whose latest review only objects to scope. */
  scopeNotes?: Map<string, string>
  /** The newest "Ask for changes" per attempt that owns an open PR (`asks: true` only, MB-007). */
  asks?: Map<string, AskStatus>
  /**
   * With `reviews` (the bug_state callers): per report whose newest attempt the repo's own git hook
   * refused, the evidence that the same checks refused other bugs' fixes too (ADR 0131 N3/N4).
   */
  repoChecks?: Map<string, RepoCheckBlock>
}

/** Recent hook-refused runs read per call: bounded, newest first. */
const REPO_CHECK_ROWS = 500

// deno-lint-ignore no-explicit-any
type LooseDb = { from(table: string): any }

/**
 * The repo-check evidence for these reports (repo-hook-check.ts): one bounded read of the last
 * REPO_CHECK_WINDOW_DAYS of failed, hook-refused runs in their projects, only when a report's
 * newest attempt is one. Empty on any error: the bug then keeps Try again, as before.
 *
 * @internal Exported for tests only.
 */
export async function loadRepoCheckBlocks(
  db: LooseDb,
  attemptsByReport: ReadonlyMap<string, ReadonlyArray<TruthAttempt & { project_id?: string }>>,
  now: Date = new Date(),
): Promise<Map<string, RepoCheckBlock>> {
  const latestByReport = new Map<string, TruthAttempt & { project_id?: string }>()
  for (const [rid, list] of attemptsByReport) {
    const newest = [...list].sort((a, b) => Date.parse(b.created_at ?? b.started_at ?? '') - Date.parse(a.created_at ?? a.started_at ?? ''))[0]
    if (newest && (newest.status ?? '').toLowerCase() === 'failed' && isHookRefusal(newest.error)) latestByReport.set(rid, newest)
  }
  const projectIds = [...new Set([...latestByReport.values()].map((a) => a.project_id).filter((v): v is string => Boolean(v)))]
  if (projectIds.length === 0) return new Map()
  const since = new Date(now.getTime() - REPO_CHECK_WINDOW_DAYS * 86_400_000).toISOString()
  try {
    const { data, error } = await db
      .from('fix_attempts')
      .select('report_id, project_id, error, created_at')
      .in('project_id', projectIds)
      .eq('status', 'failed')
      .gte('created_at', since)
      .ilike('error', '%hook steps failed%')
      .order('created_at', { ascending: false })
      .limit(REPO_CHECK_ROWS)
    if (error) return new Map()
    const rowsByProject = new Map<string, HookFailureRow[]>()
    for (const r of (data ?? []) as Array<HookFailureRow & { project_id: string }>) {
      const list = rowsByProject.get(r.project_id)
      if (list) list.push(r)
      else rowsByProject.set(r.project_id, [r])
    }
    const out = new Map<string, RepoCheckBlock>()
    for (const pid of projectIds) {
      const mine = new Map([...latestByReport].filter(([, a]) => a.project_id === pid))
      for (const [rid, block] of repoCheckBlocks(mine, rowsByProject.get(pid) ?? [])) out.set(rid, block)
    }
    return out
  } catch {
    return new Map()
  }
}

/** Attempts whose PR is still open: the only ones a review verdict changes the status of. */
function openPrAttemptIds(attempts: TruthAttempt[]): string[] {
  return attempts.filter((a) => a.pr_url && !a.merged_at && !a.shipped_at && a.pr_state !== 'merged' && a.pr_state !== 'closed').map((a) => a.id)
}

/**
 * Latest verdict per attempt, from fix_reviews rows in any order.
 * @internal Exported for unit tests only.
 */
export function latestReviewVerdicts(rows: ReadonlyArray<{ fix_attempt_id: string; verdict: string | null; created_at: string | null }>): Map<string, string | null> {
  const at = new Map<string, number>()
  const out = new Map<string, string | null>()
  for (const r of rows) {
    const t = Date.parse(r.created_at ?? '') || 0
    if (!out.has(r.fix_attempt_id) || t > (at.get(r.fix_attempt_id) ?? 0)) {
      out.set(r.fix_attempt_id, r.verdict)
      at.set(r.fix_attempt_id, t)
    }
  }
  return out
}

async function loadReviewVerdicts(db: TruthDb, attemptIds: string[]): Promise<{ verdicts: Map<string, string | null>; notes: Map<string, string> }> {
  const rows: Array<{ fix_attempt_id: string; verdict: string | null; created_at: string | null; needs_human_decision?: string | null }> = []
  await Promise.all(
    chunk(attemptIds, ID_CHUNK).map(async (part) => {
      const { data } = await db.from('fix_reviews').select('fix_attempt_id, verdict, created_at, needs_human_decision').in('fix_attempt_id', part)
      for (const r of (data ?? []) as typeof rows) rows.push(r)
    }),
  )
  const verdicts = latestReviewVerdicts(rows)
  // The note of the same row that gave the verdict: the latest one.
  const newest = new Map<string, (typeof rows)[number]>()
  for (const r of rows) {
    const seen = newest.get(r.fix_attempt_id)
    if (!seen || (Date.parse(r.created_at ?? '') || 0) > (Date.parse(seen.created_at ?? '') || 0)) newest.set(r.fix_attempt_id, r)
  }
  const notes = new Map([...newest].filter(([, r]) => scopeIsOnlyObjection(r)).map(([id, r]) => [id, r.needs_human_decision as string]))
  return { verdicts, notes }
}

interface KeyHealth {
  /** Providers with a working key (active, test ok) per project. */
  healthyByProject: Map<string, Set<string>>
  /** Providers with any key on file per project. */
  checkedByProject: Map<string, Set<string>>
  /** Projects whose owner said there is no live site. */
  noLiveSite: Set<string>
}

/** Key health a caller started reading early, and the projects it covers. */
interface PrefetchedKeyHealth {
  projectIds: string[]
  load: Promise<KeyHealth>
}

function emptyKeyHealth(): KeyHealth {
  return { healthyByProject: new Map(), checkedByProject: new Map(), noLiveSite: new Set() }
}

/** Which AI providers each project has a key for, and which of those work. */
async function loadKeyHealth(db: TruthDb, projectIds: string[]): Promise<KeyHealth> {
  const health = emptyKeyHealth()
  const { healthyByProject, checkedByProject } = health
  // A project's own keys and its organization's shared keys (ADR 0023).
  const { data: projRows } = await db.from('projects').select('id, organization_id, no_live_site').in('id', projectIds)
  for (const p of (projRows ?? []) as Array<{ id: string; no_live_site?: boolean | null }>) if (p.no_live_site === true) health.noLiveSite.add(p.id)
  const orgOf = new Map(((projRows ?? []) as Array<{ id: string; organization_id: string | null }>).map((p) => [p.id, p.organization_id]))
  const orgIds = [...new Set([...orgOf.values()].filter((v): v is string => Boolean(v)))]
  // Own, organization (ADR 0023) and owners' universal keys (ADR 0031): the
  // same reads loadIntegrationSignals makes, so a nav-meta fan-out shares them.
  const keys = await keyStatusRows(db as never, projectIds, orgIds)
  const note = (pid: string, k: KeyStatusRow) => {
    const checked = checkedByProject.get(pid) ?? new Set<string>()
    checked.add(k.provider_slug)
    checkedByProject.set(pid, checked)
    if (k.status === 'active' && k.test_status === 'ok') {
      const healthy = healthyByProject.get(pid) ?? new Set<string>()
      healthy.add(k.provider_slug)
      healthyByProject.set(pid, healthy)
    }
  }
  for (const pid of projectIds) {
    for (const k of keys.byProject.get(pid) ?? []) note(pid, k)
    const org = orgOf.get(pid)
    for (const k of org ? (keys.byOrg.get(org) ?? []) : []) note(pid, k)
    for (const k of org ? (keys.universalByOrg.get(org) ?? []) : []) note(pid, k)
  }
  return health
}

export async function loadReportFixTruths(
  db: TruthDb,
  reportIds: Iterable<string>,
  /**
   * `reviews`: also read the review verdicts of open PRs (callers that derive bug_state).
   * `asks`: also read "Ask for changes" on open PRs (callers that derive bug_state, counts included).
   * `keyHealth`: key health already being read for these projects (loadRecentFixTruths starts it
   * beside its window read); used when it covers every project the reports belong to.
   * `titles: true`: the caller shows report titles (the fixes list, the queue's rows), so an
   * untitled report's description is read for reportTitle. Off by default: counting callers (the
   * sidebar badge, Home, /fixes/stats) never need it (one round trip fewer; shell read budget MB-089).
   */
  opts: { reviews?: boolean; asks?: boolean; keyHealth?: PrefetchedKeyHealth; titles?: boolean } = {},
): Promise<LoadedFixTruths> {
  const ids = [...new Set(reportIds)].filter(Boolean)
  const reports = new Map<string, ReportTitleRow>()
  const attempts: Array<TruthAttempt & { project_id?: string }> = []
  if (ids.length === 0) {
    return { truths: new Map(), reports, attemptsByReport: new Map() }
  }

  await Promise.all(
    chunk(ids, ID_CHUNK).map(async (part) => {
      const [repRes, attRes] = await Promise.all([
        db.from('reports').select('id, project_id, status, reopened_at, title, summary, sentry_issue_url, component').in('id', part),
        readRows('fix_attempts', (count) => db.from('fix_attempts').select(TRUTH_ATTEMPT_COLUMNS, { count }).in('report_id', part)),
      ])
      for (const r of (repRes.data ?? []) as ReportTitleRow[]) reports.set(r.id, r)
      for (const a of (attRes.data ?? []) as Array<TruthAttempt & { project_id?: string }>) attempts.push(a)
    }),
  )
  // The description is only the title of a report with no title and no summary (reportTitle), and is
  // about six times its size: read it for those reports alone (egress, 2026-12-02), beside the
  // key-health and review reads, so an untitled report adds no round trip.
  const untitled = !opts.titles ? [] : [...reports.values()].filter((r) => !r.title?.trim() && !r.summary?.trim()).map((r) => r.id)
  const descriptionsRead = Promise.all(
    chunk(untitled, ID_CHUNK).map(async (part) => {
      const { data } = await db.from('reports').select('id, description').in('id', part)
      for (const d of (data ?? []) as Array<{ id: string; description: string | null }>) {
        const r = reports.get(d.id)
        if (r) r.description = d.description
      }
    }),
  )

  // The review verdicts need only the attempts: read them while the key health loads.
  const openIds = opts.reviews ? openPrAttemptIds(attempts) : []
  // A combined fix's ask is on its lead, which may belong to a report outside this read.
  const open = opts.asks ? new Set(openPrAttemptIds(attempts)) : null
  const askIds = open ? attempts.filter((a) => open.has(a.id)).map((a) => a.combined_into ?? a.id) : []
  const asksRead = askIds.length ? loadAskStatuses(db as never, askIds) : Promise.resolve(new Map<string, AskStatus>())
  // A failed review read leaves the verdicts out: the PR then reads as before, never as an error.
  // ADR 0131 N3/N4: does the repo's own check refuse every fix? Read beside the review verdicts.
  const repoChecksRead = opts.reviews ? loadRepoCheckBlocks(db as unknown as LooseDb, groupByReport(attempts)) : Promise.resolve(new Map<string, RepoCheckBlock>())
  const reviewsRead = openIds.length
    ? loadReviewVerdicts(db, openIds).catch(() => ({ verdicts: new Map<string, string | null>(), notes: new Map<string, string>() }))
    : Promise.resolve({ verdicts: new Map<string, string | null>(), notes: new Map<string, string>() })

  const projectIds = [...new Set([...reports.values()].map((r) => r.project_id).filter(Boolean) as string[])]
  const prefetched = opts.keyHealth
  const { healthyByProject, checkedByProject, noLiveSite } =
    projectIds.length === 0
      ? emptyKeyHealth()
      : prefetched && projectIds.every((pid) => prefetched.projectIds.includes(pid))
        ? await prefetched.load
        : await loadKeyHealth(db, projectIds)

  // Derive per project so one project's healthy key never clears another's.
  const truths = new Map<string, ReportFixTruth>()
  const attemptsByReport = new Map<string, Array<TruthAttempt & { project_id?: string }>>()
  for (const a of attempts) {
    const list = attemptsByReport.get(a.report_id)
    if (list) list.push(a)
    else attemptsByReport.set(a.report_id, [a])
  }
  const byProject = new Map<string, Array<TruthAttempt & { project_id?: string }>>()
  for (const a of attempts) {
    const pid = reports.get(a.report_id)?.project_id ?? a.project_id ?? ''
    if (noLiveSite.has(pid)) a.no_live_site = true
    const list = byProject.get(pid)
    if (list) list.push(a)
    else byProject.set(pid, [a])
  }
  const reportsById = new Map<string, TruthReport>([...reports.entries()])
  for (const [pid, list] of byProject) {
    const derived = deriveReportFixTruths({
      attempts: list,
      reportsById,
      healthyKeyProviders: healthyByProject.get(pid),
      checkedKeyProviders: checkedByProject.get(pid),
    })
    for (const [rid, t] of derived) truths.set(rid, t)
  }
  await descriptionsRead
  return {
    truths,
    reports,
    attemptsByReport,
    ...(opts.reviews ? await reviewsRead.then((r) => ({ reviewVerdicts: r.verdicts, scopeNotes: r.notes })) : {}),
    ...(opts.asks ? { asks: await asksRead } : {}),
    ...(opts.reviews ? { repoChecks: await repoChecksRead } : {}),
  }
}

/**
 * The fix truth for every report with an attempt in the shared window, in
 * the given projects. Use this for any fix count shown to a user.
 *
 * In the window: started in it, or shipped in it (`shipped_at` is set by a fix's own merge too). A fix can
 * wait for weeks and then ship inside a batch: read by its start only, Fixes said 43 where 52 had shipped
 * (2026-12-28).
 *
 * `also`: more reports of the same projects to load with them (the Fixes
 * queue's older undecided ones), so they cost no second round of reads.
 * `onReports`: told which reports are about to load, so a caller can read more about them beside it.
 */
export async function loadRecentFixTruths(
  db: TruthDb,
  projectIds: string[],
  now: Date = new Date(),
  { also, onReports, ...opts }: { reviews?: boolean; asks?: boolean; titles?: boolean; also?: Promise<string[]>; onReports?: (ids: string[]) => void } = {},
): Promise<LoadedFixTruths> {
  if (projectIds.length === 0) {
    return { truths: new Map(), reports: new Map(), attemptsByReport: new Map() }
  }
  // The key-health reads (projects, then the three key scopes) depend only on the projects, so
  // they run beside the window read and the report reads instead of after them: 3 round trips
  // where there were 5 or 6 (Server-Timing `fixes` was 427-1116 ms of /admin/projects).
  const keyHealth: PrefetchedKeyHealth = { projectIds, load: loadKeyHealth(db, projectIds) }
  const since = fixTruthWindowStart(now)
  // Read only if the window has reports; never an unhandled rejection when it has none.
  keyHealth.load.catch(() => {})
  // Every page: one read stops at 1,000 attempts, so a page of ten apps said "stopped on 1 report" for an app
  // whose own page said 24 (2027-01-02). Up to 1,000 attempts it is one round trip, as before.
  const [{ rows }, more] = await Promise.all([
    readAllPages<WindowRow>(
      (from, to, count) => db
        .from('fix_attempts')
        .select('report_id, agent', { count })
        .in('project_id', projectIds)
        .or(`created_at.gte.${since},shipped_at.gte.${since}`)
        .order('id')
        .range(from, to),
      { what: 'fix attempts', maxRows: 20_000 },
      // As before: a failed window read leaves the fix counts empty, it does not take the page down.
    ).catch(() => ({ rows: [] as WindowRow[] })),
    also ?? [],
  ])
  const recent = rows.filter(isBugFix).map((r) => r.report_id)
  const ids = [...new Set([...recent, ...more])]
  onReports?.(ids)
  return loadReportFixTruths(db, ids, { ...opts, keyHealth })
}

export interface FailedFixPreview {
  id: string
  report_id: string
  error_head: string | null
  report_title: string | null
}

/**
 * The newest failing attempt of each `failed` report, newest first —
 * the "what needs attention" preview on the dashboard and project rows.
 */
export function failedFixPreviews(
  loaded: LoadedFixTruths,
  opts: { projectId?: string; limit?: number } = {},
): FailedFixPreview[] {
  const rows: Array<FailedFixPreview & { at: number }> = []
  for (const t of loaded.truths.values()) {
    if (t.state !== 'failed' || !t.latestAttemptId) continue
    const report = loaded.reports.get(t.reportId)
    if (opts.projectId && report?.project_id !== opts.projectId) continue
    const attempt = loaded.attemptsByReport.get(t.reportId)?.find((a) => a.id === t.latestAttemptId)
    rows.push({
      id: t.latestAttemptId,
      report_id: t.reportId,
      error_head: attempt?.error ? attempt.error.split('\n')[0].slice(0, 160) : null,
      report_title: reportTitle(report),
      at: Date.parse(attempt?.created_at ?? '') || 0,
    })
  }
  rows.sort((a, b) => b.at - a.at)
  return rows.slice(0, opts.limit ?? 3).map(({ at: _at, ...rest }) => rest)
}
