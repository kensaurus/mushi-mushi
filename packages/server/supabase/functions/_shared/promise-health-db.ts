/**
 * FILE: packages/server/supabase/functions/_shared/promise-health-db.ts
 * PURPOSE: The reads behind promise health (promise-health.ts, owner's review 2026-12-09 P1-8).
 *          Service client only, called after the route checked project access: `report_repair`,
 *          `fix_decisions` and `cron_runs` are service-role reads. Every part fails on its own:
 *          a failed read becomes null, and its metrics say Not checked.
 *
 *   reports             the Bugs list's rows for the last 7 days, exactly as Home's "Where flow
 *                       breaks" coverage line counts them (api/routes/experience-heat.ts): bugs
 *                       lane, not dismissed, real reports (open-bugs.ts REAL_REPORT_OR_FILTER),
 *                       from the same window start (report-list-filters.ts reportWindowStartIso);
 *                       `eb_primary`, `experience->>source`, `experience->>intent` and the stored
 *                       `reporter_kind` (whose reports: promise-health.ts inAudience). So the
 *                       breakdown coverage here and on Home is one number.
 *   report_repair       repairs or "fixed" notices in the last 30 days (the view, 20261215100000)
 *   fix supervision     loadFixSupervision (fix-supervision.ts), the Fixes queue's own numbers,
 *                       plus which shipped fixes were high risk and whether a person read each
 *                       first (the same rule, summarizeSupervision). Risk is the stored contract's
 *                       (`fix_attempts.expectation->>risk`), else the fix's recorded file list's by
 *                       the same rule (expectation-contract.ts fixRisk; review r3: the contract was
 *                       missing on every fix shipped in 30 days); a fix with neither is unclassified
 *   judge grades        classification_evaluations, last 14 days (the grader's window), the breakdown grade with the
 *                       graded report's breakdown source now; and last 14 days, every grade's
 *                       classification_agreed (the Judge page's header)
 *   held ships          fixes shipped in the last 30 days (fix_attempts.shipped_at): whether inside
 *                       a batch PR, the latest finished AI review verdict (fix_reviews, by
 *                       completed_at, as fix-merge.ts reads it) and a person's hold decision
 *                       (fix_hold_decisions, D22: a console session's "fine" on that head)
 *   user closes         end users' reports dismissed in the last 30 days, and whether a close
 *                       message was sent (reporter_notifications)
 *   nightly fit         fix_outcome_strata (all apps) and its newest cron_runs row
 *   rage sessions       app sessions of the last 7 days (app-sessions.ts: today and the 6 days
 *                       before, not bots), all and those whose SDK counted rage clicks
 *   own displays        only when asked (the Mushi Mushi app itself, review r7 S1): the newest
 *                       signed-in Screens check in 14 days whose causes were grouped, and its
 *                       findings that are open reports (by pattern_key, as Screens files and
 *                       refreshes them) with eb_primary 'mis', split into first reads and checked
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { REAL_REPORT_OR_FILTER } from './open-bugs.ts'
import { reportWindowStartIso } from './report-list-filters.ts'
import { readRageCounts, SESSION_WEEK_DAYS } from './app-sessions.ts'
import { laneForKind } from './report-signal.ts'
import { loadFixSupervision, loadVerifiedIds, summarizeSupervision } from './fix-supervision.ts'
import { storedBreakdownAgreed } from './judge-breakdown.ts'
import type { AmbiguousRefusalEvidence } from './fix-outcome-strata.ts'
import { JUDGE_AGREEMENT_DAYS, type JudgeGradeRow } from './judge-agreement.ts'
import { fixRisk } from './expectation-contract.ts'
import { OWN_DISPLAYS_DAYS, sourceSplit, type HealthCloseRow, type HealthRageSessions, type HealthRepairRow, type HealthReportRow, type HealthShipRow, type LookedAgain, type OwnDisplaysInput, type PromiseHealthInputs } from './promise-health.ts'
import { HOLD_DECISION_COLUMNS, HOLD_DECISION_TABLE, holdDecisionFromRow, type HoldDecision } from './fold-holds.ts'

const DAY_MS = 86_400_000
const REPORT_DAYS = 7
const REPAIR_DAYS = 30
const SUPERVISION_DAYS = 30
const CLOSE_DAYS = 30
const SESSION_DAYS = SESSION_WEEK_DAYS
const PAGE = 1000
/** At most this many reports are read; past it the shares are over the newest MAX_REPORTS. */
const MAX_REPORTS = 5000
const ID_CHUNK = 100

