// ============================================================
// Retention sweep (cron, daily 03:00 UTC).
//
// Why this exists: M2 from the QA report. `pricing_plans.retention_days`
// has shipped for months but nothing actually deletes old rows. A
// Hobby plan promises a 7-day window; a Pro plan promises 90; we
// honor neither. The SOC 2 migration (20260418001300) shipped
// `mushi_apply_retention_policies()` which ONLY consults
// `project_retention_policies` — projects without an explicit policy
// row are never swept, which is most of them.
//
// This sweep:
//   1. For every project, resolves the effective retention window.
//      Precedence:
//        a. project_retention_policies.reports_retention_days (explicit
//           per-tenant override; SOC 2 customers set this).
//        b. pricing_plans.retention_days for the active subscription
//           (the implicit plan-level promise), then for the
//           organization's own plan_id.
//        c. Falls back to the free window when neither exists.
//      The resolution lives in _shared/retention-policy.ts so the
//      console's retention-status endpoint shows the same window.
//      Legal-hold rows in project_retention_policies are skipped — the
//      legal_hold flag means "do not delete, regardless of plan".
//   2. Deletes `reports` rows older than the cutoff in batches of 1000.
//      The CASCADE on reports deletes report-attached rows
//      automatically (report_events, dispatch_jobs); no need to walk
//      them manually. On free plans (no explicit override) the project's
//      first real report is kept, so a returning new user still sees
//      their first diagnosis (keepsFirstReport / firstRealReportId), but
//      only until it is FIRST_REPORT_KEEP_DAYS old (DPA review G-03).
//      QA run evidence (qa_story_evidence) older than the same cutoff goes
//      with them, its files first (deleteOldQaEvidence).
//   3. Deletes synthetic fresh-eyes accounts past their 24 h, with the
//      projects and organizations they alone own (ADR 0053,
//      _shared/fresh-eyes-cleanup.ts).
//   4. Deletes free Production Check reports (`production_checks`)
//      older than 90 days (sweepProductionChecks).
//   5. Finishes erasures that waited for a legal hold, 7 days after the
//      owner was told it ended (_shared/legal-hold-finish.ts).
//   6. Writes ONE audit_logs row per project per sweep with
//      { deleted_count, retention_days, plan_id, source, outcome }, so the
//      operator UI can render "last sweep on X projects, deleted N rows".
//      Every project gets its row, a day with nothing to delete, a legal
//      hold and a skipped project included: the row is the evidence that
//      the disposal control ran (SOC 2 C1.2). A failed write goes to
//      Sentry and a counter (logAudit).
//
// Why batches of 1000: Supabase's PostgREST blocks DELETE with no
// limit on tables larger than ~10MB. We bracket each project's delete
// loop and exit early once a batch returns < 1000 rows (the natural
// signal we're caught up).
//
// Cron auth: shared MUSHI_INTERNAL_CALLER_SECRET via
// `requireServiceRoleAuth`. Same gate every cron-triggered function
// uses. The cron itself is wired by the `20260427_retention_sweep_cron.sql`
// migration via mushi_internal_auth_header().
// ============================================================
import { asksTableMissing } from '../_shared/person-changes-db.ts'
import { UX_CAPTURES_BUCKET } from '../_shared/ux-runs.ts'
import { baselinesToSweep, UX_BASELINE_DEFAULT_KEEP, type BaselineSweepRow } from '../_shared/ux-timeline.ts'
import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { listPlans, type PricingPlan } from '../_shared/plans.ts'
import { resolveProjectRetention } from '../_shared/retention-policy.ts'
import { logAudit } from '../_shared/audit.ts'
import { deleteStoredObject, REPORT_OBJECT_COLUMNS, reportObjectPaths } from '../_shared/report-objects.ts'
import { deleteProjectFiles } from '../_shared/project-files.ts'
import { firstRealReportId, type OldestReportRow } from '../_shared/first-report.ts'
import { sweepSyntheticAccounts, type CleanupDb } from '../_shared/fresh-eyes-cleanup.ts'
import { freshEyesShotPath } from '../_shared/fresh-eyes.ts'
import { finishWaitingErasures, holdFinishDeps } from '../_shared/legal-hold-finish.ts'
import { removeStoredFiles } from '../_shared/storage-remove.ts'
import { sweepTraceDeletions } from '../_shared/trace-deletions.ts'
import { auditFinishedErasures } from '../_shared/erasure-audit.ts'
import { sweepPromiseSeries } from '../_shared/promise-series.ts'
import { readRows } from '../_shared/paged-read.ts'

// Ambient `Deno` so the file type-checks under both Deno (real Edge Function
// runtime) and Node/Vitest (the unit tests for `deleteOldReportsBatch`).
// Declared at the top of the module so the `typeof Deno !== 'undefined'`
// guard at the bottom doesn't read like it's referencing an unresolved
// symbol.
declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
  env: { get(name: string): string | undefined }
}

const rlog = log.child('retention-sweep')

const BATCH_SIZE = 1000

interface ProjectRow {
  id: string
}

interface ReportIdRow {
  id: string
  screenshot_path?: string | null
  replay_path?: string | null
}

interface SweepStat {
  project_id: string
  retention_days: number
  plan_id: string
  source: 'override' | 'plan' | 'fallback'
  deleted_count: number
  legal_hold: boolean
  /** Screenshot objects deleted before their rows (G-02). */
  screenshots_deleted?: number
  /** Rows kept because their screenshot could not be deleted; retried next run. */
  screenshot_delete_failed?: number
  /** QA run evidence rows past the window (deleteOldQaEvidence). */
  qa_evidence_deleted?: number
}

