/**
 * FILE: report-transition.ts
 * PURPOSE: One implementation of the "report status changed" side-effect
 *          contract, shared by every actor surface — the admin PATCH route
 *          (console + MCP transition_status both land there) and the Slack
 *          card buttons.
 *
 *          Keeps the contract in one place so surfaces never diverge: fire
 *          the `report.status_changed` plugin event, resolve linked external
 *          issues on resolve, and notify the reporter. All side effects are
 *          best-effort — a failed webhook must never roll back a status
 *          change the human already made.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { log } from './logger.ts';
import { errorForLog } from './log-error.ts';
import { normalizeAdminStatus, toStoredStatus } from './report-status.ts';
import { CLOSING_STATUSES } from './report-close-runs.ts';
import { duplicatesFixedReport, notifyReportStatusTransition } from './report-status-notify.ts';
import { withCloseNotice, type CloseNoticeRecord } from './close-notice.ts';
import { closeNoticeFor, readReporterUpdateSettings } from './close-notice-db.ts';
import { withTakenBack } from './stuck-causes.ts';
import { resolveExternalIssue } from './integrations.ts';
import { dismissalDecidesBug } from './report-close-reasons.ts';
import { archiveLinkedSentryIssues, reopenSentryLinks, resolveLinkedSentryIssues, sentryCloseAction } from './sentry-resolve-back.ts';

/** Statuses that close a report; leaving one reopens its Sentry links. */
const DONE_STATUSES = new Set(['fixed', 'resolved', 'verified', 'dismissed']);

/** Why an API key cannot set `verified`: it means a person saw the fix work (ADR 0139). */
export const VERIFIED_IS_A_PERSONS =
  'A person confirms that a fix works: the reporter in the app, or someone on the team in the console. An API key cannot set "verified"; set "fixed" instead.';

/** The same for an AI agent's own console account (isAgentAccount). */
export const VERIFIED_IS_NOT_AN_AGENTS =
  "A person confirms that a fix works: the reporter in the app, or someone on the team in the console. This account is an AI agent's; set \"fixed\" instead.";

/** The actor of a close that came from Linear, where the issue has ended already. */
export const LINEAR_WEBHOOK_ACTOR = 'linear-webhook';

/** The actor of a reopening that the reporter's own reply caused. */
export const REPORTER_REPLY_ACTOR = 'reporter-reply';

/** True when a report leaves a done status for an open one. */
export function reopensReport(previousStatus: string, newStatus: string): boolean {
  return DONE_STATUSES.has(previousStatus) && !DONE_STATUSES.has(newStatus);
}
import { dispatchPluginEventDetached } from './plugins.ts';
import { closeReportPipelines, closesPipelines } from './report-pipelines-close.ts';
import { markReportCardClosed } from './slack.ts';

const transitionLog = log.child('report-transition');

/**
 * Keep a detached side effect alive after the response is sent. Without it
 * the edge runtime may stop the worker first: a report closed as "works as
 * intended" in the console left its Sentry issue open, with no error logged
 * (36 links found open on 2026-11-03). Supabase: an instance runs on only
 * until the promises given to EdgeRuntime.waitUntil settle. Outside the edge
 * runtime (tests) this is a no-op.
 */
function keepAlive(p: Promise<unknown>): void {
  const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  if (edgeRuntime && typeof edgeRuntime.waitUntil === 'function') edgeRuntime.waitUntil(p);
}

export interface TransitionActor {
  kind: 'admin' | 'slack' | 'system' | 'api_key';
  /** Console user id, Slack user id, automation name, or the id of the key (CLI, MCP). */
  id: string;
  /** For a Slack click: the Mushi member it acted as (ADR 0093). */
  userId?: string;
}

/**
 * Fire the full status-transition side-effect set. Call AFTER the row update
 * succeeded, and only when the stored status actually changed. `newStatus`
 * must already be the stored form (resolved → fixed).
 */