function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

async function readReports(db: SupabaseClient, projectId: string, since: string): Promise<HealthReportRow[] | null> {
  const rows: HealthReportRow[] = []
  for (let from = 0; from < MAX_REPORTS; from += PAGE) {
    const { data, error } = await db
      .from('reports')
      .select('eb_primary, eb_source:experience->>source, intent:experience->>intent, inp:performance_metrics->>inp, lcp:performance_metrics->>lcp, cls:performance_metrics->>cls, reporter_kind, created_at')
      .eq('project_id', projectId)
      .eq('lane', laneForKind('bugs'))
      .neq('status', 'dismissed')
      .gte('created_at', since)
      .or(REAL_REPORT_OR_FILTER)
      .order('created_at', { ascending: false })
      .range(from, from + PAGE - 1)
    if (error) return null
    const page = (data ?? []) as unknown as HealthReportRow[]
    rows.push(...page)
    if (page.length < PAGE) break
  }
  return rows
}

async function readRepair(db: SupabaseClient, projectId: string, since: string): Promise<HealthRepairRow[] | null> {
  const { data, error } = await db
    .from('report_repair')
    .select('report_id, initiator, path, visibility, repaired_at, shipped_at, live_at, told_fixed_at')
    .eq('project_id', projectId)
    .or(`repaired_at.gte.${since},told_fixed_at.gte.${since}`)
    .limit(5000)
  return error ? null : ((data ?? []) as HealthRepairRow[])
}

/**
 * ADR 0139: the shipped reports a person or a re-check confirmed, by their status now (`verified`; a
 * reopen moves it off). Live 2026-12-16: `reports.verified_at` was never written (the team's and the
 * re-checks' routes set the status only), so a time read counted 0 of 74. Value: verified_at when the
 * reporter's own route wrote it, else ''.
 */
async function readVerifiedAt(db: SupabaseClient, repair: readonly HealthRepairRow[]): Promise<Map<string, string> | null> {
  const ids = [...new Set(repair.filter((r) => r.report_id && r.shipped_at).map((r) => r.report_id as string))]
  const out = new Map<string, string>()
  for (const part of chunk(ids, ID_CHUNK)) {
    const { data, error } = await db.from('reports').select('id, verified_at').in('id', part).eq('status', 'verified')
    if (error) return null
    for (const r of (data ?? []) as Array<{ id: string; verified_at: string | null }>) out.set(r.id, r.verified_at ?? '')
  }
  return out
}

/**
 * ADR 0139, owner's recheck 2026-12-16: "5 of 74 confirmed" read as 69 failures. Of the shipped fixes
 * nobody confirmed, the ones something DID look at after they went live, and it did not confirm them,
 * by the same routes that can confirm (liveConfirmation, assessment.ts):
 *   came_back    the report was reopened after the fix went live, or the reporter said "not fixed";
 *   check_ran    an acceptance check made from the report finished after it went live;
 *   still_seen   a linked Sentry issue was seen again after it went live.
 * Every other one has had no chance yet: not live, nobody answered, and no check ran. Asking the
 * reporter is not a look: an unanswered question confirms and denies nothing. Null when unread.
 */