const handler = async (req: Request): Promise<Response> => {
  const unauthorized = requireServiceRoleAuth(req)
  if (unauthorized) return unauthorized

  const db = getServiceClient()
  const cron = await startCronRun(db, 'retention-sweep', 'cron')

  try {
    const stats = await runSweep(db)
    const totalDeleted = stats.reduce((sum, s) => sum + s.deleted_count, 0)
    const skippedLegalHold = stats.filter((s) => s.legal_hold).length
    const voice = await sweepVoiceIntake(db)
    const traces = await sweepLlmTraces(db)
    // Default windows for logs with no saved policy, and orphan voice transcripts.
    const opsLogs = await sweepOperationalLogs(db)
    const uxCaptures = await sweepUxCaptures(db)
    // Timeline baselines past each screen's newest N releases, pinned ones kept (ADR 0072).
    const uxBaselines = await sweepUxBaselines(db)
    // Fresh-eyes test accounts past their 24 h (ADR 0053).
    const freshEyesShots = await sweepFreshEyesShots(db)
    const synthetic = await sweepSyntheticAccounts(db as unknown as CleanupDb, new Date(), (msg, ctx) => rlog.warn(msg, ctx), (id) => deleteProjectFiles(db, id))
    // Free Production Check reports after 90 days.
    const productionChecks = await sweepProductionChecks(db, new Date())
    // Local models P0: shadow answers after 90 days, unanswered shadow jobs after a day.
    const localShadow = await sweepLocalShadow(db, new Date())
    // Review attention past 90 days becomes daily counts; old GitHub logins on decisions are cleared (ADR 0124).
    const fixAttention = await rollUpFixAttention(db)
    // Traces of deleted reports and people that Langfuse has not deleted yet. A failure never stops the sweep.
    const traceDeletions = await sweepTraceDeletions(db).catch((err) => {
      rlog.error('trace_deletions_failed', { err: errorForLog(err) })
      return { deleted: 0, failed: 1 }
    })
    // One audit row for each data request that completed by itself; a missed one is written by the next run.
    const erasureAudit = await auditFinishedErasures(db, new Date()).catch((err) => {
      rlog.error('erasure_audit_failed', { err: errorForLog(err) })
      return { written: 0, failed: 1 }
    })
    // Erasures that waited for a legal hold (L1 rule 5). A failure here erases nothing and never stops the sweep.
    const holdErasures = await finishWaitingErasures(db, new Date(), holdFinishDeps(db)).catch((err) => {
      rlog.error('hold_erasures_failed', { err: errorForLog(err) })
      return { waiting: 0, notices: 0, finished: 0, failed: 1 }
    })
    // Promise numbers past their 400 days (promise-series.ts). A failure never stops the sweep.
    const promiseSeries = await sweepPromiseSeries(db, new Date()).catch((err) => {
      rlog.error('promise_series_sweep_failed', { err: errorForLog(err) })
      return 0
    })
    // Reports parked while restricted whose mark is gone: at most 20 go back to classification a run.
    const { data: requeued, error: requeueErr } = await db.rpc('requeue_parked_reports', { p_limit: 20 })
    if (requeueErr) rlog.warn('requeue_parked_failed', { err: errorForLog(requeueErr) })

    await cron.finish({
      rowsAffected: totalDeleted + voice.audio_deleted + voice.sessions_expired + traces.deleted + opsLogs.llm_invocations + opsLogs.fix_events + opsLogs.fix_change_requests + opsLogs.voice_transcripts_cleared + uxCaptures.deleted + uxBaselines.deleted + freshEyesShots.deleted + synthetic.accounts_deleted + productionChecks.deleted + localShadow.results + localShadow.jobs + promiseSeries,
      metadata: {
        promise_series_deleted: promiseSeries,
        local_shadow_results_deleted: localShadow.results,
        local_shadow_jobs_deleted: localShadow.jobs,
        llm_traces_deleted: traces.deleted,
        llm_invocations_default_deleted: opsLogs.llm_invocations,
        fix_events_deleted: opsLogs.fix_events,
        fix_change_requests_deleted: opsLogs.fix_change_requests,
        voice_transcripts_cleared: opsLogs.voice_transcripts_cleared,
        projects_swept: stats.length,
        total_deleted: totalDeleted,
        skipped_legal_hold: skippedLegalHold,
        voice_audio_deleted: voice.audio_deleted,
        voice_sessions_expired: voice.sessions_expired,
        ux_captures_deleted: uxCaptures.deleted,
        ux_baselines_deleted: uxBaselines.deleted,
        fresh_eyes_shots_deleted: freshEyesShots.deleted,
        synthetic_accounts_deleted: synthetic.accounts_deleted,
        synthetic_cleanup_failed: synthetic.failed,
        production_checks_deleted: productionChecks.deleted,
        fix_attention_rolled_up: fixAttention.events_rolled_up,
        fix_decision_logins_cleared: fixAttention.logins_cleared,
        waiting_traces_deleted: traceDeletions.deleted,
        waiting_traces_failed: traceDeletions.failed,
        erasures_completed_audited: erasureAudit.written,
        erasure_audit_failed: erasureAudit.failed,
        hold_erasures_waiting: holdErasures.waiting,
        hold_erasure_notices: holdErasures.notices,
        hold_erasures_finished: holdErasures.finished,
        hold_erasures_failed: holdErasures.failed,
        restricted_reports_requeued: typeof requeued === 'number' ? requeued : 0,
      },
    })

    return Response.json({
      ok: true,
      data: {
        projects_swept: stats.length,
        total_deleted: totalDeleted,
        skipped_legal_hold: skippedLegalHold,
        per_project: stats,
        voice,
        llm_traces: traces,
        operational_logs: opsLogs,
        ux_captures: uxCaptures,
        ux_baselines: uxBaselines,
        fresh_eyes_shots: freshEyesShots,
        synthetic_accounts: synthetic,
        production_checks: productionChecks,
        fix_attention: fixAttention,
        hold_erasures: holdErasures,
        trace_deletions: traceDeletions,
        erasure_audit: erasureAudit,
      },
    })
  } catch (err) {
    rlog.error('retention_sweep_failed', {
      err: errorForLog(err),
    })
    await cron.fail(err)
    throw err
  }
}

const SWEEP_ACTOR = '00000000-0000-0000-0000-000000000000'

/** Why a project's row says what it says. 'partial' = a delete batch failed after some or no rows. */
export type SweepOutcome = 'swept' | 'legal_hold' | 'skipped' | 'partial'

/**
 * The project's audit row for this run. Written for every project, also when
 * nothing expired, so each day leaves evidence that the disposal control ran.
 */
export async function recordSweep(
  db: ReturnType<typeof getServiceClient>,
  stat: SweepStat,
  detail: { cutoff: string | null; outcome: SweepOutcome; error?: string },
): Promise<void> {
  await logAudit(
    db as never,
    stat.project_id,
    SWEEP_ACTOR,
    'retention.sweep',
    'reports',
    undefined,
    {
      deleted_count: stat.deleted_count,
      retention_days: stat.retention_days,
      plan_id: stat.plan_id,
      source: stat.source,
      legal_hold: stat.legal_hold,
      screenshots_deleted: stat.screenshots_deleted ?? 0,
      screenshot_delete_failed: stat.screenshot_delete_failed ?? 0,
      qa_evidence_deleted: stat.qa_evidence_deleted ?? 0,
      cutoff: detail.cutoff,
      outcome: detail.outcome,
      ...(detail.error ? { error: detail.error.slice(0, 300) } : {}),
    },
    { email: 'retention-sweep@mushi-mushi', actorType: 'system' },
  )
}