export function runStatusTransitionSideEffects(
  db: SupabaseClient,
  input: {
    reportId: string;
    projectId: string;
    reporterTokenHash: string | null;
    previousStatus: string;
    newStatus: string;
    actor: TransitionActor;
    /** Why a dismissed report was closed; forwarded to the reporter message. */
    closedReason?: string | null;
    /** What the close decided for its reporter (close-notice.ts): the line, or not told. */
    closeNotice?: CloseNoticeRecord | null;
    /** False when the caller sends its own reporter message (release publish). */
    notifyReporter?: boolean;
    /**
     * A monitor saw the bug again and reopened the report (report-reopen.ts): the reporter hears it only
     * when they were told of a fix since the reopening before this one. `openInSentry`: Sentry was the
     * one that saw it, so its issue is open there already.
     */
    seenAgain?: { previousReopenedAt: string | null; openInSentry: boolean };
  },
): void {
  // A reopened report's Sentry links count as open again, so a later "fixed"
  // resolves the issue in Sentry instead of skipping an old resolved_at.
  if (reopensReport(input.previousStatus, input.newStatus)) {
    keepAlive(
      reopenSentryLinks(db, input.projectId, input.reportId, ...(input.seenAgain?.openInSentry ? ([{ inSentry: false }] as const) : ([] as const))).catch((e: unknown) =>
        transitionLog.error('Reopening Sentry links failed', { reportId: input.reportId, err: errorForLog(e) }),
      ),
    );
  }
  try {
    dispatchPluginEventDetached(db, input.projectId, 'report.status_changed', {
      report: { id: input.reportId, status: input.newStatus },
      previousStatus: input.previousStatus,
      actor:
        input.actor.kind === 'admin'
          ? { kind: 'admin', userId: input.actor.id }
          : { kind: input.actor.kind, id: input.actor.id, ...(input.actor.userId ? { userId: input.actor.userId } : {}) },
    }).catch((e) =>
      transitionLog.warn('Plugin dispatch failed', {
        event: 'report.status_changed',
        err: errorForLog(e),
      }),
    );
  } catch (e) {
    transitionLog.warn('Plugin dispatch failed (sync)', {
      event: 'report.status_changed',
      err: errorForLog(e),
    });
  }
  // `resolved` arrives here in its stored form `fixed`; both spell "done".
  if (input.newStatus === 'fixed' || input.newStatus === 'resolved') {
    keepAlive(
      resolveExternalIssue(input.reportId, input.projectId, db, { endedInLinear: input.actor.id === LINEAR_WEBHOOK_ACTOR }).catch((e: unknown) =>
        transitionLog.error('resolveExternalIssue failed', {
          reportId: input.reportId,
          err: errorForLog(e),
        }),
      ),
    );
    // Reports imported from Sentry are linked by issue id and resolved with the
    // project's own Sentry token (the merge path does the same). Without this,
    // marking such a report fixed by hand never reached Sentry.
    keepAlive(
      resolveLinkedSentryIssues(db, {
        projectId: input.projectId,
        reportId: input.reportId,
        fixAttemptId: null,
        prUrl: null,
        note: `marked fixed in Mushi Mushi by ${input.actor.kind === 'admin' ? 'a console user' : input.actor.kind === 'api_key' ? 'an API key' : input.actor.kind}.`,
      })
        .then((r) => {
          if (r.failed.length) transitionLog.error('Sentry resolve on fixed failed', { reportId: input.reportId, failed: r.failed })
        })
        .catch((e: unknown) => transitionLog.error('Sentry resolve on fixed threw', { reportId: input.reportId, err: errorForLog(e) })),
    );
  }
  // The last open report of a Linear issue: a decision about its bug completes the issue when another one was fixed.
  if (input.newStatus === 'dismissed') {
    keepAlive(
      completeSharedIssue(db, input).catch((e: unknown) =>
        transitionLog.error('resolveExternalIssue failed', { reportId: input.reportId, err: errorForLog(e) }),
      ),
    );
  }
  // Closed as not-a-bug: archive the linked Sentry issue so it leaves
  // Sentry's unresolved list too (it comes back if it escalates).
  if (input.newStatus === 'dismissed' && sentryCloseAction(input.closedReason) === 'archive') {
    keepAlive(
      archiveLinkedSentryIssues(db, {
        projectId: input.projectId,
        reportId: input.reportId,
        closedReason: input.closedReason as string,
      })
        .then((r) => {
          if (r.failed.length) transitionLog.error('Sentry archive on close failed', { reportId: input.reportId, failed: r.failed })
        })
        .catch((e: unknown) => transitionLog.error('Sentry archive on close threw', { reportId: input.reportId, err: errorForLog(e) })),
    );
  }

  // ADR 0120: the report's team card says it is closed (a Slack click edits its own card already).
  if (DONE_STATUSES.has(input.newStatus) && input.actor.kind !== 'slack') {
    keepAlive(
      markReportCardClosed(db, { reportId: input.reportId, projectId: input.projectId, status: input.newStatus }).catch((e: unknown) =>
        transitionLog.warn('Closing the Slack card failed', { reportId: input.reportId, err: errorForLog(e) }),
      ),
    );
  }
  if (closesPipelines(input.newStatus)) {
    keepAlive(
      closeReportPipelines(db, {
        reportId: input.reportId,
        projectId: input.projectId,
        reportStatus: input.newStatus,
      }).catch((e: unknown) =>
        transitionLog.warn('Closing the report pipelines failed', { reportId: input.reportId, err: errorForLog(e) }),
      ),
    );
  }
  if (input.reporterTokenHash && input.notifyReporter !== false) {
    keepAlive(
      notifyReportStatusTransition(db, {
        projectId: input.projectId,
        reportId: input.reportId,
        reporterTokenHash: input.reporterTokenHash,
        previousStatus: input.previousStatus,
        newStatus: input.newStatus,
        closedReason: input.closedReason ?? null,
        closeNotice: input.closeNotice ?? null,
        byReporter: input.actor.id === REPORTER_REPLY_ACTOR,
        ...(input.seenAgain ? { onlyIfToldFixedSince: input.seenAgain.previousReopenedAt } : {}),
      }).catch((e) =>
        transitionLog.error('Notification failed', { reportId: input.reportId, err: errorForLog(e) }),
      ),
    );
  }
}

