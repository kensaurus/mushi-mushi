/**
 * FILE: packages/server/supabase/functions/_shared/no-pr-verdict.ts
 * PURPOSE: What an agent's "no pull request" answer does to its report: already_fixed resolves it with
 *          proof (agent-verdict.ts), not_actionable closes it (flag verdict_auto_close), wrong_repo sends
 *          the fix once to the app's other linked repository and never closes it, needs_human leaves it
 *          open. Apart from agent-verdict.ts so api-loop, which only finishes deferred already_fixed
 *          answers, does not carry it (upload budget).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { agentAnswerText, requestOf, splitAgentAnswer } from './agent-request.ts';
import { applyVerdictToSentry, fixEvent, OPEN_ATTEMPT_FILTER, RESOLVABLE_REPORT_STATUSES, resolveAlreadyFixed, verdictReasonText, type NoPrCategory, type VerdictDeps, type VerdictTarget } from './agent-verdict.ts';
import { withCloseNotice } from './close-notice.ts';
import { closeNoticeFor, readReporterUpdateSettings } from './close-notice-db.ts';
import { log as rootLog } from './logger.ts';
import { afterWrongRepo, dispatchRepoId, REPO_EVIDENCE_COLUMNS, repoNames, type LinkedRepo, type RepoEvidence } from './repo-target.ts';
import { releaseFlagOn } from './rollout.ts';
import { isMissingColumn } from './sentry-tenant.ts';

const log = rootLog.child('no-pr-verdict');

/**
 * One no-PR verdict, whichever agent reached it. Never throws.
 */
export async function applyNoPrVerdict(
  db: SupabaseClient,
  target: VerdictTarget,
  /** `request`: what a cloud agent asks a person for; the local worker's answer has it inside `reason`. */
  verdict: { category: NoPrCategory; reason: string | null; request?: string | null },
  deps: VerdictDeps = {},
): Promise<void> {
  if (verdict.category === 'already_fixed') {
    await resolveAlreadyFixed(db, target, (deps.now?.() ?? new Date()).toISOString(), deps, { reason: verdict.reason });
    return;
  }
  await applyVerdictToSentry(db, target, { category: verdict.category, reason: verdict.reason }, deps);
  // An answer that asks a person for something ("Send the server log") waits for it: closing would drop the question.
  const asks = requestOf(splitAgentAnswer(agentAnswerText(verdict.request, verdict.reason ?? '')));
  if (verdict.category === 'not_actionable' && !asks) await closeOnVerdict(db, target, { category: 'not_actionable', reason: verdict.reason }, deps);
  if (verdict.category === 'wrong_repo') await rerouteWrongRepo(db, target, verdict.reason, deps);
}