async function readLookedAgain(db: SupabaseClient, projectId: string, repair: readonly HealthRepairRow[], verified: ReadonlyMap<string, string>): Promise<Map<string, LookedAgain> | null> {
  const live = new Map<string, string>()
  for (const r of repair) if (r.report_id && r.shipped_at && r.live_at && !verified.has(r.report_id)) live.set(r.report_id, r.live_at)
  const out = new Map<string, LookedAgain>()
  const after = (at: string | null | undefined, id: string) => !!at && Date.parse(at) >= Date.parse(live.get(id)!)
  for (const part of chunk([...live.keys()], ID_CHUNK)) {
    const [reports, stories, links] = await Promise.all([
      db.from('reports').select('id, reopened_at, regression_count').in('id', part),
      db.from('qa_stories').select('id, origin_report_id').eq('project_id', projectId).in('origin_report_id', part).limit(PAGE),
      db.from('report_external_issues').select('report_id, last_seen_at').eq('project_id', projectId).eq('system', 'sentry').in('report_id', part).limit(PAGE),
    ])
    if (reports.error || stories.error || links.error) return null
    for (const l of (links.data ?? []) as Array<{ report_id: string; last_seen_at: string | null }>) if (after(l.last_seen_at, l.report_id)) out.set(l.report_id, 'still_seen')
    const reportOf = new Map(((stories.data ?? []) as Array<{ id: string; origin_report_id: string }>).map((s) => [s.id, s.origin_report_id]))
    for (const ids of chunk([...reportOf.keys()], ID_CHUNK)) {
      const runs = await db.from('qa_story_runs').select('story_id, finished_at').in('story_id', ids).in('status', ['passed', 'failed']).order('finished_at', { ascending: false }).limit(PAGE)
      if (runs.error) return null
      for (const r of (runs.data ?? []) as Array<{ story_id: string; finished_at: string | null }>) {
        const id = reportOf.get(r.story_id)!
        if (after(r.finished_at, id)) out.set(id, 'check_ran')
      }
    }
    // Last, so it wins: a person saying it came back says more than any check.
    for (const r of (reports.data ?? []) as Array<{ id: string; reopened_at: string | null; regression_count: number | null }>) {
      if (after(r.reopened_at, r.id) || (r.regression_count ?? 0) > 0) out.set(r.id, 'came_back')
    }
  }
  return out
}

/**
 * High-risk fixes shipped in the window and how many had no person's read before the decision,
 * counted by summarizeSupervision over only those fixes, so "read" means what the Fixes strip means.
 * Also how many shipped fixes nobody read whose risk is unknown (no contract, no file list): one of
 * them could be high risk, so a zero beside them is not a measurement (review r3).
 */