export async function runSweep(db: ReturnType<typeof getServiceClient>): Promise<SweepStat[]> {
  // Hot-load the plans cache once so per-project resolution is in-memory
  // after the first call. listPlans() is the canonical warmer.
  const plans: PricingPlan[] = await listPlans()
  rlog.info('retention_sweep_started', { plan_count: plans.length })

  const { data: projects, error } = await db
    .from('projects')
    .select('id')
    .returns<ProjectRow[]>()

  if (error) {
    rlog.error('list_projects_failed', { err: errorForLog(error) })
    return []
  }

  const stats: SweepStat[] = []

  for (const proj of projects ?? []) {
    const { retention_days, plan_id, source, legal_hold } = await resolveProjectRetention(
      db,
      proj.id,
    )

    if (legal_hold) {
      const held: SweepStat = { project_id: proj.id, retention_days, plan_id, source, deleted_count: 0, legal_hold: true }
      stats.push(held)
      await recordSweep(db, held, { cutoff: null, outcome: 'legal_hold' })
      continue
    }

    const cutoff = new Date(Date.now() - retention_days * 24 * 60 * 60 * 1000).toISOString()

    // Free plans keep the project's first real report past the window, so a
    // new user who comes back after a week still finds their first diagnosis
    // instead of an empty project. Explicit retention overrides are honoured
    // to the letter. If the lookup fails, skip this project for today rather
    // than delete the report we meant to keep; tomorrow's run catches up.
    let keepReportId: string | null = null
    if (keepsFirstReport(source, plan_id, plans)) {
      const { data: oldest, error: oldestErr } = await db
        .from('reports')
        .select('id, custom_metadata, created_at')
        .eq('project_id', proj.id)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(50)
        .returns<OldestReportRow[]>()
      if (oldestErr) {
        rlog.error('first_report_lookup_failed', { project_id: proj.id, err: oldestErr.message })
        await recordSweep(
          db,
          { project_id: proj.id, retention_days, plan_id, source, deleted_count: 0, legal_hold: false },
          { cutoff, outcome: 'skipped', error: oldestErr.message },
        )
        continue
      }
      keepReportId = firstRealReportId(oldest ?? [])
      // Not forever: once the first report is FIRST_REPORT_KEEP_DAYS old it
      // follows the plan's window like every other report.
      const first = (oldest ?? []).find((r) => r.id === keepReportId) as { created_at?: string } | undefined
      if (keepReportId && firstReportKeepExpired(first?.created_at, new Date())) keepReportId = null
    }

    let totalDeleted = 0
    let batchError: string | null = null
    let screenshotsDeleted = 0
    // Rows whose screenshot could not be deleted stay, and are skipped for
    // the rest of this run so they cannot fill every batch.
    const keptForObject: string[] = []
    // Iterate batches until we drain the over-cutoff backlog. Bound the
    // outer loop at 50 batches (50,000 rows / project / day) so a
    // pathological backlog can't burn a function execution budget.
    for (let i = 0; i < 50; i++) {
      const { deleted, error: delErr, screenshotsDeleted: shots = 0, keptIds = [], selected = deleted } =
        await deleteOldReportsBatch(db, proj.id, cutoff, BATCH_SIZE, keepReportId, { skipIds: keptForObject })
      screenshotsDeleted += shots
      keptForObject.push(...keptIds)
      if (delErr) {
        rlog.error('delete_batch_failed', {
          project_id: proj.id,
          err: delErr,
        })
        batchError = delErr
        break
      }
      totalDeleted += deleted
      if (selected < BATCH_SIZE) break
      // A run that keeps hundreds of rows has a storage problem a person must fix.
      if (keptForObject.length >= 500) break
    }

    // QA run evidence follows the app's own window too (no first-report exception: it is not a report).
    const qa = await deleteOldQaEvidence(db, proj.id, cutoff)
    if (qa.error) rlog.error('qa_evidence_delete_failed', { project_id: proj.id, err: qa.error })

    const stat: SweepStat = {
      project_id: proj.id, retention_days, plan_id, source, deleted_count: totalDeleted, legal_hold: false,
      screenshots_deleted: screenshotsDeleted, screenshot_delete_failed: keptForObject.length,
      qa_evidence_deleted: qa.deleted,
    }
    if (!batchError && qa.error) batchError = `QA run evidence: ${qa.error}`
    if (!batchError && keptForObject.length > 0) {
      batchError = `${keptForObject.length} report(s) kept: their screenshot could not be deleted`
      rlog.error('screenshot_delete_failed', { project_id: proj.id, kept: keptForObject.length })
    }
    await recordSweep(db, stat, batchError ? { cutoff, outcome: 'partial', error: batchError } : { cutoff, outcome: 'swept' })
    stats.push(stat)
  }

  return stats
}

export const QA_EVIDENCE_BUCKET = 'qa-evidence'

/**
 * Delete a project's QA run evidence captured before `cutoff`, files first: a row whose file
 * could not be deleted stays, so tomorrow's run finds the file again. A missing bucket holds no
 * files. Rows are stored as "qa-evidence/{projectId}/{runId}/{file}" (with the bucket prefix).
 */
export async function deleteOldQaEvidence(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  cutoff: string,
  batchSize = BATCH_SIZE,
  maxBatches = 50,
): Promise<{ deleted: number; error: string | null }> {
  let deleted = 0
  for (let i = 0; i < maxBatches; i++) {
    const { data, error } = await db
      .from('qa_story_evidence')
      .select('id, storage_path, qa_story_runs!inner(project_id)')
      .eq('qa_story_runs.project_id', projectId)
      .lt('captured_at', cutoff)
      .order('captured_at', { ascending: true })
      .limit(batchSize)
    if (error) return { deleted, error: error.message }
    const rows = (data ?? []) as Array<{ id: string; storage_path: string | null }>
    if (rows.length === 0) break
    const paths = rows
      .map((r) => r.storage_path)
      .filter((p): p is string => !!p)
      .map((p) => (p.startsWith(`${QA_EVIDENCE_BUCKET}/`) ? p.slice(QA_EVIDENCE_BUCKET.length + 1) : p))
    if (paths.length) {
      const { error: rmErr } = await db.storage.from(QA_EVIDENCE_BUCKET).remove(paths)
      if (rmErr && !/bucket not found/i.test(rmErr.message)) return { deleted, error: rmErr.message }
    }
    const { error: delErr } = await db.from('qa_story_evidence').delete().in('id', rows.map((r) => r.id))
    if (delErr) return { deleted, error: delErr.message }
    deleted += rows.length
    if (rows.length < batchSize) break
  }
  return { deleted, error: null }
}

