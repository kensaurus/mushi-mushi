/**
 * FILE: packages/server/supabase/functions/fix-worker/fix-gates.ts
 * PURPOSE: The gates a fix job passes before an agent starts (steps 1b–1d of
 *          fix-worker/index.ts), moved out of the Deno.serve handler on
 *          2026-12-14 with no change in order or writes:
 *            1b   a local worker or a person's ask holds the report;
 *            1b'  safety stops and kill switches (ADR 0092), fail closed;
 *            1b'' a planted auto-run script in the repo (ADR 0101), fail closed;
 *            1c   the health gate (ADR 0054), automatic dispatches only;
 *            1d   the dial, the certified-kind rules and the auto-fix brakes
 *                 (ADR 0075, ADR 0134, _shared/autofix-brakes.ts).
 *          Each gate that stops a job writes the job's skip (or requeue) itself;
 *          the handler turns the verdict into its HTTP response.
 */

import { getServiceClient } from '../_shared/db.ts';
import { log as rootLog, type Logger } from '../_shared/logger.ts';
import { errorForLog } from '../_shared/log-error.ts';
import { dispatchTrigger, isSiblingDispatch } from '../_shared/autofix-budget.ts';
import { activeWorkClaims, localWorkClaims } from '../_shared/work-claims.ts';
import { askForDispatch, type DispatchedAsk } from '../_shared/person-changes-db.ts';
import { safetyCheck } from '../_shared/safety-stops.ts';
import { loadFixOutcomeStrata, spendDownPurposeFor } from '../_shared/fix-outcome-strata-db.ts';
import type { CertifyPurpose } from '../_shared/fix-outcome-strata.ts';
import { createHealthGate, pauseReason } from '../_shared/health-gate.ts';
import { decideAutomaticFixGate, decideBaseBranchRed, decideOpenPrCap, prTriggeredWorkflowPaths, type BrakeVerdict, type CiRunRow, type DiagnosisReportRow, type PriorFixAttemptRow } from '../_shared/autofix-brakes.ts';
import { readOpenFixPrs } from '../_shared/open-fix-prs-db.ts';
import { storeAutoPause } from '../_shared/report-auto-budget-db.ts';
import { effectiveAutofixMode } from '../_shared/autofix-mode.ts';
import { noAgentReason } from '../_shared/ai-scan/no-agent.ts';
import { togetherReportIdsOf } from '../_shared/fix-together.ts';
import { UPKEEP_NO_CHANGES } from '../_shared/upkeep-link.ts';
import { upkeepReports } from '../_shared/upkeep-link-db.ts';

/** The job row the gates read (fix_dispatch_jobs, as step 1 selected it). */
export interface GateDispatch {
  id: string;
  project_id: string;
  report_id: string;
  coordination_id?: string | null;
  dispatch_metadata: unknown;
}

/** Run the agent (with the person's ask, if the job is one), or stop: skipped for good, or requeued for the sweeper. */
export type FixGateVerdict =
  | { run: true; ask: DispatchedAsk | null }
  | { run: false; outcome: 'skipped' | 'requeued'; reason: string };

/** A lane that stored its claim a moment too late gives it back within this time (claimYieldsToCloudFix). */
const LANE_GIVES_BACK_MS = 1000;

