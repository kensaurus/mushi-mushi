/**
 * FILE: packages/server/supabase/functions/_shared/fix-closed-unmerged.ts
 * PURPOSE: What happens to a fix and its report when its pull request closes without a merge.
 *          Apart from fix-merge.ts so a function that only closes pull requests does not carry
 *          the whole merge path (upload budget). fix-merge.ts re-exports it.
 */

import type { getServiceClient } from './db.ts';
import { applyDeferredAlreadyFixed } from './agent-verdict.ts';
import { closeDecision, recordFixDecision, type Decider } from './fix-decisions.ts';
import { closedUnmergedReportStatus, PR_CLOSED_UNMERGED_LABEL, shouldRevertReportOnPrClose, type FoldedInto } from './fix-loop-status.ts';
import { forEachCombinedChild } from './fix-together-fanout.ts';
import { log } from './logger.ts';
import { errorForLog } from './log-error.ts';
import { dispatchPluginEventDetached } from './plugins.ts';
import { isUpkeepFix } from './upkeep-link-db.ts';

type Db = ReturnType<typeof getServiceClient>;

export interface FixAttemptMergeRow {
  id: string;
  project_id: string;
  report_id: string;
  agent: string | null;
  branch: string | null;
  commit_sha: string | null;
  pr_url: string | null;
  pr_number: number | null;
  merged_at?: string | null;
}

/**
 * Idempotent bookkeeping for a fix PR that GitHub reports closed WITHOUT a
 * merge. Shared by ci-sync (poll / refresh-ci) and the pull_request.closed
 * webhook so the loop closes even when one of them never fires:
 *   - fix_attempts.pr_state → 'closed' (merged rows are never touched)
 *   - one `pr_state_changed` fix_event "PR closed without merge", which the
 *     report's unified timeline reads
 *   - the report leaves 'fixing' for its pre-fix status, unless a human moved
 *     it already or another attempt is still live
 * `unsaved` is set when a part failed; the rest is done all the same.
 */
export async function finalizeFixClosedUnmerged(
  db: Db,
  attempt: FixAttemptMergeRow,
  meta: CloseUnmergedMeta,
): Promise<CloseUnmergedResult> {
  // GitHub is asked once whether the PR was folded into a batch, for the lead
  // and every report of a combined fix (ADR 0111): they share the PR.
  let fold: Promise<{ number: number; url: string } | null> | null = null;
  const findFold = meta.findFold ? () => (fold ??= meta.findFold!()) : undefined;
  const result = await closeOneUnmerged(db, attempt, { ...meta, findFold });
  let unsaved = result.unsaved;
  if (!meta.combinedLead) {
    await forEachCombinedChild(db, attempt.id, 'close', async (child) => {
      unsaved ??= (await closeOneUnmerged(db, child, { ...meta, findFold, combinedLead: { justClosed: result.justClosed } })).unsaved;
    });
  }
  return unsaved ? { ...result, unsaved } : result;
}

async function closeOneUnmerged(
  db: Db,
  attempt: FixAttemptMergeRow,
  meta: CloseUnmergedMeta,
): Promise<CloseUnmergedResult> {
  const result = await closeUnmergedBookkeeping(db, attempt, meta);
  // Who decided (ADR 0124). A close this path did not make (already closed) may only improve the row.
  await recordFixDecision(db, attempt.id, closeDecision({ source: meta.source, foldedInto: result.foldedInto, decider: meta.decider }), {
    decidedAt: meta.closedAt ?? null,
    prNumber: meta.prNumber ?? attempt.pr_number ?? null,
    upgradeOnly: !result.justClosed,
  });
  // Folded into a batch PR: the report stays in Fixing behind the batch.
  if (result.foldedInto) return result;
  // An agent said "already fixed" while this PR was open, so the report
  // waited (ADR 0076): with the PR closed unmerged, resolve it now. After the
  // status revert, so it starts from the report's pre-fix status.
  if (result.justClosed) {
    const outcome = await applyDeferredAlreadyFixed(db as never, {
      reportId: attempt.report_id,
      projectId: attempt.project_id,
      closedAttemptId: attempt.id,
    });
    if (outcome === 'resolved') return { ...result, reportStatus: 'resolved' };
  }
  return result;
}