/** How long a free project's first real report outlives the plan window (G-03). */
export const FIRST_REPORT_KEEP_DAYS = 90

/**
 * True once the kept first report is past FIRST_REPORT_KEEP_DAYS, or its age
 * is unknown: then it is swept like any other report.
 */
export function firstReportKeepExpired(createdAt: string | null | undefined, now: Date): boolean {
  const t = createdAt ? Date.parse(createdAt) : NaN
  if (!Number.isFinite(t)) return true
  return now.getTime() - t > FIRST_REPORT_KEEP_DAYS * 86_400_000
}

/**
 * True when the sweep should spare the project's first real report: a free
 * plan (monthly price 0, or a plan id the catalog does not know) reached
 * through the plan or the fallback, never an explicit override.
 */
export function keepsFirstReport(
  source: SweepStat['source'],
  planId: string,
  plans: readonly Pick<PricingPlan, 'id' | 'monthly_price_usd'>[],
): boolean {
  if (source === 'override') return false
  const plan = plans.find((p) => p.id === planId)
  return !plan || Number(plan.monthly_price_usd ?? 0) === 0
}

/**
 * PostgREST surfaces transient schema-cache misses as
 * `column "<table>.<col>" does not exist` immediately after an `ALTER
 * TABLE` migration runs (the schema cache is populated lazily over the
 * first 1-30s after a structural change). Detecting them by message
 * substring is brittle but cheap; falling back to a permanent error
 * after one short retry is the right shape — if the column actually
 * doesn't exist, the second call fails with the same string and we
 * surface it for real.
 *
 * Sentry MUSHI-MUSHI-SERVER-N (2026-04-29 03:00 UTC): the daily
 * retention sweep cron fired ~3 minutes after migration
 * `20260429000000_sdk_versions.sql` added two columns to `reports`,
 * caught a stale cache, and reported `column reports.created_at does
 * not exist` even though the column has existed since day-one. One
 * 500-ms retry would have fixed it transparently.
 */
function isSchemaCacheMiss(message: string | null | undefined): boolean {
  if (!message) return false
  return /column .* does not exist|relation .* does not exist|schema cache/i.test(message)
}

const SCHEMA_CACHE_RETRY_DELAY_MS = 500

/**
 * Delete one retention batch using the Postgres-recommended shape:
 *
 *   DELETE FROM reports WHERE id IN (
 *     SELECT id FROM reports WHERE ... ORDER BY created_at LIMIT n
 *   )
 *
 * PostgREST/supabase-js exposes that most safely as two requests:
 * select candidate IDs, then delete by primary key. The previous one-shot
 * chain (`delete().eq().lt().order().limit().select()`) looks natural but
 * PostgREST does not model ordered/limited DELETE the same way it models
 * ordered/limited SELECT, which surfaced as Sentry `delete_batch_failed`.
 */
export async function deleteOldReportsBatch(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  cutoff: string,
  batchSize = BATCH_SIZE,
  keepReportId: string | null = null,
  opts: {
    /** Rows to leave alone this run (their screenshot delete failed earlier). */
    skipIds?: readonly string[]
    /** Injected in tests; the shared helper otherwise. */
    deleteObject?: (db: ReturnType<typeof getServiceClient>, projectId: string, path: string) => Promise<boolean | void>
  } = {},
): Promise<{ deleted: number; error: string | null; selected?: number; screenshotsDeleted?: number; keptIds?: string[] }> {
  const skip = opts.skipIds ?? []
  const deleteObject = opts.deleteObject ?? deleteStoredObject
  const runSelect = () => {
    const query = db
      .from('reports')
      .select(`id, ${REPORT_OBJECT_COLUMNS}`)
      .eq('project_id', projectId)
      .lt('created_at', cutoff)
    const kept = keepReportId ? query.neq('id', keepReportId) : query
    return (skip.length ? kept.not('id', 'in', `(${skip.join(',')})`) : kept)
      .order('created_at', { ascending: true })
      .limit(batchSize)
      .returns<ReportIdRow[]>()
  }

  let { data: candidates, error: selectErr } = await runSelect()

  if (selectErr && isSchemaCacheMiss(selectErr.message)) {
    rlog.warn('reports_select_schema_cache_miss', {
      project_id: projectId,
      err: selectErr.message,
      retrying_in_ms: SCHEMA_CACHE_RETRY_DELAY_MS,
    })
    await new Promise((resolve) => setTimeout(resolve, SCHEMA_CACHE_RETRY_DELAY_MS))
    ;({ data: candidates, error: selectErr } = await runSelect())
  }

  if (selectErr) return { deleted: 0, error: selectErr.message }

  const rows = (candidates ?? []).filter((row) => Boolean(row.id))
  if (rows.length === 0) return { deleted: 0, error: null, selected: 0 }

  // Stored objects first (screenshot, then session replay): the row is the
  // only record of their keys. A row whose object cannot be deleted stays, so
  // the next run retries it. screenshotsDeleted counts every object removed.
  let screenshotsDeleted = 0
  const keptIds: string[] = []
  const ids: string[] = []
  nextRow: for (const row of rows) {
    for (const path of reportObjectPaths(row)) {
      try {
        if ((await deleteObject(db, projectId, path)) !== false) screenshotsDeleted++
      } catch (err) {
        keptIds.push(row.id)
        rlog.warn('screenshot_delete_failed', { project_id: projectId, err: errorForLog(err) })
        continue nextRow
      }
    }
    ids.push(row.id)
  }
  if (ids.length === 0) return { deleted: 0, error: null, selected: rows.length, screenshotsDeleted, keptIds }

  const { data: deletedRows, error: deleteErr } = await db
    .from('reports')
    .delete()
    .in('id', ids)
    .select('id')
    .returns<ReportIdRow[]>()

  if (deleteErr) return { deleted: 0, error: deleteErr.message, selected: rows.length, screenshotsDeleted, keptIds }

  return { deleted: deletedRows?.length ?? ids.length, error: null, selected: rows.length, screenshotsDeleted, keptIds }
}

// ── LLM traces ─────────────────────────────────────────────────────────────
//
// project_retention_policies.llm_traces_retention_days, set on the Compliance
// page. Only projects that saved a policy are swept: with no row the console
// shows the default, but nothing was chosen, so their history is kept. A
// legal hold keeps everything. llm_invocations is also the spend ledger (AI
// budget, auto-fix cap, billing counts read the last 30 days), so the sweep
// never deletes anything younger than MIN_TRACE_RETENTION_DAYS.

export const MIN_TRACE_RETENTION_DAYS = 35
const TRACE_BATCH = 1000