async function readHighRisk(db: SupabaseClient, projectId: string, since: string, now: number): Promise<{ high: PromiseHealthInputs['highRisk']; lastAt: string | null }> {
  // Every fix shipped in the window, not only those with a merge or fold decision: a batch ship
  // writes none, so this read "1 of 1" while 78 fixes shipped (console walk r8, 2026-12-11, #2).
  const [decisions, ships] = await Promise.all([
    db
      .from('fix_decisions')
      .select('fix_attempt_id, decision, decided_by_kind, actor_evidence, decided_at')
      .eq('project_id', projectId)
      .gte('decided_at', since)
      .order('decided_at', { ascending: false })
      .limit(2000),
    db.from('fix_attempts').select('id, shipped_at').eq('project_id', projectId).gte('shipped_at', since).order('shipped_at', { ascending: false }).limit(2000),
  ])
  if (decisions.error || ships.error) return { high: null, lastAt: null }
  const rows = (decisions.data ?? []) as Array<{ fix_attempt_id: string; decision: string; decided_by_kind: string; actor_evidence: string | null; decided_at: string }>
  const shipRows = (ships.data ?? []) as Array<{ id: string; shipped_at: string | null }>
  const lastAt = [rows[0]?.decided_at, shipRows[0]?.shipped_at].filter((t): t is string => !!t).sort().pop() ?? null
  const shippedIds = [...new Set([...rows.filter((d) => d.decision === 'merged' || d.decision === 'folded').map((d) => d.fix_attempt_id), ...shipRows.map((a) => a.id)])]
  if (shippedIds.length === 0) return { high: { shipped: 0, unread: 0, unclassified: 0 }, lastAt }
  const risks = await Promise.all(chunk(shippedIds, ID_CHUNK).map((part) => db.from('fix_attempts').select('id, risk:expectation->>risk, files_changed').in('id', part)))
  if (risks.some((r) => r.error)) return { high: null, lastAt }
  const riskOf = new Map<string, ReturnType<typeof fixRisk>>()
  for (const a of risks.flatMap((r) => (r.data ?? []) as Array<{ id: string; risk: string | null; files_changed: Array<string | null> | null }>)) {
    riskOf.set(a.id, fixRisk(a.risk, a.files_changed))
  }
  const highIds = new Set(shippedIds.filter((id) => riskOf.get(id) === 'high'))
  // A fix the read did not return (deleted since) is unclassified too.
  const unknownIds = new Set(shippedIds.filter((id) => (riskOf.get(id) ?? null) === null))
  if (highIds.size === 0 && unknownIds.size === 0) return { high: { shipped: 0, unread: 0, unclassified: 0 }, lastAt }
  // Attention from before the window can still be the read that preceded a decision in it.
  const attentionSince = new Date(now - 2 * SUPERVISION_DAYS * DAY_MS).toISOString()
  const attention = await Promise.all(chunk([...highIds, ...unknownIds], ID_CHUNK).map((part) =>
    db.from('fix_attention_events')
      .select('fix_attempt_id, source, actor_kind, dwell_bucket, state, at')
      .eq('project_id', projectId)
      .eq('actor_kind', 'person')
      .in('fix_attempt_id', part)
      .gte('at', attentionSince)
      .limit(5000)))
  // R4-2: a console view counts as a read only for a fix a verified person decided (fix-supervision.ts).
  const verifiedIds = await loadVerifiedIds(db, projectId, rows)
  const attentionRows = attention.some((r) => r.error) || !verifiedIds
    ? null
    : attention.flatMap((r) => (r.data ?? []) as Array<{ fix_attempt_id: string; source: string; actor_kind: string; dwell_bucket: string | null; state: string | null; at: string }>)
  const high = summarizeSupervision(rows.filter((d) => highIds.has(d.fix_attempt_id)), attentionRows, null, null, verifiedIds, shipRows.filter((a) => highIds.has(a.id)))
  const unknown = summarizeSupervision(rows.filter((d) => unknownIds.has(d.fix_attempt_id)), attentionRows, null, null, verifiedIds, shipRows.filter((a) => unknownIds.has(a.id)))
  return { high: { shipped: high.shipped, unread: high.shippedUnread, unclassified: unknown.shippedUnread }, lastAt }
}

/**
 * The week's breakdown grades, each with its report's breakdown source as it is now (the grade
 * stores the graded code, not who gave it). A failed source read leaves the source unknown, which
 * counts as a first read: never as checked.
 */
async function readGrades(db: SupabaseClient, projectId: string, since: string): Promise<Array<{ created_at: string; agreed: boolean; source: string | null; reporter_kind: string | null }> | null> {
  const { data, error } = await db
    .from('classification_evaluations')
    .select('created_at, report_id, eb_agreed:suggested_correction->breakdown->agreed')
    .eq('project_id', projectId)
    .gte('created_at', since)
    .limit(5000)
  if (error) return null
  const graded: Array<{ created_at: string; agreed: boolean; report_id: string | null }> = []
  for (const r of (data ?? []) as Array<{ created_at: string; report_id?: string | null; eb_agreed?: unknown }>) {
    const agreed = storedBreakdownAgreed(r.eb_agreed)
    if (agreed !== null) graded.push({ created_at: r.created_at, agreed, report_id: r.report_id ?? null })
  }
  const ids = [...new Set(graded.map((g) => g.report_id).filter((v): v is string => !!v))]
  const sources = new Map<string, { eb_source: string | null; reporter_kind: string | null }>()
  const parts = await Promise.all(chunk(ids, ID_CHUNK).map((part) =>
    db.from('reports').select('id, eb_source:experience->>source, reporter_kind').eq('project_id', projectId).in('id', part)))
  for (const r of parts.flatMap((x) => (x.error ? [] : (x.data ?? []) as Array<{ id: string; eb_source: string | null; reporter_kind?: string | null }>))) {
    sources.set(r.id, { eb_source: r.eb_source, reporter_kind: r.reporter_kind ?? null })
  }
  // A grade whose report was not read has no known writer: Everyone counts it, Your users does not.
  return graded.map((g) => {
    const r = g.report_id ? sources.get(g.report_id) : undefined
    return { created_at: g.created_at, agreed: g.agreed, source: r?.eb_source ?? null, reporter_kind: r?.reporter_kind ?? null }
  })
}

