/**
 * FILE: report-status-notify.ts
 * PURPOSE: Single entry point for reporter-facing notifications on admin/fix-worker status transitions.
 *
 * OVERVIEW:
 * - Gates on project_settings.reporter_notifications_enabled (default true).
 * - Idempotent via createNotification's delivery ledger.
 * - Used by admin PATCH, fix-worker, and finalizeFixMerge so paths never diverge.
 * - Pipeline messages (fix started, fixed, closed, reopened) are `reviewable`: a project
 *   in review mode holds them in the console Outbox (Plan 018 decision 7).
 *   Reporters following the report (theirs was a duplicate) get a copy.
 * - closed_reason 'spam' or 'false_alarm' closes silently: no message at all.
 * - A fix merge says `merged`; `fixed` waits until the fix is in the app
 *   (`notifyReporterFixReached`, ADR 0131 N4).
 * - `merged` and `fixed` go to people only (close-notice.ts hearsOfFix): a report an agent filed tells
 *   nobody, and a person who follows it still hears.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { awardReportPointsOnce } from './reputation.ts';
import {
  createNotification,
  withdrawClosedNotices,
  buildNotificationMessage,
  notifyFollowers,
  type NotificationPayload,
  type NotificationType,
} from './notifications.ts';
import { isReporterFixedStatus, toStoredStatus } from './report-status.ts';
import { CLOSING_STATUSES } from './report-close-runs.ts';
import { silentClosedReason } from './report-close-reasons.ts';
import { closeNoticeLine, closeNoticeTells, hearsOfFix, type CloseNoticeRecord } from './close-notice.ts';
import { closedReasonText } from './reporter-copy.ts';
import { FIX_NOTICE_DEDUPE_KEY, fixNoticeMessage, fixRollout, fromEarlierRound, roundKey, type FixNotice, type FixRollout } from './reporter-fix-notice.ts';
import { log } from './logger.ts';
import { errorForLog } from './log-error.ts';

const notifyLog = log.child('report-status-notify');

async function reporterNotificationsEnabled(
  db: SupabaseClient,
  projectId: string,
): Promise<boolean> {
  const { data } = await db
    .from('project_settings')
    .select('reporter_notifications_enabled')
    .eq('project_id', projectId)
    .maybeSingle();
  // Column defaults to true; only skip when explicitly false.
  return (data as { reporter_notifications_enabled?: boolean } | null)
    ?.reporter_notifications_enabled !== false;
}

export interface ReportStatusTransitionNotifyInput {
  projectId: string;
  reportId: string;
  reporterTokenHash: string | null | undefined;
  previousStatus: string | null | undefined;
  newStatus: string;
  /** For `dismissed`: why it was closed. 'spam' and 'false_alarm' send nothing. */
  closedReason?: string | null;
  /**
   * For `dismissed`: what the close decided (close-notice.ts, stored as
   * custom_metadata.close_notice). Not told → nothing is sent; a person's line
   * → sent word for word. Absent: the default line for the reason.
   */
  closeNotice?: CloseNoticeRecord | null;
  /** The reporter's own reply caused the move: its notice answers them and never waits in the Outbox. */
  byReporter?: boolean;
  /**
   * For `reopened`, when a monitor (Sentry, CloudWatch) did it: the reporter hears it only when word of a fix has reached them
   * since this moment, the reopening before this one (null: the report was never reopened before).
   */
  onlyIfToldFixedSince?: string | null;
  /**
   * For `dismissed`: false when Mushi Mushi closed it on its own (the 30-day
   * expiry, an agent's verdict). The reporter is told, but loses no points for
   * a stall that was not theirs. Default true.
   */
  awardDismissPoints?: boolean;
  /**
   * 'fix_merge': a fix PR merged or shipped (fix-merge.ts). The reporter hears
   * `merged`, not `fixed`: the fix is not in the app yet. `fixed` follows from
   * fix-verifier once it is live, or 7 days after ship (reporter-fix-notice.ts,
   * ADR 0131 N4). A person marking a report fixed by hand sends `fixed`, worded
   * as a fix to try, not as fixed (ADR 0139, D14) — or `merged`, when a fix of
   * Mushi Mushi's shipped and is not in the app yet (`fixedNoticeType`).
   */
  via?: 'fix_merge';
}

/**
 * Which notice a move to fixed sends. A fix merge says `merged`. So does a
 * person closing it as fixed while the report's newest shipped fix is not
 * seen in the app yet (`checking`): "fixed" then would be told before the fix
 * is live (promise health N4), and the live notice follows from fix-verifier
 * as for any merge. Otherwise `fixed`.
 * @internal Exported for unit tests.
 */