/** Days of llm_invocations the sweep keeps for a saved setting. */
export function traceRetentionDays(saved: number | null | undefined): number {
  const days = typeof saved === 'number' && Number.isFinite(saved) ? Math.trunc(saved) : 0
  return Math.max(days, MIN_TRACE_RETENTION_DAYS)
}

interface TracePolicyRow {
  project_id: string
  llm_traces_retention_days: number | null
  legal_hold: boolean | null
}

export async function sweepLlmTraces(
  db: ReturnType<typeof getServiceClient>,
): Promise<{ projects: number; deleted: number; errors: number }> {
  const { data: policies, error } = await db
    .from('project_retention_policies')
    .select('project_id, llm_traces_retention_days, legal_hold')
    .returns<TracePolicyRow[]>()
  if (error) {
    rlog.error('llm_trace_policies_failed', { err: errorForLog(error) })
    return { projects: 0, deleted: 0, errors: 1 }
  }

  let deleted = 0
  let errors = 0
  let projects = 0
  for (const p of policies ?? []) {
    if (p.legal_hold) continue
    projects++
    const days = traceRetentionDays(p.llm_traces_retention_days)
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
    for (let i = 0; i < 50; i++) {
      const { data: rows, error: selErr } = await db
        .from('llm_invocations')
        .select('id')
        .eq('project_id', p.project_id)
        .lt('created_at', cutoff)
        .order('created_at', { ascending: true })
        .limit(TRACE_BATCH)
        .returns<Array<{ id: string }>>()
      if (selErr) {
        rlog.error('llm_trace_select_failed', { project_id: p.project_id, err: errorForLog(selErr) })
        errors++
        break
      }
      const ids = (rows ?? []).map((r) => r.id)
      if (ids.length === 0) break
      const { error: delErr } = await db.from('llm_invocations').delete().in('id', ids)
      if (delErr) {
        rlog.error('llm_trace_delete_failed', { project_id: p.project_id, err: errorForLog(delErr) })
        errors++
        break
      }
      deleted += ids.length
      if (ids.length < TRACE_BATCH) break
    }
  }
  if (deleted > 0) rlog.info('llm_traces_swept', { projects, deleted })
  return { projects, deleted, errors }
}

// ── Operational logs with no saved policy (DPA review G-12, G-13) ───────────
//
// llm_invocations is swept above only for projects that saved a policy, and
// fix_events had no window at all, so both grew forever. Defaults:
//   - llm_invocations: DEFAULT_LOG_RETENTION_DAYS for a project with no saved
//     policy (a saved setting keeps winning, through sweepLlmTraces);
//   - fix_events: DEFAULT_LOG_RETENTION_DAYS for every project;
//   - fix_change_requests (what people asked to change, MB-007): the same.
// A legal hold keeps both. audit_logs is never swept here: it is the
// append-only audit trail.
// Voice-inbox transcripts with no report (never filed, or the report was
// deleted and report_id cleared) are blanked after
// VOICE_TRANSCRIPT_ORPHAN_DAYS.

export const DEFAULT_LOG_RETENTION_DAYS = 400
export const VOICE_TRANSCRIPT_ORPHAN_DAYS = 30
const OPS_LOG_BATCH = 1000
const OPS_LOG_MAX_BATCHES = 50

type OpsDb = ReturnType<typeof getServiceClient>

async function deleteOlderThan(
  db: OpsDb,
  table: 'llm_invocations' | 'fix_events' | 'fix_change_requests',
  projectId: string,
  cutoff: string,
): Promise<{ deleted: number; error: string | null }> {
  let deleted = 0
  for (let i = 0; i < OPS_LOG_MAX_BATCHES; i++) {
    const { data: rows, error: selErr } = await db
      .from(table)
      .select('id')
      .eq('project_id', projectId)
      .lt('created_at', cutoff)
      .order('created_at', { ascending: true })
      .limit(OPS_LOG_BATCH)
      .returns<Array<{ id: string }>>()
    if (selErr && table === 'fix_change_requests' && asksTableMissing(selErr)) break
    if (selErr) return { deleted, error: selErr.message }
    const ids = (rows ?? []).map((r) => r.id)
    if (ids.length === 0) break
    const { error: delErr } = await db.from(table).delete().in('id', ids)
    if (delErr) return { deleted, error: delErr.message }
    deleted += ids.length
    if (ids.length < OPS_LOG_BATCH) break
  }
  return { deleted, error: null }
}