/**
 * Every fix shipped since `since`, in pages, as fold-holds.ts HeldShipRow (N6). Only batch ships read
 * their reviews (the newest finished one, by completed_at) and their hold decisions
 * (fix_hold_decisions, D22): a person's "fine" from a console session on the shipped head counts.
 * A failed read of either is null (Not checked), never "nobody decided".
 */
async function readHeldShips(db: SupabaseClient, projectId: string, since: string): Promise<HealthShipRow[] | null> {
  const shipped: Array<{ id: string; pr_number: number | null; merged_via_pr_number: number | null; shipped_at: string | null; commit_sha: string | null }> = []
  for (let from = 0; from < MAX_REPORTS; from += PAGE) {
    const { data, error } = await db
      .from('fix_attempts')
      .select('id, pr_number, merged_via_pr_number, shipped_at, commit_sha')
      .eq('project_id', projectId)
      .gte('shipped_at', since)
      .order('shipped_at', { ascending: false })
      .range(from, from + PAGE - 1)
    if (error) return null
    const page = (data ?? []) as typeof shipped
    shipped.push(...page)
    if (page.length < PAGE) break
  }
  // Inside a batch: shipped through another PR (a null pr_number counts as another).
  const inBatch = (a: (typeof shipped)[number]) => a.merged_via_pr_number != null && a.merged_via_pr_number !== a.pr_number
  const batchIds = shipped.filter(inBatch).map((a) => a.id)
  const verdicts = new Map<string, { verdict: string; at: number }>()
  const decisions = new Map<string, HoldDecision>()
  if (batchIds.length > 0) {
    const [reviews, holds] = await Promise.all([
      Promise.all(chunk(batchIds, ID_CHUNK).map((part) =>
        db.from('fix_reviews')
          .select('fix_attempt_id, verdict, completed_at')
          .in('fix_attempt_id', part)
          .eq('status', 'completed')
          .not('verdict', 'is', null)
          .limit(PAGE))),
      Promise.all(chunk(batchIds, ID_CHUNK).map((part) =>
        db.from(HOLD_DECISION_TABLE)
          .select(HOLD_DECISION_COLUMNS)
          .in('fix_attempt_id', part)
          .limit(PAGE))),
    ])
    if (reviews.some((r) => r.error) || holds.some((r) => r.error)) return null
    for (const r of reviews.flatMap((x) => (x.data ?? []) as Array<{ fix_attempt_id: string; verdict: string | null; completed_at: string | null }>)) {
      if (!r.verdict) continue
      const at = Date.parse(r.completed_at ?? '') || 0
      const seen = verdicts.get(r.fix_attempt_id)
      if (!seen || at > seen.at) verdicts.set(r.fix_attempt_id, { verdict: r.verdict, at })
    }
    for (const row of holds.flatMap((x) => (x.data ?? []) as Array<Record<string, unknown>>)) {
      const d = holdDecisionFromRow(row)
      if (d && typeof row.fix_attempt_id === 'string') decisions.set(row.fix_attempt_id, d)
    }
  }
  return shipped.map((a) => ({
    attemptId: a.id,
    prNumber: a.pr_number,
    mergedViaPrNumber: a.merged_via_pr_number,
    shippedAt: a.shipped_at,
    verdict: verdicts.get(a.id)?.verdict ?? null,
    headSha: a.commit_sha,
    decision: decisions.get(a.id) ?? null,
  }))
}

/**
 * Every grade since `since`, newest first, in pages (PostgREST answers at most 1,000 rows a
 * request): the rows the Judge page's header counts (api/routes/judge.ts readAgreementRows).
 */