/** Steps 1b–1d, in order. The first gate that stops the job has already written why. */
export async function runFixGates(
  db: ReturnType<typeof getServiceClient>,
  dispatch: GateDispatch,
  log: Logger,
): Promise<FixGateVerdict> {
  // ---- 1b. A local worker holds the report (ADR 0048) ----------------------
  // dispatchFixForReport and spend-down already skip a claimed report; this
  // is the last check before an agent starts, for a claim taken between
  // the dispatch and now. An unreadable lease counts as held.
  // A job for what a person asked to change (MB-007): its own ask holds the report, so only a local
  // worker's claim stops it; an ask that ended meanwhile does not run.
  const asked = await askForDispatch(db, dispatch);
  const ask = asked?.ok ? asked.ask : null;
  // Every report of a combined fix (ADR 0111) counts, not only the job's own.
  const reportIds = [dispatch.report_id, ...togetherReportIdsOf(dispatch.dispatch_metadata, dispatch.report_id)];
  let held = await anyClaimed(db, reportIds, !!ask);
  // The lane may have seen this job and be giving its claim back right now: look once more, or both would stop.
  if (held && asked?.ok !== false) {
    await new Promise((resolve) => setTimeout(resolve, LANE_GIVES_BACK_MS));
    held = await anyClaimed(db, reportIds, !!ask);
  }
  if (held !== false || asked?.ok === false) {
    const reason = asked?.ok === false
      ? asked.reason
      : held
      ? `Skipped: an agent is working on ${reportIds.length > 1 ? 'one of these reports' : 'this report'} right now (a local worker, or changes a person asked for).`
      : 'Skipped: could not read the local worker lease; the next dispatch tries again.';
    await db
      .from('fix_dispatch_jobs')
      .update({ status: 'skipped', error: reason, finished_at: new Date().toISOString() })
      .eq('id', dispatch.id);
    log.info('job.skipped_local_claim', { dispatchId: dispatch.id, reportId: dispatch.report_id, held });
    return { run: false, outcome: 'skipped', reason };
  }

  // ---- The report of an upkeep run (ADR 0161) -----------------------------
  // The routes refuse it before a job is written; this is the last check, for every way a job comes about.
  if ((await upkeepReports(db, reportIds)).size) {
    const reason = `Skipped: ${UPKEEP_NO_CHANGES.charAt(0).toLowerCase()}${UPKEEP_NO_CHANGES.slice(1)}`;
    await db
      .from('fix_dispatch_jobs')
      .update({ status: 'skipped', error: reason, finished_at: new Date().toISOString() })
      .eq('id', dispatch.id);
    log.info('job.skipped_upkeep', { dispatchId: dispatch.id, reportId: dispatch.report_id });
    return { run: false, outcome: 'skipped', reason };
  }

  // ---- 1b'. Safety stops and kill switches (ADR 0092) ---------------------
  // Every dispatch, a person's included: a job queued before a stop opened
  // (or before a switch was turned off) does not start. Fails closed.
  const safety = await safetyCheck(db, dispatch.project_id, 'fix', { log });
  if (!safety.allowed && safety.code === 'SAFETY_UNAVAILABLE') {
    // The check could not be read: do not start, but do not drop the job
    // either. Back to queued; the dispatch sweeper sends it again.
    await db
      .from('fix_dispatch_jobs')
      .update({ status: 'queued', started_at: null })
      .eq('id', dispatch.id)
      .eq('status', 'running');
    log.warn('job.safety_unavailable_requeued', { dispatchId: dispatch.id, projectId: dispatch.project_id });
    return { run: false, outcome: 'requeued', reason: safety.reason };
  }
  if (!safety.allowed) {
    const reason = `Skipped: ${safety.reason}`.slice(0, 500);
    await db
      .from('fix_dispatch_jobs')
      .update({ status: 'skipped', error: reason, finished_at: new Date().toISOString() })
      .eq('id', dispatch.id);
    log.info('job.skipped_safety_stop', { dispatchId: dispatch.id, projectId: dispatch.project_id, code: safety.code });
    return { run: false, outcome: 'skipped', reason };
  }

  // ---- 1b''. A planted auto-run script in the repo (ADR 0101) ---------------
  // Every dispatch, a person's included: opening the repo in an agent's
  // machine is what starts the script. A person cleans the repo by hand; the
  // next full scan closes the finding and fixes start again.
  // Worker lanes ask the same function before a claim (api/routes/work.ts).
  const planted = await noAgentReason(db, dispatch.project_id);
  if (planted !== false) {
    if (planted === null) {
      await db
        .from('fix_dispatch_jobs')
        .update({ status: 'queued', started_at: null })
        .eq('id', dispatch.id)
        .eq('status', 'running');
      log.warn('job.planted_autorun_unreadable_requeued', { dispatchId: dispatch.id, projectId: dispatch.project_id });
      return { run: false, outcome: 'requeued', reason: 'Could not read the AI and agents findings; the job is queued again.' };
    }
    const reason = `Skipped: ${planted.charAt(0).toLowerCase()}${planted.slice(1)}`;
    await db
      .from('fix_dispatch_jobs')
      .update({ status: 'skipped', error: reason, finished_at: new Date().toISOString() })
      .eq('id', dispatch.id);
    log.info('job.skipped_planted_autorun', { dispatchId: dispatch.id, projectId: dispatch.project_id });
    return { run: false, outcome: 'skipped', reason };
  }

  // ---- 1c. Stop the line (health gate, ADR 0054 Proposed) -----------------
  // An automatic dispatch only: a person's dispatch (console, CLI, MCP) runs
  // as before. Off unless mushi_runtime_config.health_gate_mode says
  // otherwise; in observe it only records; in enforce a Health check that
  // stops auto-fix for this app skips the job before an agent starts, the
  // same way as a held report above. Spend-down dispatches arrive here too,
  // so observe mode counts them in both places.
  if (dispatchTrigger(dispatch.dispatch_metadata) === 'automatic') {
    const gate = await createHealthGate(db, 'fix-worker');
    const health = await gate.check(dispatch.project_id, 'autofix');
    if (health.withhold) {
      const reason = `Skipped: ${pauseReason(health)}`.slice(0, 500);
      await db
        .from('fix_dispatch_jobs')
        .update({ status: 'skipped', error: reason, finished_at: new Date().toISOString() })
        .eq('id', dispatch.id);
      log.info('job.skipped_health_gate', { dispatchId: dispatch.id, projectId: dispatch.project_id, checks: health.pausing.map((c) => c.key) });
      return { run: false, outcome: 'skipped', reason };
    }

    // ---- 1d. Auto-fix brakes (_shared/autofix-brakes.ts) -----------------
    // Too many Mushi PRs already wait for review, or the default branch is
    // red so no fix PR can go green: an automatic dispatch waits. Before
    // the fix_attempts insert and the cloud-agent hand-off, so neither path
    // opens a PR. A person's dispatch never reaches this block.
    // The dial and the certified-kind rules come first (ADR 0075 §5, §6;
    // ADR 0134): only "Draft fixes for confident diagnoses" starts fixes on
    // its own, only for a kind of report whose fixes usually ship, and an
    // uncertified one whose first fix failed is never retried on its own
    // (the report says "Needs you").
    // A sibling repo's job continues a fix that already passed the gate
    // (cross-repo fan-out), so only the brakes below apply to it.
    const dial: BrakeVerdict = isSiblingDispatch(dispatch)
      ? { allowed: true }
      : await automaticFixGateVerdict(db, dispatch.project_id, dispatch.report_id, log, await gatePurpose(db, dispatch.project_id, dispatch.dispatch_metadata));
    const brake = dial.allowed ? await autofixBrakeVerdict(db, dispatch.project_id, log) : dial;
    if (!brake.allowed) {
      const reason = brake.reason.slice(0, 500);
      await db
        .from('fix_dispatch_jobs')
        .update({ status: 'skipped', error: reason, finished_at: new Date().toISOString() })
        .eq('id', dispatch.id);
      await stampReportAutofixBlocked(db, dispatch, reason);
      // Review r3 P1-2: the per-report budget is spent (or a review thinks it may be fixed): the
      // bug says "Your decision" with the counts, and every other automatic path reads the stop.
      if (!brake.allowed && brake.pause) await storeAutoPause(db, { reportId: dispatch.report_id, projectId: dispatch.project_id, why: brake.pause });
      log.info('job.skipped_autofix_brake', { dispatchId: dispatch.id, projectId: dispatch.project_id, brake: brake.brake });
      return { run: false, outcome: 'skipped', reason };
    }
  }

  return { run: true, ask };
}