export async function sweepOperationalLogs(
  db: OpsDb,
  now = new Date(),
): Promise<{ llm_invocations: number; fix_events: number; fix_change_requests: number; voice_transcripts_cleared: number; errors: number }> {
  const out = { llm_invocations: 0, fix_events: 0, fix_change_requests: 0, voice_transcripts_cleared: 0, errors: 0 }
  const [{ data: projects, error: projErr }, { data: policies, error: polErr }] = await Promise.all([
    db.from('projects').select('id').returns<Array<{ id: string }>>(),
    db
      .from('project_retention_policies')
      .select('project_id, legal_hold')
      .returns<Array<{ project_id: string; legal_hold: boolean | null }>>(),
  ])
  if (projErr || polErr) {
    rlog.error('ops_log_sweep_list_failed', { err: errorForLog(projErr ?? polErr) })
    return { ...out, errors: 1 }
  }
  const policy = new Map((policies ?? []).map((p) => [p.project_id, p]))
  const cutoff = new Date(now.getTime() - DEFAULT_LOG_RETENTION_DAYS * 86_400_000).toISOString()
  // One audit row per project where something was deleted or a delete failed.
  const perProject = new Map<string, { llm_invocations: number; fix_events: number; fix_change_requests: number; voice_transcripts_cleared: number; errors: string[] }>()
  const tally = (id: string) => {
    let t = perProject.get(id)
    if (!t) perProject.set(id, (t = { llm_invocations: 0, fix_events: 0, fix_change_requests: 0, voice_transcripts_cleared: 0, errors: [] }))
    return t
  }
  for (const { id } of projects ?? []) {
    const p = policy.get(id)
    if (p?.legal_hold) continue
    if (!p) {
      const r = await deleteOlderThan(db, 'llm_invocations', id, cutoff)
      out.llm_invocations += r.deleted
      if (r.deleted) tally(id).llm_invocations += r.deleted
      if (r.error) {
        out.errors++
        tally(id).errors.push(`llm_invocations: ${r.error}`)
        rlog.error('llm_invocations_default_sweep_failed', { project_id: id, err: r.error })
      }
    }
    const f = await deleteOlderThan(db, 'fix_events', id, cutoff)
    out.fix_events += f.deleted
    if (f.deleted) tally(id).fix_events += f.deleted
    if (f.error) {
      out.errors++
      tally(id).errors.push(`fix_events: ${f.error}`)
      rlog.error('fix_events_sweep_failed', { project_id: id, err: f.error })
    }
    // Words a legal hold kept after their report was deleted: the hold is over, erase them now.
    const { error: dueErr } = await db
      .from('fix_change_requests')
      .update({ body: null, reason: null, text_erased_at: now.toISOString(), erase_due: false })
      .eq('project_id', id)
      .eq('erase_due', true)
    if (dueErr && !asksTableMissing(dueErr)) {
      out.errors++
      tally(id).errors.push(`fix_change_requests erase: ${dueErr.message}`)
      rlog.error('fix_change_requests_erase_failed', { project_id: id, err: dueErr.message })
    }
    const a = await deleteOlderThan(db, 'fix_change_requests', id, cutoff)
    out.fix_change_requests += a.deleted
    if (a.deleted) tally(id).fix_change_requests += a.deleted
    if (a.error) {
      out.errors++
      tally(id).errors.push(`fix_change_requests: ${a.error}`)
      rlog.error('fix_change_requests_sweep_failed', { project_id: id, err: a.error })
    }
  }

  const held = (policies ?? []).filter((p) => p.legal_hold).map((p) => p.project_id)
  const orphanCutoff = new Date(now.getTime() - VOICE_TRANSCRIPT_ORPHAN_DAYS * 86_400_000).toISOString()
  let q = db
    .from('voice_intake_sessions')
    .update({ transcript: null, summary: null })
    .is('report_id', null)
    .not('transcript', 'is', null)
    .lt('created_at', orphanCutoff)
  if (held.length) q = q.not('project_id', 'in', `(${held.join(',')})`)
  const { data: cleared, error: vErr } = await q.select('id, project_id').returns<Array<{ id: string; project_id: string }>>()
  if (vErr) {
    out.errors++
    rlog.warn('voice_transcript_clear_failed', { err: errorForLog(vErr) })
  } else {
    out.voice_transcripts_cleared = cleared?.length ?? 0
    for (const row of cleared ?? []) if (row.project_id) tally(row.project_id).voice_transcripts_cleared++
  }
  for (const [projectId, t] of perProject) {
    await logAudit(
      db as never,
      projectId,
      SWEEP_ACTOR,
      'retention.ops_logs',
      'operational_logs',
      undefined,
      {
        llm_invocations_deleted: t.llm_invocations,
        fix_events_deleted: t.fix_events,
        fix_change_requests_deleted: t.fix_change_requests,
        voice_transcripts_cleared: t.voice_transcripts_cleared,
        retention_days: DEFAULT_LOG_RETENTION_DAYS,
        transcript_days: VOICE_TRANSCRIPT_ORPHAN_DAYS,
        cutoff,
        outcome: t.errors.length ? 'partial' : 'swept',
        ...(t.errors.length ? { error: t.errors.join('; ').slice(0, 300) } : {}),
      },
      { email: 'retention-sweep@mushi-mushi', actorType: 'system' },
    )
  }
  if (out.llm_invocations + out.fix_events + out.voice_transcripts_cleared > 0) rlog.info('ops_logs_swept', { ...out })
  return out
}

// ── Voice intake (plan C6) ─────────────────────────────────────────────────
//
// Two jobs the report sweep above does not cover:
//   1. Audio objects in the `voice-intake` bucket. Projects with
//      voice_audio_retention_days = 0 never keep audio past transcription, so
//      any object still referenced is a crash leftover — reap it after a day.
//      Projects with a positive window keep objects that many days.
//   2. `awaiting_confirm` sessions whose 10-minute confirm window passed
//      without a confirm/cancel → `expired`, so the console and the return
//      path stop treating them as live.

export const VOICE_INTAKE_BUCKET = 'voice-intake'
const VOICE_AUDIO_BATCH = 200

interface VoiceSweepStats {
  audio_deleted: number
  sessions_expired: number
  projects_with_audio: number
}

interface VoiceSettingsRow {
  project_id: string
  voice_audio_retention_days: number | null
}

interface VoiceAudioRow {
  id: string
  audio_path: string
  report_id: string | null
}

export async function sweepVoiceIntake(db: ReturnType<typeof getServiceClient>): Promise<VoiceSweepStats> {
  const stats: VoiceSweepStats = { audio_deleted: 0, sessions_expired: 0, projects_with_audio: 0 }
  const nowIso = new Date().toISOString()

  // 1. Expire stale confirmation gates.
  const { data: expired, error: expireErr } = await db
    .from('voice_intake_sessions')
    .update({ status: 'expired', confirm_token_hash: null })
    .eq('status', 'awaiting_confirm')
    .lt('expires_at', nowIso)
    .select('id')
    .returns<Array<{ id: string }>>()
  if (expireErr) {
    // Migration window (table not yet created) or transient — log, keep sweeping.
    rlog.warn('voice_sessions_expire_failed', { err: errorForLog(expireErr) })
  } else {
    stats.sessions_expired = expired?.length ?? 0
  }

  // 2. Retained audio past each project's window.
  const { data: settings, error: settingsErr } = await db
    .from('project_settings')
    .select('project_id, voice_audio_retention_days')
    .returns<VoiceSettingsRow[]>()
  if (settingsErr) {
    rlog.warn('voice_settings_list_failed', { err: errorForLog(settingsErr) })
    return stats
  }

  for (const row of settings ?? []) {
    const days = Math.max(0, Number(row.voice_audio_retention_days ?? 0))
    // 0 = delete-after-transcription; anything still referenced after a day is a leftover.
    const windowDays = days > 0 ? days : 1
    const cutoff = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString()

    const { data: candidates, error: candErr } = await db
      .from('voice_intake_sessions')
      .select('id, audio_path, report_id')
      .eq('project_id', row.project_id)
      .not('audio_path', 'is', null)
      .lt('created_at', cutoff)
      .limit(VOICE_AUDIO_BATCH)
      .returns<VoiceAudioRow[]>()
    if (candErr) {
      rlog.warn('voice_audio_candidates_failed', { project_id: row.project_id, err: errorForLog(candErr) })
      continue
    }
    if (!candidates || candidates.length === 0) continue
    stats.projects_with_audio += 1

    const paths = candidates.map((c) => c.audio_path).filter(Boolean)
    const { error: rmErr } = await removeStoredFiles(db, VOICE_INTAKE_BUCKET, paths)
    if (rmErr) {
      rlog.warn('voice_audio_remove_failed', { project_id: row.project_id, count: paths.length, err: errorForLog(rmErr) })
      continue
    }

    const ids = candidates.map((c) => c.id)
    const { error: clearErr } = await db
      .from('voice_intake_sessions')
      .update({ audio_path: null })
      .in('id', ids)
    if (clearErr) rlog.warn('voice_audio_clear_failed', { project_id: row.project_id, err: errorForLog(clearErr) })

    const reportIds = candidates.map((c) => c.report_id).filter((r): r is string => typeof r === 'string')
    if (reportIds.length > 0) {
      const { error: repErr } = await db
        .from('reports')
        .update({ voice_audio_path: null })
        .in('id', reportIds)
      if (repErr) rlog.warn('voice_audio_report_clear_failed', { project_id: row.project_id, err: errorForLog(repErr) })
    }

    stats.audio_deleted += paths.length
  }

  if (stats.audio_deleted > 0 || stats.sessions_expired > 0) {
    rlog.info('voice_intake_swept', { ...stats })
  }
  return stats
}