/** A file, a path, a name from the code, a number: something the agent looked at. */
const CONCRETE = /`[^`]+`|\w\.[a-z]{1,5}\b|\/\w|\w_\w|[a-z][A-Z]|\d/;
/** Only says that nothing was changed, or that all is well. */
const NOTHING_DONE = /\b(nothing|no|not|none|without|never|didn't|don't|doesn't|isn't)\b.*\b(chang\w*|edit\w*|modif\w*|fix\w*|commit\w*|pull request|pr|to do|action\w*|needed|necessary|required|wrong)\b|\b(looks?|is|are|works?|seems?)\s+(good|fine|ok|okay|correct|right|as (intended|expected|designed))\b/i;

/**
 * Pure: does this answer say anything about the bug, or only "I changed nothing"? One sentence that
 * names something concrete, or that says more than that nothing was done, counts. A language without
 * spaces between words counts only when it names something concrete: in doubt the report stays open.
 * @internal Exported for unit tests.
 */
export function hasEvidence(reason: string | null | undefined): boolean {
  const { notes } = splitAgentAnswer(agentAnswerText(null, String(reason ?? '')));
  return notes
    .split(/[.!?;](?=\s|$)|\n+/)
    .map((x) => x.trim())
    .some((x) => CONCRETE.test(x) || (!NOTHING_DONE.test(x) && x.split(/\s+/).length >= 4));
}

/** The agent found nothing in the code to change: the r8 ledger counts it as a false finding. */
const NOT_ACTIONABLE_CLOSED_REASON = 'not_reproducible';

/**
 * "The code is in another repository" (2026-12-17). On 2026-12-16 that answer closed five verified
 * backend bugs whose fixes had gone to the app's frontend repository. It says nothing about the bug,
 * so it never closes the report:
 *   - another linked repository is untried: the same job, once, goes there (same instructions, same
 *     payer, the same gates in fix-worker);
 *   - otherwise the report goes back in line with the reason.
 * Another attempt or open pull request on the report leaves it alone. Never throws.
 */
async function rerouteWrongRepo(
  db: SupabaseClient,
  target: VerdictTarget,
  reason: string | null,
  deps: VerdictDeps = {},
): Promise<'rerouted' | 'back_in_line' | 'open_work' | 'error'> {
  const must = <T>(r: { data: T; error: { message: string } | null }): T => {
    if (r.error) throw new Error(r.error.message);
    return r.data;
  };
  try {
    const { count, error: openErr } = await db
      .from('fix_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('report_id', target.reportId)
      .neq('id', target.attemptId)
      .is('merged_at', null)
      .or(OPEN_ATTEMPT_FILTER);
    if (openErr) throw new Error(openErr.message);
    if ((count ?? 0) > 0) return 'open_work';
    const [repoRes, reportRes, attemptRes, jobRes] = await Promise.all([
      db.from('project_repos').select('id, repo_url, is_primary, path_globs').eq('project_id', target.projectId),
      db.from('reports').select(`status, reopened_at, ${REPO_EVIDENCE_COLUMNS}`).eq('id', target.reportId).eq('project_id', target.projectId).maybeSingle(),
      db.from('fix_attempts').select('id, created_at').eq('report_id', target.reportId).eq('failure_category', 'wrong_repo').limit(50),
      db.from('fix_dispatch_jobs').select('id, fix_attempt_id, requested_by, inventory_action_node_id, dispatch_metadata').eq('project_id', target.projectId).eq('report_id', target.reportId).order('created_at', { ascending: false }).limit(50),
    ]);
    const repos = (must(repoRes) ?? []) as LinkedRepo[];
    const report = must(reportRes) as unknown as (RepoEvidence & { status?: string | null; reopened_at?: string | null }) | null;
    if (!report) return 'error';
    type Job = { id: string; fix_attempt_id: string | null; requested_by: string | null; inventory_action_node_id: string | null; dispatch_metadata: Record<string, unknown> | null };
    const jobs = (must(jobRes) ?? []) as Job[];
    // A reopen is a new start: an answer from before it no longer rules a repository out.
    const since = Date.parse(report.reopened_at ?? '');
    const said = new Set([
      target.attemptId,
      ...((must(attemptRes) ?? []) as Array<{ id: string; created_at: string | null }>).filter((a) => !(Date.parse(a.created_at ?? '') <= since)).map((a) => a.id),
    ]);
    const primary = repos.find((r) => r.is_primary)?.id ?? repos[0]?.id ?? null;
    const ran = jobs.filter((j) => j.fix_attempt_id && said.has(j.fix_attempt_id));
    const mine = ran.find((j) => j.fix_attempt_id === target.attemptId) ?? null;
    // A local worker's answer has no job: its clone is not known here, so the primary one counts as tried.
    const tried = new Set([...ran.map((j) => dispatchRepoId(j.dispatch_metadata) ?? primary), ...(mine ? [] : [primary])].filter((x): x is string => !!x));
    const meta = mine?.dispatch_metadata ?? {};
    const next = afterWrongRepo({ repos, tried, canReroute: !!mine && !meta.rerouted_from && !meta.ask_id, reason, report });
    const note = verdictReasonText(reason);
    if (next.do === 'reroute') {
      const { target_repo_id: _t, target_repo_url: _u, routed_why: _w, ...kept } = meta;
      const { error } = await db.from('fix_dispatch_jobs').insert({
        project_id: target.projectId,
        report_id: target.reportId,
        ...(mine!.requested_by ? { requested_by: mine!.requested_by } : {}),
        ...(mine!.inventory_action_node_id ? { inventory_action_node_id: mine!.inventory_action_node_id } : {}),
        skill: 'dispatch_fix',
        // The dispatch sweeper (every minute) starts it.
        status: 'queued',
        dispatch_metadata: { ...kept, routed_repo_id: next.repo.id, rerouted_from: target.attemptId },
      });
      if (error) throw new Error(error.message);
      const to = repoNames(next.repo.repo_url)?.slug ?? next.repo.repo_url;
      await fixEvent(db, {
        attemptId: target.attemptId,
        projectId: target.projectId,
        kind: 'completed',
        status: 'ok',
        label: "Sent to the app's other repository",
        detail: `The coding agent says the code is in another repository, so the same fix goes to ${to}. Its evidence: ${note || 'it left no notes'}.`.slice(0, 500),
        dedupeKey: `wrong-repo-reroute:${target.attemptId}`,
        payload: { agent: target.agent, verdict: 'wrong_repo', repo: to },
      });
      return 'rerouted';
    }
    const at = (deps.now?.() ?? new Date()).toISOString();
    const why = `autofix_blocked: ${next.why}`.slice(0, 500);
    must(await db.from('reports').update({ processing_error: why, updated_at: at }).eq('id', target.reportId).eq('project_id', target.projectId).select('id'));
    must(await db.from('reports').update({ status: 'classified', updated_at: at }).eq('id', target.reportId).eq('project_id', target.projectId).in('status', ['fixing', 'in_progress']).select('id'));
    await fixEvent(db, {
      attemptId: target.attemptId,
      projectId: target.projectId,
      kind: 'completed',
      status: 'ok',
      label: 'Back in line: no linked repository has the code',
      detail: `${next.why}${note ? ` Its evidence: ${note}.` : ''}`.slice(0, 500),
      dedupeKey: `wrong-repo-back:${target.attemptId}`,
      payload: { agent: target.agent, verdict: 'wrong_repo' },
    });
    return 'back_in_line';
  } catch (err) {
    log.error('wrong-repo verdict not handled; the report stays open', { reportId: target.reportId, err: err instanceof Error ? err.message : String(err) });
    return 'error';
  }
}

/**
 * Signal audit #9 (2026-12-06), operators' feature `verdict_auto_close`
 * (operator-flags.ts): a `not_actionable` verdict with evidence closes the report, with
 * the agent's notes kept as a fix event, instead of waiting in Needs you. On
 * 2026-12-05 eight such rows sat there with nothing for a person to decide.
 * `needs_human` never closes, and `already_fixed` keeps ADR 0082 (proof
 * first, resolveAlreadyFixed). Another attempt or open PR on the report
 * leaves it open. The write skips report-transition; an end user's reporter
 * is told the default line for the reason, recorded with the close
 * (close-notice.ts, 2026-12-09: no end user's report closes in silence).
 * A person reopens it from the bug page. Never throws.
 */
async function closeOnVerdict(
  db: SupabaseClient,
  target: VerdictTarget,
  verdict: { category: 'not_actionable'; reason: string | null },
  deps: VerdictDeps = {},
): Promise<'closed' | 'flag_off' | 'no_evidence' | 'open_work' | 'not_open' | 'error'> {
  try {
    if (!(await releaseFlagOn(db, target.projectId, 'verdict_auto_close'))) return 'flag_off';
    if (!hasEvidence(verdict.reason)) {
      const said = verdictReasonText(verdict.reason);
      await fixEvent(db, {
        attemptId: target.attemptId,
        projectId: target.projectId,
        kind: 'completed',
        status: 'ok',
        label: 'Left open: no evidence with the answer',
        detail: `The coding agent changed nothing and gave no evidence that nothing is wrong${said ? `. It said: "${said}"` : ''}.`.slice(0, 500),
        dedupeKey: `verdict-no-evidence:${target.attemptId}`,
        payload: { agent: target.agent, verdict: verdict.category, flag: 'verdict_auto_close' },
      });
      return 'no_evidence';
    }
    const { count, error: openErr } = await db
      .from('fix_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('report_id', target.reportId)
      .neq('id', target.attemptId)
      .is('merged_at', null)
      .or(OPEN_ATTEMPT_FILTER);
    if (openErr) throw new Error(openErr.message);
    if ((count ?? 0) > 0) return 'open_work';
    const nowDate = deps.now?.() ?? new Date();
    const now = nowDate.toISOString();
    const closedReason = NOT_ACTIONABLE_CLOSED_REASON;
    const patch: Record<string, unknown> = { status: 'dismissed', closed_reason: closedReason, updated_at: now };
    const { data: before } = await db
      .from('reports')
      .select('status, reporter_token_hash, reporter_kind, source, custom_metadata')
      .eq('id', target.reportId)
      .eq('project_id', target.projectId)
      .maybeSingle();
    const closeNotice = before
      ? closeNoticeFor({ row: before as never, closedReason, settings: await readReporterUpdateSettings(db, target.projectId), by: 'agent', now: nowDate })
      : null;
    const meta = withCloseNotice((before as { custom_metadata?: unknown } | null)?.custom_metadata, closeNotice);
    if (meta) patch.custom_metadata = meta;
    const write = (row: Record<string, unknown>) =>
      db.from('reports').update(row).eq('id', target.reportId).eq('project_id', target.projectId).in('status', RESOLVABLE_REPORT_STATUSES).select('id');
    let { data: changed, error } = await write({ ...patch, closed_via: 'agent' });
    // Before migration 20261202110000 there is no closed_via column.
    if (isMissingColumn(error)) ({ data: changed, error } = await write(patch));
    if (error) throw new Error(error.message);
    if (!changed || (changed as unknown[]).length === 0) return 'not_open';
    const token = (before as { reporter_token_hash?: string | null } | null)?.reporter_token_hash ?? null;
    if (closeNotice?.sent && token) {
      const { notifyReportStatusTransition } = await import('./report-status-notify.ts');
      await notifyReportStatusTransition(db, {
        projectId: target.projectId,
        reportId: target.reportId,
        reporterTokenHash: token,
        previousStatus: (before as { status?: string | null }).status ?? null,
        newStatus: 'dismissed',
        closedReason,
        closeNotice,
        // An agent's verdict, not the reporter's doing: no points lost.
        awardDismissPoints: false,
      }).catch((e: unknown) => log.warn('verdict close: reporter notice failed', { reportId: target.reportId, err: String(e) }));
    }
    // The bug's Linear issue is done when this was its last open report and another one was fixed.
    const { resolveExternalIssue } = await import('./integrations.ts');
    await resolveExternalIssue(target.reportId, target.projectId, db as never, { dismissed: true }).catch((e: unknown) =>
      log.warn('verdict close: the Linear issue was not completed', { reportId: target.reportId, err: String(e) }));
    const why = verdictReasonText(verdict.reason);
    await fixEvent(db, {
      attemptId: target.attemptId,
      projectId: target.projectId,
      kind: 'completed',
      status: 'ok',
      label: 'Closed: nothing in the code to change',
      detail: `The coding agent's evidence: ${why || 'it left no notes'}. Reopen the bug to send it again.`.slice(0, 500),
      dedupeKey: `verdict-auto-close:${target.attemptId}`,
      payload: { agent: target.agent, verdict: verdict.category, flag: 'verdict_auto_close' },
    });
    return 'closed';
  } catch (err) {
    log.error('verdict close failed; the report stays open', { reportId: target.reportId, err: err instanceof Error ? err.message : String(err) });
    return 'error';
  }
}