/** A duplicate of a fixed report says that its bug is fixed; one of an open or a dismissed report says nothing. */
async function completeSharedIssue(db: SupabaseClient, input: { reportId: string; projectId: string; closedReason?: string | null }): Promise<void> {
  const { reportId, projectId, closedReason } = input;
  if (dismissalDecidesBug(closedReason)) await resolveExternalIssue(reportId, projectId, db, { dismissed: true });
  else if (closedReason === 'duplicate' && (await duplicatesFixedReport(db, projectId, reportId))) {
    await resolveExternalIssue(reportId, projectId, db, { dismissed: 'duplicate_of_fixed' });
  }
}

export type TransitionResult =
  /** `changed: false`: somebody else was faster, nothing was done, and `previousStatus` is what the report is now. */
  | { ok: true; previousStatus: string; storedStatus: string; changed: boolean }
  | { ok: false; code: 'INVALID_STATUS' | 'NOT_FOUND' | 'DB_ERROR' | 'CONFLICT'; message: string };

/** How often a write that no longer finds the status it read looks again, as in the report's own PATCH. */
const MAX_ROUNDS = 5;

/** Whether a write that lost to somebody else has nothing left to do: they closed the report, or set the same status. */
export function decidedByAnother(statusNow: string, wanted: string): boolean {
  return CLOSING_STATUSES.has(statusNow) || toStoredStatus(statusNow) === wanted;
}

/** What a person in Slack reads when the report was closed before their click got here. */
export function somebodyWasFaster(statusNow: string): string {
  return `Somebody else was faster: this report is already marked ${toStoredStatus(statusNow) ?? statusNow}. Nothing was changed, and its reporter was not told a second time.`;
}

/**
 * Convenience for trusted server-side actors (Slack buttons): normalize the
 * status alias, persist the stored form, then run the side-effect contract.
 * The admin PATCH route keeps its own multi-field update and calls
 * `runStatusTransitionSideEffects` directly.
 *
 * It writes only over the status it read. Of two at the same moment only one runs the side effects;
 * the other one answers `changed: false`.
 */