/**
 * Make a blocked/failed auto-fix visible in triage (2026-08-16 audit P0-2).
 *
 * Every skip/fail branch used to write only fix_dispatch_jobs /
 * fix_attempts — never the report — so a dispatched-and-skipped report was
 * indistinguishable from one nobody touched, and triage_issue recommended
 * dispatch_fix in an infinite loop. reports.status stays untouched (the
 * 14-value CHECK has no "blocked" state and widening it ripples through six
 * surfaces); the structured `processing_error` column carries the reason
 * instead. Consumers: triage_issue (MCP) and the console report views.
 * The success path clears it. Written only on a report of the job's own app.
 */
export async function stampReportAutofixBlocked(
  db: ReturnType<typeof getServiceClient>,
  job: { project_id: string; report_id: string },
  reason: string,
): Promise<void> {
  const { error } = await db
    .from('reports')
    .update({ processing_error: `autofix_blocked: ${reason}`.slice(0, 500) })
    .eq('id', job.report_id)
    .eq('project_id', job.project_id);
  if (error) {
    rootLog.child('fix-worker').warn('Failed to stamp autofix_blocked on report', {
      reportId: job.report_id,
      error: errorForLog(error),
    });
  }
}

/** A spend-down dispatch (it names the key it bills) is certified at the spend-down bound (ADR 0134 §4). */
export function spendDownPurpose(meta: unknown): 'auto' | 'spend_down' {
  return typeof (meta as Record<string, unknown> | null)?.spend_down_key_id === 'string' ? 'spend_down' : 'auto'
}