export interface CloseUnmergedResult {
  justClosed: boolean;
  reportStatus: string | null;
  foldedInto?: { number: number; url: string };
  /** The first read or write that failed and that running this again can make good. */
  unsaved?: { message: string; code?: string | null };
}

export interface CloseUnmergedMeta {
  prNumber?: number | null;
  closedAt?: string | null;
  source: 'ci_sync' | 'webhook' | 'console' | 'superseded';
  /**
   * The PR this one was folded into, if any (fix-release-ship.ts
   * findFoldingPr: an open or merged PR whose body lists the report as
   * `Mushi report: <uuid>`). Asked only when the report would leave Fixing.
   */
  findFold?: () => Promise<{ number: number; url: string; replaces?: true } | null>;
  /** Set on the call for a child of a combined fix (ADR 0111): the trigger already closed it, so "just closed" is the lead's. */
  combinedLead?: { justClosed: boolean };
  /** Who closed it, when the caller knows (the webhook's sender, the console user). ADR 0124. */
  decider?: Decider | null;
}

async function closeUnmergedBookkeeping(
  db: Db,
  attempt: FixAttemptMergeRow,
  meta: CloseUnmergedMeta,
): Promise<CloseUnmergedResult> {
  const { data: closedRow, error: closeErr } = await db
    .from('fix_attempts')
    .update({ pr_state: 'closed', updated_at: new Date().toISOString() })
    .eq('id', attempt.id)
    .is('merged_at', null)
    .or('pr_state.is.null,pr_state.neq.closed')
    .select('id')
    .maybeSingle();
  if (closeErr) {
    log.error('fix_attempts pr_state=closed update failed', { fixAttemptId: attempt.id, err: errorForLog(closeErr) });
  }
  let unsaved = closeErr ?? undefined;
  const justClosed = !!closedRow || meta.combinedLead?.justClosed === true;

  if (justClosed) {
    const prNumber = meta.prNumber ?? attempt.pr_number;
    const { error: eventErr } = await db.from('fix_events').insert({
      fix_attempt_id: attempt.id,
      project_id: attempt.project_id,
      kind: 'pr_state_changed',
      status: 'fail',
      label: PR_CLOSED_UNMERGED_LABEL,
      detail: prNumber ? `#${prNumber}` : null,
      at: meta.closedAt ?? new Date().toISOString(),
      dedupe_key: `pr_closed_unmerged:${attempt.id}:${meta.closedAt ?? 'unknown'}`,
      payload: { state: 'closed', merged: false, source: meta.source },
    });
    if (eventErr && eventErr.code !== '23505') {
      log.error('fix_events insert failed for closed PR', { fixAttemptId: attempt.id, err: errorForLog(eventErr) });
    }
  }

  const { data: report, error: reportErr } = await db
    .from('reports')
    .select('id, status, source, custom_metadata, fix_pr_url')
    .eq('id', attempt.report_id)
    .eq('project_id', attempt.project_id)
    .maybeSingle();
  if (reportErr) log.error('report read after closed PR failed', { reportId: attempt.report_id, err: errorForLog(reportErr) });
  unsaved ??= reportErr ?? undefined;
  if (!report) return { justClosed, reportStatus: null, unsaved };

  const { count: otherOpenAttempts, error: othersErr } = await db
    .from('fix_attempts')
    .select('id', { count: 'exact', head: true })
    .eq('report_id', attempt.report_id)
    .neq('id', attempt.id)
    .is('merged_at', null)
    .or('status.in.(queued,running),pr_state.in.(open,draft),and(pr_url.not.is.null,pr_state.is.null)');

  if (othersErr) {
    // Another fix may be running: the report stays where it is.
    log.error('other fixes of the report could not be read after closed PR', { reportId: attempt.report_id, err: errorForLog(othersErr) });
    return { justClosed, reportStatus: report.status, unsaved: unsaved ?? othersErr };
  }

  if (!shouldRevertReportOnPrClose({ reportStatus: report.status, otherOpenAttempts: otherOpenAttempts ?? 0 })) {
    return { justClosed, reportStatus: report.status, unsaved };
  }

  // F8 (2026-12-02): a fix PR closed because it was folded into a batch PR is
  // not a rejected fix. The report stays in Fixing behind the batch, which the
  // fixing sweep holds (decideFixingReport, FOLD_HOLD_MS) and the release
  // sweep promotes once the batch merges.
  const fold = meta.findFold ? await meta.findFold().catch(() => null) : null;
  if (fold) {
    const at = new Date().toISOString();
    const prNumber = meta.prNumber ?? attempt.pr_number ?? null;
    const foldedInto: FoldedInto = { pr_number: fold.number, pr_url: fold.url, from_pr_number: prNumber, at, ...(fold.replaces ? { replaces: true as const } : {}) };
    const { data: kept, error: keepErr } = await db
      .from('reports')
      .update({ custom_metadata: { ...((report.custom_metadata as Record<string, unknown> | null) ?? {}), folded_into: foldedInto }, updated_at: at })
      .eq('id', attempt.report_id)
      .eq('project_id', attempt.project_id)
      .eq('status', 'fixing')
      .select('id')
      .maybeSingle();
    if (keepErr) {
      // Its fix goes on in the batch: the report does not leave Fixing for a note that was not saved.
      log.error('folded-PR note on report failed', { reportId: attempt.report_id, err: errorForLog(keepErr) });
      return { justClosed, reportStatus: report.status, foldedInto: fold, unsaved: unsaved ?? keepErr };
    }
    if (kept) {
      const { error: eventErr } = await db.from('fix_events').insert({
        fix_attempt_id: attempt.id,
        project_id: attempt.project_id,
        kind: 'pr_state_changed',
        status: 'pending',
        label: `Folded into #${fold.number}`,
        detail: prNumber ? `#${prNumber} closed; the bug stays in Fixing until #${fold.number} ships` : `The bug stays in Fixing until #${fold.number} ships`,
        at,
        dedupe_key: `pr_folded:${attempt.id}:${fold.number}`,
        payload: { state: 'closed', merged: false, folded_into: fold.number, folded_into_url: fold.url, source: meta.source },
      });
      if (eventErr && eventErr.code !== '23505') {
        log.error('fix_events insert failed for folded PR', { fixAttemptId: attempt.id, err: errorForLog(eventErr) });
      }
      return { justClosed, reportStatus: 'fixing', foldedInto: fold, unsaved };
    }
  }

  // ADR 0063: never back to `new`; a rejected fix of Mushi's own finding waits for a recheck.
  const now = new Date().toISOString();
  // Upkeep (ADR 0161) is no bug: its report is done with, and goes to no lane and into no notice.
  const upkeep = await isUpkeepFix(db as never, attempt);
  const next = upkeep ? { status: 'dismissed' as const, fixRejected: null } : closedUnmergedReportStatus(report, attempt, now);
  const nextStatus = next.status;
  const { data: reverted, error: revertErr } = await db
    .from('reports')
    .update({
      status: nextStatus,
      updated_at: now,
      ...(next.fixRejected ? { custom_metadata: { ...((report.custom_metadata as Record<string, unknown> | null) ?? {}), fix_rejected: next.fixRejected } } : {}),
      ...(report.fix_pr_url && report.fix_pr_url === attempt.pr_url ? { fix_pr_url: null, fix_branch: null } : {}),
    })
    .eq('id', attempt.report_id)
    .eq('project_id', attempt.project_id)
    .eq('status', 'fixing')
    .select('id')
    .maybeSingle();
  if (revertErr) {
    log.error('report revert after closed PR failed', { reportId: attempt.report_id, err: errorForLog(revertErr) });
    return { justClosed, reportStatus: report.status, unsaved: unsaved ?? revertErr };
  }
  if (!reverted) return { justClosed, reportStatus: report.status, unsaved };
  if (upkeep) return { justClosed, reportStatus: nextStatus, unsaved };

  dispatchPluginEventDetached(db, attempt.project_id, 'report.status_changed', {
    report: { id: attempt.report_id, status: nextStatus },
    previousStatus: 'fixing',
    actor: { kind: 'system' },
  }).catch((e) => log.warn('Plugin dispatch failed', { event: 'report.status_changed', err: errorForLog(e) }));

  return { justClosed, reportStatus: nextStatus, unsaved };
}