async function readJudgeGrades(db: SupabaseClient, projectId: string, since: string): Promise<JudgeGradeRow[] | null> {
  const rows: JudgeGradeRow[] = []
  for (let from = 0; from < MAX_REPORTS; from += PAGE) {
    const { data, error } = await db
      .from('classification_evaluations')
      .select('created_at, classification_agreed, report_id')
      .eq('project_id', projectId)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .range(from, from + PAGE - 1)
    if (error) return null
    const page = (data ?? []) as JudgeGradeRow[]
    rows.push(...page)
    if (page.length < PAGE) break
  }
  return rows
}

/** Reporter messages that tell the reporter their report was closed without a fix. */
const CLOSE_NOTICE_TYPES = ['dismissed', 'closed', 'duplicate_linked'] as const

/**
 * End users' reports (`reporter_kind = 'end_user'`, reporter-kind.ts) closed without a fix
 * (`dismissed`; `resolved` and `fixed` are fixes) since `since`, and whether the reporter was sent
 * a message about it. `closed_at` is stamped by reports_stamp_close since 2026-12-02; an older
 * close falls back to its expiry's time (custom_metadata.expired.at), then its last update.
 * Told: a `sent` reporter_notifications row of type dismissed or closed, or duplicate_linked for a
 * duplicate close. A held or discarded message was not seen. (reporter_notifications_archive holds
 * only messages addressed to no reachable reporter, moved out once on 2026-12-02: not read.)
 */
async function readUserCloses(db: SupabaseClient, projectId: string, since: string): Promise<HealthCloseRow[] | null> {
  const { data, error } = await db
    .from('reports')
    .select('id, closed_reason, closed_at, updated_at, expired_at:custom_metadata->expired->>at')
    .eq('project_id', projectId)
    .eq('reporter_kind', 'end_user')
    .eq('status', 'dismissed')
    .or(`closed_at.gte.${since},and(closed_at.is.null,updated_at.gte.${since})`)
    .limit(PAGE)
  if (error) return null
  const rows = (data ?? []) as Array<{ id: string; closed_reason: string | null; closed_at: string | null; updated_at: string | null; expired_at: string | null }>
  if (rows.length === 0) return []
  const notices = await Promise.all(chunk(rows.map((r) => r.id), ID_CHUNK).map((part) =>
    db.from('reporter_notifications')
      .select('report_id, notification_type')
      .eq('project_id', projectId)
      .eq('status', 'sent')
      .in('notification_type', [...CLOSE_NOTICE_TYPES])
      .in('report_id', part)
      .limit(5000)))
  if (notices.some((n) => n.error)) return null
  const told = new Map<string, Set<string>>()
  for (const n of notices.flatMap((x) => (x.data ?? []) as Array<{ report_id: string; notification_type: string }>)) {
    const set = told.get(n.report_id) ?? new Set<string>()
    set.add(n.notification_type)
    told.set(n.report_id, set)
  }
  return rows.map((r) => {
    const types = told.get(r.id)
    const toldIt = !!types && (types.has('dismissed') || types.has('closed') || (r.closed_reason === 'duplicate' && types.has('duplicate_linked')))
    return { closed_reason: r.closed_reason, closed_at: r.closed_at ?? r.expired_at ?? r.updated_at, told: toldIt }
  })
}

/**
 * N2's rage-click input: Signals' reader (app-sessions.ts readRageCounts) over the same window,
 * so "27 visits" here and "23 of 942 sessions" there cannot count different weeks (review r8 #13).
 * `sessions` is the visits that counted rage taps; `allSessions` every app session in the window.
 */
async function readRageSessions(db: SupabaseClient, projectId: string, since: string): Promise<HealthRageSessions | null> {
  const c = await readRageCounts(db, [projectId], since)
  return c ? { windowDays: SESSION_DAYS, sessions: c.counted, allSessions: c.sessions, rageClicks: c.rageClicks, lastAt: c.lastAt } : null
}

/** A report closed for good: its finding no longer shows on the screen it was about. */
const CLOSED_REPORT_STATUSES = ['dismissed', 'fixed', 'resolved', 'verified'] as const
/** Signed-in checks looked at to find the newest one whose causes were grouped. */
const OWN_DISPLAYS_RUNS = 20