/**
 * The bound for this dispatch: a spend-down one asks spendDownPurposeFor (the app's owner and the
 * time limit, read here, never from the dispatch's metadata), so picking and the gate agree.
 */
async function gatePurpose(db: ReturnType<typeof getServiceClient>, projectId: string, meta: unknown): Promise<CertifyPurpose> {
  return spendDownPurpose(meta) === 'spend_down' ? await spendDownPurposeFor(db, projectId) : 'auto';
}

/**
 * The dial and the low-confidence rules for an automatic dispatch
 * (decideAutomaticFixGate in _shared/autofix-brakes.ts). Any read that fails
 * skips this dispatch: a failed read is never "allowed"; the next one tries
 * again. Before migration 20261130181500 the mode comes from autofix_enabled.
 */
async function automaticFixGateVerdict(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  reportId: string,
  log: Logger,
  purpose: CertifyPurpose = 'auto',
): Promise<BrakeVerdict> {
  const unread = (what: string, err: string): BrakeVerdict => {
    log.warn('autofix gate: read failed, skipping', { projectId, reportId, what, err: errorForLog(err) });
    return { allowed: false, brake: 'autonomy', reason: `Skipped: could not read ${what}; the next dispatch tries again.` };
  };
  let settings: Record<string, unknown> | null;
  {
    const first = await db.from('project_settings').select('autofix_mode, autofix_enabled').eq('project_id', projectId).maybeSingle();
    const err = first.error as { code?: string; message: string } | null;
    if (err && (err.code === '42703' || err.code === 'PGRST204' || /autofix_mode/.test(err.message))) {
      const legacy = await db.from('project_settings').select('autofix_enabled').eq('project_id', projectId).maybeSingle();
      if (legacy.error) return unread('the autofix setting', legacy.error.message);
      settings = (legacy.data as Record<string, unknown> | null) ?? null;
    } else if (err) {
      return unread('the autofix setting', err.message);
    } else {
      settings = (first.data as Record<string, unknown> | null) ?? null;
    }
  }
  const mode = effectiveAutofixMode(settings);

  const { data: reportRow, error: reportErr } = await db
    .from('reports')
    .select('source, proactive_trigger, confidence, custom_metadata, reopened_at, summary, title, description, stage1_model, stage2_model, stage2_confidence:stage2_analysis->confidence, stage2_content_claim:stage2_analysis->>contentClaim, env_platform:environment->>platform')
    .eq('id', reportId)
    .eq('project_id', projectId)
    .maybeSingle();
  if (reportErr) return unread('the report', reportErr.message);
  const r = (reportRow ?? {}) as Record<string, unknown>;
  const report: DiagnosisReportRow = {
    source: (r.source as string | null) ?? null,
    platform: typeof r.env_platform === 'string' ? r.env_platform : null,
    proactive_trigger: (r.proactive_trigger as string | null) ?? null,
    confidence: typeof r.confidence === 'number' ? r.confidence : null,
    custom_metadata: (r.custom_metadata as Record<string, unknown> | null) ?? null,
    reopened_at: typeof r.reopened_at === 'string' ? r.reopened_at : null,
    stage2_analysis: { confidence: r.stage2_confidence, contentClaim: r.stage2_content_claim },
    summary: (r.summary as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    description: (r.description as string | null) ?? null,
    stage1_model: typeof r.stage1_model === 'string' ? r.stage1_model : null,
    stage2_model: typeof r.stage2_model === 'string' ? r.stage2_model : null,
  };

  const { data: attempts, error: attemptsErr } = await db
    .from('fix_attempts')
    .select('status, failure_category, error, pr_url, pr_state, merged_at, shipped_at, created_at')
    .eq('project_id', projectId)
    .eq('report_id', reportId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (attemptsErr) return unread("the report's earlier fixes", attemptsErr.message);

  // ADR 0134: only a kind of report whose fixes provably ship more often than not starts on its own.
  const strata = await loadFixOutcomeStrata(db);
  return decideAutomaticFixGate({ mode, report, attempts: (attempts ?? []) as unknown as PriorFixAttemptRow[], strata, purpose });
}

/** Newest default-branch CI runs read for the red-branch brake (all workflows). */
const BRAKE_CI_RUNS_READ = 300;

/**
 * The two auto-fix brakes for an automatic dispatch (_shared/autofix-brakes.ts).
 *   - Open-PR cap: an unreadable count skips this dispatch (a failed read is
 *     never "0 open"); the next dispatch tries again.
 *   - Red default branch: no CI rows, or an unreadable CI table, never blocks.
 */
async function autofixBrakeVerdict(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  log: Logger,
): Promise<BrakeVerdict> {
  // Before migration 20261130090000 the cap column does not exist: default cap.
  let cap: number | null | undefined;
  let settings: Record<string, unknown> | null = null;
  {
    const first = await db
      .from('project_settings')
      .select('autofix_max_open_prs, github_default_branch')
      .eq('project_id', projectId)
      .maybeSingle();
    const err = first.error as { code?: string; message: string } | null;
    if (err && (err.code === '42703' || err.code === 'PGRST204' || /autofix_max_open_prs/.test(err.message))) {
      const legacy = await db.from('project_settings').select('github_default_branch').eq('project_id', projectId).maybeSingle();
      settings = (legacy.data as Record<string, unknown> | null) ?? null;
      cap = undefined;
    } else {
      settings = (first.data as Record<string, unknown> | null) ?? null;
      const raw = settings?.autofix_max_open_prs;
      cap = raw === undefined ? undefined : typeof raw === 'number' ? raw : null;
    }
  }

  const open = await readOpenFixPrs(db as never, projectId);
  if ('error' in open) {
    log.warn('autofix brake: open fix PRs not counted', { projectId, err: errorForLog(open.error) });
    return {
      allowed: false,
      brake: 'open_pr_cap',
      reason: 'Skipped: could not count the Mushi Mushi fixes waiting for review; the next dispatch tries again.',
    };
  }
  const capVerdict = decideOpenPrCap(open.counted, cap, open.waitingForRead);
  if (!capVerdict.allowed) return capVerdict;

  // The connected repo's branch, then the branch saved on the GitHub card,
  // then main: the same order resolveRepo uses for the PR base.
  const { data: primary } = await db
    .from('project_repos')
    .select('default_branch')
    .eq('project_id', projectId)
    .eq('is_primary', true)
    .maybeSingle();
  const defaultBranch =
    ((primary as { default_branch?: string | null } | null)?.default_branch || savedBranch(settings) || 'main');

  const { data: runs, error: runsErr } = await db
    .from('ci_workflow_runs')
    .select('repo, name, workflow_path, event, head_branch, status, conclusion, started_at, completed_at')
    .eq('project_id', projectId)
    .eq('status', 'completed')
    .order('started_at', { ascending: false, nullsFirst: false })
    .limit(BRAKE_CI_RUNS_READ);
  if (runsErr) {
    log.warn('autofix brake: CI runs not read, not pausing', { projectId, err: errorForLog(runsErr) });
    return { allowed: true };
  }
  if (!runs || runs.length === 0) return { allowed: true };
  // Which workflows run on PRs, from the GitHub connector's workflow files.
  // Unreadable or absent: every workflow counts.
  const { data: snap } = await db
    .from('connector_snapshots')
    .select('workflow_files:snapshot->facts->workflowFiles')
    .eq('project_id', projectId)
    .eq('kind', 'github')
    .eq('is_current', true)
    .eq('ok', true)
    .limit(1)
    .maybeSingle();
  const prWorkflowPaths = prTriggeredWorkflowPaths((snap as unknown as { workflow_files?: unknown } | null)?.workflow_files);
  return decideBaseBranchRed(runs as unknown as CiRunRow[], defaultBranch, { prWorkflowPaths });
}

/** Whether a local worker's claim, or (not for an ask's own job) an active ask for changes, holds one of the reports; null when unreadable. */
async function anyClaimed(db: ReturnType<typeof getServiceClient>, reportIds: string[], isAsk: boolean): Promise<boolean | null> {
  const res = isAsk ? await localWorkClaims(db, reportIds) : await activeWorkClaims(db, reportIds);
  return 'error' in res ? null : res.ids.size > 0;
}

/** project_settings.github_default_branch when it is a plausible ref name. */
export function savedBranch(settings: Record<string, unknown> | null): string | null {
  const b = settings?.github_default_branch
  if (typeof b !== 'string') return null
  const t = b.trim()
  return t && /^[A-Za-z0-9._/-]{1,200}$/.test(t) && !t.includes('..') ? t : null
}