export function fixedNoticeType(via: 'fix_merge' | undefined, rollout: FixRollout | null): 'merged' | 'fixed' {
  return via === 'fix_merge' || rollout === 'checking' ? 'merged' : 'fixed';
}

/** A notice names points only when this move gave some. */
const pointsField = (points: number | null): { points?: number } => (points && points > 0 ? { points } : {});

/** Where the report's newest shipped fix is (null: none shipped, or the read failed). */
async function reportFixRollout(db: SupabaseClient, reportId: string): Promise<FixRollout | null> {
  try {
    const { data, error } = await db
      .from('fix_attempts')
      .select('shipped_at, live_at')
      .eq('report_id', reportId)
      .not('shipped_at', 'is', null);
    if (error) throw new Error(error.message);
    return fixRollout((data ?? []) as Array<{ shipped_at: string | null; live_at: string | null }>, new Date());
  } catch (e) {
    // The notice still goes, worded for a fix to try (`fixed`), never "fixed".
    notifyLog.warn('fix_rollout_read_failed', { reportId, err: errorForLog(e) });
    return null;
  }
}

/**
 * Owner first, then every follower of the report. Followers earned no points
 * on this report, so their copy drops `points` and the owner's
 * "confirmed, +50 points" becomes a plain `fix_started`.
 */
async function notifyOwnerAndFollowers(
  db: SupabaseClient,
  input: ReportStatusTransitionNotifyInput & { reporterTokenHash: string },
  type: NotificationType,
  payload: NotificationPayload,
  reviewable: boolean,
  /** `payload.message` is a person's own words: every copy keeps them (close-notice.ts). */
  verbatim = false,
): Promise<void> {
  const round = type === 'confirmed' ? {} : await noticeRound(db, input.reportId);
  if (round.open) return;
  const { dedupeKey } = round;
  const aboutFix = type === 'merged' || type === 'fixed';
  if (!aboutFix || round.hearsOfFix !== false) await createNotification(db, input.projectId, input.reportId, input.reporterTokenHash, type, payload, { reviewable, verbatim, dedupeKey });
  const followerType: NotificationType = type === 'confirmed' ? 'fix_started' : type;
  const { points: _points, ...followerPayload } = payload;
  await notifyFollowers(
    db,
    input.projectId,
    input.reportId,
    followerType,
    { ...followerPayload, message: verbatim ? payload.message : buildNotificationMessage(followerType, {}) },
    { reviewable, verbatim, dedupeKey, aboutFix },
  );
}

/** The report's round, as its row says it now. `open`: reopened since the close this notice is about, which is no longer true. */
async function noticeRound(db: SupabaseClient, reportId: string): Promise<{ dedupeKey?: string | null; open?: boolean; hearsOfFix?: boolean }> {
  const { data, error } = await db.from('reports').select('status, reopened_at, reporter_kind, source, custom_metadata').eq('id', reportId).maybeSingle();
  if (error) notifyLog.warn('notice_round_read_failed', { reportId, err: errorForLog(error) });
  const row = data as ({ status?: string | null; reopened_at?: string | null } & Parameters<typeof hearsOfFix>[0]) | null;
  return { dedupeKey: roundKey(null, row?.reopened_at), hearsOfFix: !row || hearsOfFix(row), open: Boolean(row?.status) && !CLOSING_STATUSES.has(row!.status!) };
}

/**
 * The words a close sends: the person's line, else the line for the reason
 * (the one the widget shows), else the plain "reviewed and closed".
 * @internal Exported for unit tests.
 */
export function dismissedMessage(closedReason: string | null | undefined, line: string | null): string {
  if (line) return line;
  const text = closedReasonText(closedReason);
  return closedReason && text !== closedReasonText(null) ? text : buildNotificationMessage('dismissed', {});
}

/** Whether the report this one was grouped under is fixed. False when it cannot be read. */
export async function duplicatesFixedReport(db: SupabaseClient, projectId: string, reportId: string): Promise<boolean> {
  const canonical = await canonicalReportFor(db, reportId);
  if (!canonical) return false;
  const { data } = await db.from('reports').select('status').eq('id', canonical).eq('project_id', projectId).maybeSingle();
  return ['fixed', 'verified'].includes(toStoredStatus((data as { status?: string } | null)?.status) ?? '');
}