// ── UX-loop screenshots (Plan 021) ─────────────────────────────────────────
//
// `mushi-ux --sync` uploads small before/after/diff PNGs to the private
// `ux-captures` bucket. Past project_settings.ux_capture_retention_days
// (default 30) the files are deleted and the surface rows forget the paths;
// the run, its scores and its review stay.

const UX_CAPTURE_BATCH = 200

interface UxSettingsRow {
  project_id: string
  ux_capture_retention_days: number | null
}

interface UxThumbRow {
  id: string
  thumb_before?: string | null
  thumb_after?: string | null
  thumb_diff?: string | null
  /** Slot → path (before-mobile, iter attempts' after-desktop, …). */
  thumbs?: Record<string, unknown> | null
}

/** Every bucket path a row points at. */
export function uxThumbPaths(row: UxThumbRow): string[] {
  return [row.thumb_before, row.thumb_after, row.thumb_diff, ...Object.values(row.thumbs ?? {})].filter(
    (p): p is string => typeof p === 'string' && p.length > 0,
  )
}

export async function sweepUxCaptures(db: ReturnType<typeof getServiceClient>): Promise<{ deleted: number }> {
  const stats = { deleted: 0 }
  const { data: settings, error: settingsErr } = await db
    .from('project_settings')
    .select('project_id, ux_capture_retention_days')
    .returns<UxSettingsRow[]>()
  if (settingsErr) {
    // Migration window (column not yet created) or transient: log, keep going.
    rlog.warn('ux_capture_settings_failed', { err: errorForLog(settingsErr) })
    return stats
  }
  for (const row of settings ?? []) {
    const days = Math.max(1, Number(row.ux_capture_retention_days ?? 30))
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
    // Rows that still hold screenshots, in runs older than the cutoff.
    // Filtering on the joined run (not "the first N old runs") keeps runs
    // already cleared from crowding newer expired ones out of the batch.
    for (const table of ['ux_surfaces', 'ux_iterations'] as const) {
      const legacy = table === 'ux_surfaces'
      const { data: rows, error: selErr } = await db
        .from(table)
        .select(`id, ${legacy ? 'thumb_before, thumb_after, thumb_diff, ' : ''}thumbs, ux_runs!inner(started_at)`)
        .eq('project_id', row.project_id)
        .lt('ux_runs.started_at', cutoff)
        .or(legacy ? 'thumb_before.not.is.null,thumb_after.not.is.null,thumb_diff.not.is.null,thumbs.neq.{}' : 'thumbs.neq.{}')
        .limit(UX_CAPTURE_BATCH)
        .returns<UxThumbRow[]>()
      if (selErr) {
        rlog.warn('ux_capture_select_failed', { project_id: row.project_id, table, err: errorForLog(selErr) })
        continue
      }
      if (!rows?.length) continue
      const paths = [...new Set(rows.flatMap(uxThumbPaths))]
      if (paths.length > 0) {
        const { error: rmErr } = await db.storage.from(UX_CAPTURES_BUCKET).remove(paths)
        if (rmErr) {
          rlog.warn('ux_capture_remove_failed', { project_id: row.project_id, count: paths.length, err: errorForLog(rmErr) })
          continue
        }
      }
      const { error: clearErr } = await db
        .from(table)
        .update(legacy ? { thumb_before: null, thumb_after: null, thumb_diff: null, thumbs: {} } : { thumbs: {} })
        .in('id', rows.map((s) => s.id))
      if (clearErr) rlog.warn('ux_capture_clear_failed', { project_id: row.project_id, table, err: errorForLog(clearErr) })
      stats.deleted += paths.length
    }
  }
  return stats
}

// ── Timeline baselines (ADR 0072) ──────────────────────────────────────────
//
// A baseline is a copy under <project>/baselines/, so sweepUxCaptures never
// touches it. Per screen and viewport the newest
// project_settings.ux_baseline_keep_releases (default 24) stay; older ones go,
// file first, unless pinned. A failed file delete keeps the row, so the next
// sweep tries again instead of leaving an orphan file.

interface BaselineKeepRow {
  project_id: string
  ux_baseline_keep_releases: number | null
}

export async function sweepUxBaselines(db: ReturnType<typeof getServiceClient>): Promise<{ deleted: number }> {
  const stats = { deleted: 0 }
  const { data: settings, error: settingsErr } = await db
    .from('project_settings')
    .select('project_id, ux_baseline_keep_releases')
    .returns<BaselineKeepRow[]>()
  if (settingsErr) {
    // Migration window (column not yet created) or transient: log, keep going.
    rlog.warn('ux_baseline_settings_failed', { err: errorForLog(settingsErr) })
    return stats
  }
  for (const row of settings ?? []) {
    const keep = Math.max(1, Number(row.ux_baseline_keep_releases ?? UX_BASELINE_DEFAULT_KEEP))
    const { data: rows, error } = await readRows('ux_baselines', (count) => db
      .from('ux_baselines')
      .select('id, surface_key, viewport, created_at, pinned, capture_path', { count })
      .eq('project_id', row.project_id)
      .order('created_at', { ascending: false })
      .returns<BaselineSweepRow[]>())
    if (error) {
      rlog.warn('ux_baseline_select_failed', { project_id: row.project_id, err: errorForLog(error) })
      continue
    }
    const drop = baselinesToSweep(rows ?? [], keep).slice(0, UX_CAPTURE_BATCH)
    if (!drop.length) continue
    const { error: rmErr } = await db.storage.from(UX_CAPTURES_BUCKET).remove(drop.map((d) => d.capture_path))
    if (rmErr) {
      rlog.warn('ux_baseline_remove_failed', { project_id: row.project_id, count: drop.length, err: errorForLog(rmErr) })
      continue
    }
    const { error: delErr } = await db.from('ux_baselines').delete().eq('project_id', row.project_id).in('id', drop.map((d) => d.id))
    if (delErr) rlog.warn('ux_baseline_delete_failed', { project_id: row.project_id, err: errorForLog(delErr) })
    else stats.deleted += drop.length
  }
  return stats
}