/**
 * N4's own displays (review r7 S1): the newest finished signed-in Screens check (ux_runs kind
 * scorecard, has_account true) in OWN_DISPLAYS_DAYS days whose causes were grouped
 * (`counts.causes_found` set: a check that stopped before grouping measured nothing), and how many
 * of its findings are open reports with eb_primary 'mis'. A finding is matched to its report by
 * pattern_key, as Screens files a new cause and refreshes an open one.
 */
async function readOwnDisplays(db: SupabaseClient, projectId: string, since: string): Promise<OwnDisplaysInput | null> {
  const { data, error } = await db
    .from('ux_runs')
    .select('local_run_id, started_at, counts, findings')
    .eq('project_id', projectId)
    .eq('kind', 'scorecard')
    .eq('status', 'done')
    .eq('has_account', true)
    .gte('started_at', since)
    .order('started_at', { ascending: false })
    .limit(OWN_DISPLAYS_RUNS)
  if (error) return null
  const runs = (data ?? []) as Array<{ local_run_id: string; started_at: string; counts: { causes_found?: unknown } | null; findings: unknown }>
  const run = runs.find((r) => typeof r.counts?.causes_found === 'number')
  if (!run) return { run: null, openMismatch: 0, split: { first_read: 0, checked: 0 } }
  const keys = [...new Set((Array.isArray(run.findings) ? run.findings : [])
    .map((f) => (f && typeof f === 'object' ? (f as { patternKey?: unknown }).patternKey : null))
    .filter((k): k is string => typeof k === 'string' && k.length > 0))]
  const findings = Array.isArray(run.findings) ? run.findings.length : 0
  const open: Array<{ eb_source: string | null }> = []
  for (const part of chunk(keys, ID_CHUNK)) {
    const { data: rows, error: e } = await db
      .from('reports')
      .select('id, eb_source:experience->>source')
      .eq('project_id', projectId)
      .eq('eb_primary', 'mis')
      .in('pattern_key', part)
      .not('status', 'in', `(${CLOSED_REPORT_STATUSES.join(',')})`)
      .limit(PAGE)
    if (e) return null
    open.push(...((rows ?? []) as Array<{ eb_source?: string | null }>).map((r) => ({ eb_source: r.eb_source ?? null })))
  }
  return { run: { localRunId: run.local_run_id, at: run.started_at, findings }, openMismatch: open.length, split: sourceSplit(open.map((r) => ({ source: r.eb_source }))) }
}

/**
 * r4 P0-1: verified "fine" decisions on high-risk held fixes in the window, and whether each was a read
 * (read_via 'console' or 'github_review'; 'none' was given without opening the diff). Rows from before
 * read_via existed (null) are left out: nobody knows whether they were read.
 */
async function readHighRiskFines(db: SupabaseClient, projectId: string, since: string): Promise<PromiseHealthInputs['highRiskFines']> {
  const { data, error } = await db
    .from(HOLD_DECISION_TABLE)
    .select('fix_attempt_id, decided_at, read_via')
    .eq('project_id', projectId)
    .eq('outcome', 'fine')
    .eq('evidence', 'person_verified')
    .in('read_via', ['console', 'github_review', 'none'])
    .gte('decided_at', since)
    .limit(PAGE)
  if (error) return null
  return ((data ?? []) as Array<{ decided_at: string; read_via: string }>).map((r) => ({ decided_at: r.decided_at, read: r.read_via !== 'none' }))
}

/** r4 P1-6: the owner's targets; null each when unset, null when the read failed (before the migration too). */
async function readOwnerTargets(db: SupabaseClient, projectId: string): Promise<PromiseHealthInputs['ownerTargets']> {
  const { data, error } = await db
    .from('project_settings')
    .select('verified_decision_target_high, verified_decision_target_other')
    .eq('project_id', projectId)
    .maybeSingle()
  if (error) return null
  const row = (data ?? {}) as { verified_decision_target_high?: number | string | null; verified_decision_target_other?: number | string | null }
  const num = (v: unknown) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)
  return { high: num(row.verified_decision_target_high), other: num(row.verified_decision_target_other) }
}