/** The canonical report a duplicate was grouped under, or null. */
async function canonicalReportFor(db: SupabaseClient, reportId: string): Promise<string | null> {
  const { data: report, error } = await db
    .from('reports')
    .select('report_group_id')
    .eq('id', reportId)
    .maybeSingle();
  const groupId = (report as { report_group_id?: string | null } | null)?.report_group_id;
  if (error || !groupId) return null;
  const { data: group } = await db
    .from('report_groups')
    .select('canonical_report_id')
    .eq('id', groupId)
    .maybeSingle();
  const canonical = (group as { canonical_report_id?: string | null } | null)?.canonical_report_id ?? null;
  return canonical && canonical !== reportId ? canonical : null;
}

/** What tells a reporter that their bug is fixed. `merged` does not: it promises word once the fix is in the app. */
const FIXED_WORDS: NotificationType[] = ['fixed', 'released'];

/**
 * Whether word of a fix has gone out to this reporter since `since`: in the app, by email or by push.
 * One that waited (Outbox, daily email) and was taken back never reached them. A failed read answers no.
 */
async function toldFixedSince(db: SupabaseClient, reportId: string, reporterTokenHash: string, since: string | null): Promise<boolean> {
  const sentFrom = (table: 'reporter_notifications' | 'notification_deliveries') =>
    db.from(table).select('created_at').eq('report_id', reportId).eq('reporter_token_hash', reporterTokenHash).eq('status', 'sent').in('notification_type', FIXED_WORDS);
  const reads = await Promise.all([sentFrom('reporter_notifications'), sentFrom('notification_deliveries')]);
  for (const { error } of reads) if (error) notifyLog.error('told_fixed_read_failed', { reportId, err: errorForLog(error) });
  return reads.some(({ data }) => ((data ?? []) as Array<{ created_at?: string | null }>).some((row) => !fromEarlierRound(row.created_at, since)));
}

/**
 * The key of a duplicate notice: the canonical report's id, as the reports_follow_canonical trigger writes
 * it. When that notice is from before the last reopening, the trigger adds none for this close (its key is
 * taken), so the notice of this round gets a key of its own (BL-306).
 */
async function duplicateNoticeKey(db: SupabaseClient, reportId: string, canonical: string): Promise<string> {
  const [notice, report] = await Promise.all([
    db.from('reporter_notifications').select('created_at').eq('report_id', reportId).eq('notification_type', 'duplicate_linked').eq('dedupe_key', canonical).maybeSingle(),
    db.from('reports').select('reopened_at').eq('id', reportId).maybeSingle(),
  ]);
  const error = notice.error ?? report.error;
  if (error) notifyLog.warn('duplicate_round_read_failed', { reportId, err: errorForLog(error) });
  const reopenedAt = (report.data as { reopened_at?: string | null } | null)?.reopened_at;
  const told = notice.data as { created_at?: string | null } | null;
  return (told && fromEarlierRound(told.created_at, reopenedAt) && roundKey(canonical, reopenedAt)) || canonical;
}

async function notifyDuplicateClose(
  db: SupabaseClient,
  projectId: string,
  reportId: string,
  reporterTokenHash: string,
): Promise<void> {
  const canonical = await canonicalReportFor(db, reportId);
  if (!canonical) {
    // The close route requires a group; without one there is nothing to follow.
    notifyLog.warn('duplicate_close_without_canonical', { reportId });
    return;
  }
  await createNotification(
    db,
    projectId,
    reportId,
    reporterTokenHash,
    'duplicate_linked',
    { message: buildNotificationMessage('duplicate_linked', {}), reportId, canonicalReportId: canonical },
    { dedupeKey: await duplicateNoticeKey(db, reportId, canonical) },
  );
}

/**
 * Notify the reporter (in-app / email per prefs) when a report's status changes.
 * No-op when notifications are disabled, token hash is missing, or status unchanged.
 */