interface FreshEyesShotRow {
  id: string
  counts: Record<string, unknown> | null
  timeline: Array<{ steps?: Array<{ shot?: string | null }> }> | null
}

/**
 * Fresh-eyes screenshots (ADR 0053) live under <project>/<run>/fresh-eyes/
 * in the same bucket, named in the run's timeline. Removed after the same
 * window as the loop's; the run keeps its timeline and is marked
 * counts.shots_cleared so it is not listed again.
 */
export const PRODUCTION_CHECK_RETENTION_DAYS = 90

/** Free Production Check reports older than 90 days, oldest first, 1000 a batch. */
export async function sweepProductionChecks(db: ReturnType<typeof getServiceClient>, now: Date): Promise<{ deleted: number }> {
  const cutoff = new Date(now.getTime() - PRODUCTION_CHECK_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString()
  let deleted = 0
  for (let batch = 0; batch < 50; batch++) {
    const { data, error } = await db.from('production_checks').select('id').lt('created_at', cutoff).order('created_at', { ascending: true }).limit(1000)
    if (error) {
      rlog.warn('production_checks sweep read failed', { err: errorForLog(error) })
      break
    }
    const ids = (data ?? []).map((r) => (r as { id: string }).id)
    if (!ids.length) break
    const { error: delErr } = await db.from('production_checks').delete().in('id', ids)
    if (delErr) {
      rlog.warn('production_checks sweep delete failed', { err: errorForLog(delErr) })
      break
    }
    deleted += ids.length
    if (ids.length < 1000) break
  }
  return { deleted }
}

export async function sweepFreshEyesShots(db: ReturnType<typeof getServiceClient>): Promise<{ deleted: number }> {
  const stats = { deleted: 0 }
  const { data: settingsRows, error: settingsErr } = await db.from('project_settings').select('project_id, ux_capture_retention_days')
  const settings = settingsRows as UxSettingsRow[] | null
  if (settingsErr) {
    rlog.warn('fresh_eyes_settings_failed', { err: errorForLog(settingsErr) })
    return stats
  }
  for (const row of settings ?? []) {
    const days = Math.max(1, Number(row.ux_capture_retention_days ?? 30))
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
    const { data: runRows, error } = await db
      .from('ux_runs')
      .select('id, counts, timeline')
      .eq('project_id', row.project_id)
      .eq('kind', 'fresh_eyes')
      .lt('started_at', cutoff)
      .is('counts->>shots_cleared', null)
      .limit(UX_CAPTURE_BATCH)
    if (error) {
      rlog.warn('fresh_eyes_select_failed', { project_id: row.project_id, err: errorForLog(error) })
      continue
    }
    const runs = runRows as FreshEyesShotRow[] | null
    for (const run of runs ?? []) {
      const paths = [...new Set((run.timeline ?? []).flatMap((s) => (s.steps ?? []).map((st) => (st.shot ? freshEyesShotPath(row.project_id, run.id, st.shot) : null))))].filter(
        (p): p is string => !!p,
      )
      if (paths.length) {
        const { error: rmErr } = await db.storage.from(UX_CAPTURES_BUCKET).remove(paths)
        if (rmErr) {
          rlog.warn('fresh_eyes_remove_failed', { project_id: row.project_id, count: paths.length, err: errorForLog(rmErr) })
          continue
        }
      }
      const { error: markErr } = await db.from('ux_runs').update({ counts: { ...(run.counts ?? {}), shots_cleared: true } }).eq('id', run.id)
      if (markErr) rlog.warn('fresh_eyes_mark_failed', { run_id: run.id, err: errorForLog(markErr) })
      stats.deleted += paths.length
    }
  }
  return stats
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('retention-sweep', handler))
}

/**
 * Raw review attention older than 90 days becomes daily counts, and GitHub
 * logins on fix decisions older than that are cleared (ADR 0124). Projects on
 * legal hold keep both (the SQL function skips them). Never throws: a failure
 * leaves the rows for the next night.
 */
export async function rollUpFixAttention(
  db: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string } | null }> },
): Promise<{ events_rolled_up: number; logins_cleared: number; error?: string }> {
  try {
    const { data, error } = await db.rpc('fix_attention_rollup', { p_keep_days: 90 })
    if (error) {
      rlog.warn('fix attention rollup failed', { err: errorForLog(error) })
      return { events_rolled_up: 0, logins_cleared: 0, error: 'rollup_failed' }
    }
    const d = (data ?? {}) as { events_rolled_up?: number; logins_cleared?: number }
    return { events_rolled_up: Number(d.events_rolled_up ?? 0), logins_cleared: Number(d.logins_cleared ?? 0) }
  } catch (err) {
    rlog.warn('fix attention rollup failed', { err: errorForLog(err) })
    return { events_rolled_up: 0, logins_cleared: 0, error: 'rollup_failed' }
  }
}

/** Shadow answers are kept 90 days (ADR draft, local models P0). */
const LOCAL_SHADOW_RETENTION_DAYS = 90
/** A shadow job no worker answered within a day is dropped. */
const LOCAL_SHADOW_JOB_TTL_DAYS = 1

/**
 * Local models P0: delete shadow answers older than 90 days and shadow jobs no
 * worker took within a day. Both tables are small and indexed on created_at;
 * a failure is logged and counted as nothing deleted.
 */
async function sweepLocalShadow(db: ReturnType<typeof getServiceClient>, now: Date): Promise<{ results: number; jobs: number }> {
  const day = 24 * 60 * 60 * 1000
  const out = { results: 0, jobs: 0 }
  const resultsCutoff = new Date(now.getTime() - LOCAL_SHADOW_RETENTION_DAYS * day).toISOString()
  const jobsCutoff = new Date(now.getTime() - LOCAL_SHADOW_JOB_TTL_DAYS * day).toISOString()
  const r = await db.from('ai_shadow_results').delete({ count: 'exact' }).lt('created_at', resultsCutoff)
  if (r.error) rlog.warn('ai_shadow_results sweep failed', { err: errorForLog(r.error) })
  else out.results = r.count ?? 0
  const j = await db.from('ai_infer_jobs').delete({ count: 'exact' }).lt('created_at', jobsCutoff)
  if (j.error) rlog.warn('ai_infer_jobs sweep failed', { err: errorForLog(j.error) })
  else out.jobs = j.count ?? 0
  return out
}