async function readStrata(db: SupabaseClient): Promise<PromiseHealthInputs['strata']> {
  const { data, error } = await db.from('fix_outcome_strata').select('fitted_at')
  if (error) return null
  const rows = (data ?? []) as Array<{ fitted_at: string | null }>
  const fittedAt = rows.map((r) => r.fitted_at).filter((v): v is string => !!v).sort().at(-1) ?? null
  return { kinds: rows.length, fittedAt }
}

async function readAmbiguousRefusal(db: SupabaseClient): Promise<PromiseHealthInputs['ambiguousRefusal']> {
  const { data, error } = await db
    .from('cron_runs')
    .select('finished_at, metadata')
    .eq('job_name', 'fix-outcome-strata')
    .eq('status', 'success')
    .order('finished_at', { ascending: false })
    .limit(1)
  if (error) return null
  const row = ((data ?? []) as Array<{ finished_at: string | null; metadata?: { ambiguousRefusal?: AmbiguousRefusalEvidence } | null }>)[0]
  // A run from before the evidence was stored has none: the metric then says Not checked.
  return { evidence: row?.metadata?.ambiguousRefusal ?? null, at: row?.finished_at ?? null }
}

/**
 * Everything promise health reads for one app. Never throws: a failed part is null.
 * `ownDisplays`: also read N4's own displays (the console asks only on the Mushi Mushi app itself).
 */
export async function loadPromiseHealthInputs(db: SupabaseClient, projectId: string, now = new Date(), opts: { ownDisplays?: boolean } = {}): Promise<PromiseHealthInputs> {
  const t = now.getTime()
  const iso = (days: number) => new Date(t - days * DAY_MS).toISOString()
  const safe = <T>(p: Promise<T>, fallback: T) => p.catch(() => fallback)
  const [reports, repair, supervision, high, grades, judgeGrades, userCloses, heldShips, strata, ambiguousRefusal, rageSessions, ownDisplays, highRiskFines, ownerTargets] = await Promise.all([
    safe(readReports(db, projectId, reportWindowStartIso(REPORT_DAYS, now)), null),
    safe(readRepair(db, projectId, iso(REPAIR_DAYS)), null),
    safe(loadFixSupervision(db, projectId, now), null),
    safe(readHighRisk(db, projectId, iso(SUPERVISION_DAYS), t), { high: null, lastAt: null }),
    // The grader's window, as the Judge header and the diagnosis agreement (review r8 follow-up).
    safe(readGrades(db, projectId, iso(JUDGE_AGREEMENT_DAYS)), null),
    safe(readJudgeGrades(db, projectId, iso(JUDGE_AGREEMENT_DAYS)), null),
    safe(readUserCloses(db, projectId, iso(CLOSE_DAYS)), null),
    safe(readHeldShips(db, projectId, iso(SUPERVISION_DAYS)), null),
    safe(readStrata(db), null),
    safe(readAmbiguousRefusal(db), null),
    safe(readRageSessions(db, projectId, reportWindowStartIso(SESSION_DAYS, now)), null),
    opts.ownDisplays ? safe(readOwnDisplays(db, projectId, iso(OWN_DISPLAYS_DAYS)), null) : Promise.resolve(undefined),
    safe(readHighRiskFines(db, projectId, iso(SUPERVISION_DAYS)), null),
    safe(readOwnerTargets(db, projectId), null),
  ])
  const verifiedAt = repair ? await safe(readVerifiedAt(db, repair), null) : null
  return {
    reports,
    reportsWindowDays: REPORT_DAYS,
    repair,
    repairWindowDays: REPAIR_DAYS,
    verifiedAt,
    lookedAgain: repair && verifiedAt ? await safe(readLookedAgain(db, projectId, repair, verifiedAt), null) : null,
    supervision,
    highRisk: high.high,
    decisionsLastAt: high.lastAt,
    breakdownGrades: grades,
    judgeGrades,
    judgeWindowDays: JUDGE_AGREEMENT_DAYS,
    userCloses,
    closeWindowDays: CLOSE_DAYS,
    heldShips,
    strata,
    ambiguousRefusal,
    rageSessions,
    highRiskFines,
    ownerTargets,
    ...(ownDisplays === undefined ? {} : { ownDisplays }),
  }
}