export async function applyReportStatusTransition(
  db: SupabaseClient,
  input: {
    reportId: string;
    requestedStatus: string;
    actor: TransitionActor;
  },
): Promise<TransitionResult> {
  const normalized = normalizeAdminStatus(input.requestedStatus);
  if (!normalized) {
    return {
      ok: false,
      code: 'INVALID_STATUS',
      message: `Unknown status: ${input.requestedStatus}`,
    };
  }
  const storedStatus = normalized === 'resolved' ? 'fixed' : normalized;
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const result = await tryTransition(db, { ...input, storedStatus, lostBefore: round > 1 });
    if (result) return result;
  }
  return { ok: false, code: 'CONFLICT', message: 'The report was changed by others at the same moment. Try again.' };
}

/** One read and one write. Null when the status it read had changed before its write. */
async function tryTransition(
  db: SupabaseClient,
  input: { reportId: string; storedStatus: string; actor: TransitionActor; lostBefore: boolean },
): Promise<TransitionResult | null> {
  const { storedStatus } = input;
  const { data: report } = await db
    .from('reports')
    // The columns close-notice-db.ts closeNoticeFor reads, spelled out: a literal keeps the row typed.
    .select('project_id, status, closed_reason, reporter_token_hash, reporter_kind, source, custom_metadata')
    .eq('id', input.reportId)
    .single();
  if (!report) {
    return { ok: false, code: 'NOT_FOUND', message: 'Report not found' };
  }
  // Compare on the stored canonical form (resolved is persisted as fixed) so
  // canonicalizing a legacy row isn't treated as a real transition —
  // otherwise it would re-award points and re-fire a `fixed` notification.
  const previousStatus: string = report.status;
  const changed = storedStatus !== toStoredStatus(previousStatus);
  if (previousStatus === storedStatus || (input.lostBefore && decidedByAnother(previousStatus, storedStatus))) {
    return { ok: true, previousStatus, storedStatus, changed: false };
  }

  // A close of an end user's report tells its reporter the default line, recorded with the close
  // (close-notice.ts): a Slack button or a Sentry resolve never closes it in silence.
  let closeNotice: CloseNoticeRecord | null = null;
  const patch: Record<string, unknown> = { status: storedStatus };
  if (storedStatus === 'dismissed') {
    // How it was closed (Progress, R7): a Slack button is a person; a system actor (Sentry) is automatic.
    patch.closed_via = input.actor.kind === 'system' ? 'automatic' : 'person';
    closeNotice = closeNoticeFor({
      row: report as never,
      closedReason: (report as { closed_reason?: string | null }).closed_reason ?? null,
      settings: await readReporterUpdateSettings(db, report.project_id),
      by: input.actor.kind === 'system' ? 'automatic' : 'person',
      now: new Date(),
    });
    const meta = withCloseNotice((report as { custom_metadata?: unknown }).custom_metadata, closeNotice);
    if (meta) patch.custom_metadata = meta;
  }

  // When it was fixed, as the admin PATCH records it: time-to-fix and the release notes read it.
  if (changed && storedStatus === 'fixed') patch.fixed_at = new Date().toISOString();
  // A new round of notices for its reporter (reporter-fix-notice.ts roundKey).
  if (changed && storedStatus === 'reopened') patch.reopened_at = new Date().toISOString();

  const takenBack = withTakenBack((report as { custom_metadata?: unknown }).custom_metadata, toStoredStatus(previousStatus), storedStatus, new Date());
  if (takenBack) patch.custom_metadata = takenBack;

  const { data: written, error } = await db
    .from('reports')
    .update(patch)
    .eq('id', input.reportId)
    .eq('status', previousStatus)
    .select('id');
  if (error) {
    return { ok: false, code: 'DB_ERROR', message: error.message };
  }
  if (!written?.length) return null;

  if (changed) {
    runStatusTransitionSideEffects(db, {
      reportId: input.reportId,
      projectId: report.project_id,
      reporterTokenHash: report.reporter_token_hash ?? null,
      previousStatus,
      newStatus: storedStatus,
      actor: input.actor,
      closeNotice,
    });
  }

  return { ok: true, previousStatus, storedStatus, changed };
}