export async function notifyReportStatusTransition(
  db: SupabaseClient,
  input: ReportStatusTransitionNotifyInput,
): Promise<void> {
  const { projectId, reportId, reporterTokenHash } = input;
  if (!reporterTokenHash) return;
  const owner = { ...input, reporterTokenHash };

  const previousStatus = toStoredStatus(input.previousStatus) ?? input.previousStatus ?? null;
  const newStatus = toStoredStatus(input.newStatus) ?? input.newStatus;
  if (!newStatus || newStatus === previousStatus) return;

  if (!(await reporterNotificationsEnabled(db, projectId))) return;

  try {
    if (newStatus === 'fixing' && previousStatus !== 'fixing') {
      const points = await awardReportPointsOnce(db, projectId, reportId, 'confirmed');
      await notifyOwnerAndFollowers(db, owner, 'confirmed', {
        message: buildNotificationMessage('confirmed', { points: points ?? undefined }),
        ...pointsField(points),
        reportId,
      }, true);
      return;
    }

    if (isReporterFixedStatus(newStatus) && !isReporterFixedStatus(previousStatus ?? '')) {
      // Points at merge, as before: the later `fixed` notice awards nothing.
      const points = await awardReportPointsOnce(db, projectId, reportId, 'fixed');
      const type: NotificationType = fixedNoticeType(
        input.via,
        input.via === 'fix_merge' ? null : await reportFixRollout(db, reportId),
      );
      await notifyOwnerAndFollowers(db, owner, type, {
        message: buildNotificationMessage(type, {}),
        ...pointsField(points),
        reportId,
      }, true);
      return;
    }

    if (newStatus === 'verified' && previousStatus !== 'verified') {
      await createNotification(db, projectId, reportId, reporterTokenHash, 'verified', {
        message: buildNotificationMessage('verified', {}),
        reportId,
      });
      return;
    }

    // Only when it was closed: "we reopened your report" is not true of an open one.
    if (newStatus === 'reopened' && CLOSING_STATUSES.has(previousStatus ?? '')) {
      await withdrawClosedNotices(db, reportId);
      if (input.onlyIfToldFixedSince !== undefined && !(await toldFixedSince(db, reportId, reporterTokenHash, input.onlyIfToldFixedSince))) return;
      const { dedupeKey } = await noticeRound(db, reportId);
      await createNotification(db, projectId, reportId, reporterTokenHash, 'reopened', {
        message: buildNotificationMessage('reopened', {}),
        reportId,
        ...(input.byReporter === true ? { byReporter: true } : {}),
      }, { reviewable: input.byReporter !== true, dedupeKey });
      return;
    }

    if (newStatus === 'dismissed' && previousStatus !== 'dismissed') {
      if (silentClosedReason(input.closedReason)) return;
      // A person chose not to tell them, with a reason kept on the report (close-notice.ts).
      if (!closeNoticeTells(input.closeNotice)) return;
      if (input.awardDismissPoints !== false) {
        await awardReportPointsOnce(db, projectId, reportId, 'dismissed');
      }
      // A duplicate close sends exactly ONE notice: `duplicate_linked`, keyed
      // by the canonical report id — the same key the reports_follow_canonical
      // trigger writes. When the trigger already wrote it (at grouping or at
      // this close) the unique index makes this a no-op; when the trigger's
      // insert failed (it swallows errors so grouping survives), this is the
      // notice. A 'dismissed' message on top would be the second notice.
      if (input.closedReason === 'duplicate') {
        await notifyDuplicateClose(db, projectId, reportId, reporterTokenHash);
        return;
      }
      const line = closeNoticeLine(input.closeNotice);
      await notifyOwnerAndFollowers(db, owner, 'dismissed', {
        message: dismissedMessage(input.closedReason, line),
        reportId,
        closedReason: input.closedReason ?? null,
      }, true, Boolean(line));
    }
  } catch (e) {
    notifyLog.warn('notifyReportStatusTransition failed', {
      reportId,
      newStatus,
      err: errorForLog(e),
    });
  }
}

/**
 * The `fixed` notice after a `merged` one: the fix is live, or 7 days passed
 * without a deploy signal (reporter-fix-notice.ts decides which, and when).
 * Keyed on FIX_NOTICE_DEDUPE_KEY so the owner and each follower get it once,
 * held rows included. Throws on a failed in-app write so the sweep retries.
 */
export async function notifyReporterFixReached(
  db: SupabaseClient,
  notice: FixNotice,
): Promise<void> {
  if (!(await reporterNotificationsEnabled(db, notice.projectId))) return;
  const payload: NotificationPayload = { message: fixNoticeMessage(notice.reason), reportId: notice.reportId, fixReason: notice.reason };
  const dedupeKey = roundKey(FIX_NOTICE_DEDUPE_KEY, notice.reopenedAt);
  const owner = notice.followersOnly ? null : await createNotification(db, notice.projectId, notice.reportId, notice.reporterTokenHash, 'fixed', payload, {
    reviewable: true,
    dedupeKey,
  });
  await notifyFollowers(db, notice.projectId, notice.reportId, 'fixed', payload, {
    reviewable: true,
    dedupeKey,
    aboutFix: true,
  });
  if (owner?.failed.includes('in_app')) throw new Error('fixed notice: in-app write failed');
}
