/**
 * FILE: packages/server/supabase/functions/api/routes/reporter-inbox.ts
 * PURPOSE: "Your reports" for the SDK widget (Plan 018 §2.2, §2.3, §4.2).
 *
 * Routes (apiKeyAuth + reporter token):
 *   GET  /v1/reporter/reports              list with status inputs, unread, latest event
 *   GET  /v1/reporter/reports/:id          one report + its template-rendered timeline
 *   POST /v1/reporter/reports/:id/read     mark that report's updates read
 *   POST /v1/reporter/notifications/read-all
 *   GET  /v1/reporter/updates[?since=]     unread total + up to 3 latest (badge / toast)
 *
 * Unread counts are news only (`isReporterNews`): automatic acknowledgements never count. Each update
 * counts on one row (`rowOfUpdate`), so the rows add up to `unread_total`: SDKs do that sum themselves.
 *
 * Privacy rules (Plan 018 §3):
 * - Never returns severity, category, branch / commit / agent, internal ids
 *   of the fix, or LLM text. One exception for PRs: `fix_url` (below).
 * - A report the reporter follows (theirs was grouped under or closed as a
 *   duplicate of it) is shown THROUGH their own row: the canonical report's
 *   status and version overlay the reporter's own title and text. Another
 *   reporter's words are never returned.
 * - Only `status = 'sent'` notifications count: held Outbox rows are invisible.
 * - `GET /v1/reporter/updates` keeps a stable URL when called without `since`,
 *   so the browser's preflight cache (Access-Control-Max-Age) keeps working.
 * - A report Mushi Mushi confirmed from an acceptance check or a quiet signal
 *   (status `verified`, resolution.kind acceptance / signal) reads `fixed` until
 *   the reporter confirms it themselves (reporterFacingStatus, ADR 0139).
 * - `fix_rollout` on a fixed row says where its merged fix is ('checking' =
 *   merged, not seen in the app yet), so the widget reads "Fix merged ·
 *   checking it's live" instead of "Fixed" (ADR 0131 N4). One extra read of
 *   fix_attempts per list.
 * - `fix_url` on a fixed row is the link to the change that fixed it (plan A2,
 *   §I.5): the fix's own PR when it merged, else the PR it shipped through.
 *   Off unless the project turned on `project_settings.reporter_fix_link`
 *   (default off): the PR page shows report summaries, other reporters'
 *   included for a combined fix, and nothing records whether the repo is
 *   public. Only a plain https://github.com/<owner>/<repo>/pull/<n> URL in one
 *   of the project's connected repos (reporterFixUrl); no branch, commit or id
 *   is returned. Up to two small reads (project_settings, project_repos) per list.
 */

import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { apiKeyAuth } from '../../_shared/auth.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { wordsForReporter } from '../../_shared/report-limits.ts';
import { groupPeople } from '../../_shared/report-groups.ts';
import { signStoredObject } from '../../_shared/report-objects.ts';
import {
  buildReporterTimeline,
  groupBucket,
  commentWords,
  isReporterNews,
  reporterEventPreview,
  reporterPagePath,
  reporterTitle,
  reporterTitleByAi,
  timelineKindForNotification,
  type ReporterNotificationRow,
} from '../../_shared/reporter-copy.ts';
import { parseUuidParam, dbError, jsonError } from '../shared.ts';
import type { ReporterAuth } from './reporter-auth.ts';
import { keepOwn, ownNotifications, ownReportsOrFilter, reporterCaller, TOKEN_HASH_RE, type OwnedRow, type OwnNotification, type ReporterCaller } from './reporter-own.ts';
import { fixRollout, githubRepoKeys, markedFixed, phoneRollout, reporterFacingStatus, reporterFixUrl, type FixLinkAttempt, type FixRollout } from '../../_shared/reporter-fix-notice.ts';

type Db = ReturnType<typeof getServiceClient>;

const inboxLog = log.child('reporter-inbox');

const REPORT_COLUMNS =
  'id, project_id, status, title, summary, description, user_category, app_version, environment, screenshot_path, ' +
  'report_group_id, closed_reason, fixed_in_version, awaiting_reporter_at, created_at, last_admin_reply_at, ' +
  'last_reporter_reply_at, parent_report_id, verified_at, reopened_at, regression_count, custom_metadata, ' +
  'reporter_token_hash, end_user_id';

const CLOSED_STATUSES = new Set(['fixed', 'resolved', 'verified', 'dismissed']);
const LIST_LIMIT = 25;
const SCREENSHOT_TTL_SECONDS = 600;

interface ReportRow extends OwnedRow {
  project_id: string;
  status: string;
  title: string | null;
  summary: string | null;
  description: string | null;
  user_category: string | null;
  app_version: string | null;
  environment: unknown;
  screenshot_path: string | null;
  report_group_id: string | null;
  closed_reason: string | null;
  fixed_in_version: string | null;
  awaiting_reporter_at: string | null;
  created_at: string;
  last_admin_reply_at: string | null;
  last_reporter_reply_at: string | null;
  parent_report_id: string | null;
  verified_at: string | null;
  reopened_at: string | null;
  regression_count: number | null;
  /** Read only for `resolution.kind` (reporterFacingStatus); never returned to the widget. */
  custom_metadata?: unknown;
}

interface InboxEntry {
  own: ReportRow;
  /** The canonical report this one follows, when it was grouped / closed as a duplicate. */
  canonical: ReportRow | null;
}

/** The reporter's own reports plus, per row, the canonical report it follows. */
async function loadInbox(
  db: Db,
  projectId: string,
  caller: ReporterCaller,
  opts: { reportId?: string } = {},
): Promise<{ entries: InboxEntry[]; error: { message?: string } | null }> {
  const either = ownReportsOrFilter(caller);
  let q = db
    .from('reports')
    .select(REPORT_COLUMNS)
    .eq('project_id', projectId);
  q = either ? q.or(either) : q.eq('reporter_token_hash', caller.tokenHash);
  q = q
    .order('created_at', { ascending: false })
    .limit(opts.reportId ? 1 : LIST_LIMIT);
  if (opts.reportId) q = q.eq('id', opts.reportId);
  const { data: ownRows, error } = await q;
  if (error) return { entries: [], error };
  const kept = await keepOwn(db, caller, (ownRows ?? []) as unknown as ReportRow[]);
  if (kept.error) return { entries: [], error: kept.error };
  // closed_reason 'spam' hides the report from its reporter entirely.
  const own = kept.own.filter((r) => r.closed_reason !== 'spam');
  if (own.length === 0) return { entries: [], error: null };

  const { data: follows, error: followErr } = await db
    .from('reporter_report_follows')
    .select('report_id, source_report_id')
    .eq('project_id', projectId)
    .in('source_report_id', own.map((r) => r.id));
  if (followErr) return { entries: [], error: followErr };

  const canonicalBySource = new Map<string, string>();
  for (const f of (follows ?? []) as Array<{ report_id: string; source_report_id: string | null }>) {
    if (f.source_report_id) canonicalBySource.set(f.source_report_id, f.report_id);
  }
  const canonicalIds = [...new Set(canonicalBySource.values())];
  const canonicalById = new Map<string, ReportRow>();
  if (canonicalIds.length > 0) {
    const { data: canonRows, error: canonErr } = await db
      .from('reports')
      .select(REPORT_COLUMNS)
      .eq('project_id', projectId)
      .in('id', canonicalIds);
    if (canonErr) return { entries: [], error: canonErr };
    for (const r of (canonRows ?? []) as unknown as ReportRow[]) canonicalById.set(r.id, r);
  }

  return {
    entries: own.map((r) => {
      const cid = canonicalBySource.get(r.id);
      return { own: r, canonical: cid ? canonicalById.get(cid) ?? null : null };
    }),
    error: null,
  };
}

/** Every report id whose notifications belong on this own row (itself + followed canonical). */
function notificationReportIds(entry: InboxEntry): string[] {
  return entry.canonical ? [entry.own.id, entry.canonical.id] : [entry.own.id];
}

type InboxNotification = ReporterNotificationRow & { reporter_token_hash?: string | null };

/**
 * The own row an update counts on: the report that follows the one it is about from the same device, else
 * the report itself. The rule of `ownNotifications` (the feed), and the row whose opening marks it read.
 */
function rowOfUpdate(entries: InboxEntry[], n: InboxNotification): string | null {
  const follower = entries.find((e) => e.canonical?.id === n.report_id && e.own.reporter_token_hash === n.reporter_token_hash);
  return (follower ?? entries.find((e) => e.own.id === n.report_id))?.own.id ?? null;
}

/** The tokens the caller's own reports were sent with: the keys their updates are addressed to. */
function threadKeys(entries: InboxEntry[]): string[] {
  return [...new Set(entries.map((e) => e.own.reporter_token_hash).filter((t): t is string => Boolean(t)))];
}

async function loadNotifications(
  db: Db,
  projectId: string,
  entries: InboxEntry[],
  limit = 200,
): Promise<{ rows: InboxNotification[]; error: { message?: string } | null }> {
  if (entries.length === 0) return { rows: [], error: null };
  const { data, error } = await db
    .from('reporter_notifications')
    .select('id, report_id, notification_type, payload, read_at, created_at, body_override, reporter_token_hash')
    .eq('project_id', projectId)
    .in('reporter_token_hash', threadKeys(entries))
    .eq('status', 'sent')
    .in('report_id', entries.flatMap(notificationReportIds))
    .order('created_at', { ascending: false })
    .limit(limit);
  return { rows: (data ?? []) as InboxNotification[], error };
}

async function groupSizes(db: Db, groupIds: string[]): Promise<Map<string, number>> {
  const { people, error } = await groupPeople(db, groupIds);
  if (error) inboxLog.warn('group_sizes_failed', { error });
  return people;
}

const FIXED_STATUSES = new Set(['fixed', 'resolved']);

/** Where a fixed report's fix is, and the link to the change that fixed it. */
interface FixState {
  rollout: FixRollout | null;
  fixUrl: string | null;
}

type ShippedAttempt = FixLinkAttempt & { report_id: string; live_at: string | null };

/**
 * The repos a fix link may point into, as `owner/repo`: the project's connected
 * GitHub repos, and none unless the project turned the link on
 * (`reporter_fix_link`, default off). A read error gives an empty set: no link,
 * never a wrong one.
 */
async function fixLinkRepoKeys(db: Db, projectId: string): Promise<Set<string>> {
  const settings = await db
    .from('project_settings')
    .select('github_repo_url, reporter_fix_link')
    .eq('project_id', projectId)
    .maybeSingle();
  if (settings.error) {
    inboxLog.warn('fix_link_settings_read_failed', { error: errorForLog(settings.error) });
    return new Set();
  }
  const row = settings.data as { github_repo_url?: string | null; reporter_fix_link?: boolean | null } | null;
  if (row?.reporter_fix_link !== true) return new Set();
  const repos = await db.from('project_repos').select('repo_url').eq('project_id', projectId).limit(50);
  if (repos.error) {
    inboxLog.warn('fix_link_repos_read_failed', { error: errorForLog(repos.error) });
    return new Set();
  }
  return githubRepoKeys([
    ...((repos.data ?? []) as Array<{ repo_url: string | null }>).map((r) => r.repo_url),
    row.github_repo_url,
  ]);
}

/**
 * Where each fixed report's merged fix is, from its shipped attempts (a combined
 * fix's children carry the lead's live_at), and the PR that fixed it. A read
 * error leaves every row null: the widget then shows its old "Fixed" wording,
 * never a wrong "live", and no link.
 */
async function fixRollouts(db: Db, projectId: string, entries: InboxEntry[], notifications: ReporterNotificationRow[]): Promise<Map<string, FixState>> {
  const out = new Map<string, FixState>();
  const ids = [...new Set(entries.map((e) => e.canonical ?? e.own).filter((r) => FIXED_STATUSES.has(reporterFacingStatus(r))).map((r) => r.id))];
  if (ids.length === 0) return out;
  const [{ data, error }, repos] = await Promise.all([
    db
      .from('fix_attempts')
      .select('report_id, shipped_at, live_at, pr_url, pr_state, merged_at, merged_via_pr_url')
      .in('report_id', ids)
      .not('shipped_at', 'is', null),
    fixLinkRepoKeys(db, projectId),
  ]);
  if (error) {
    inboxLog.warn('fix_rollout_read_failed', { error: errorForLog(error) });
    return out;
  }
  const byReport = new Map<string, ShippedAttempt[]>();
  for (const a of (data ?? []) as ShippedAttempt[]) {
    const list = byReport.get(a.report_id) ?? [];
    list.push(a);
    byReport.set(a.report_id, list);
  }
  const now = new Date();
  for (const id of ids) {
    const attempts = byReport.get(id) ?? [];
    const entry = entries.find((e) => (e.canonical ?? e.own).id === id)!;
    const told = new Set(notificationReportIds(entry));
    // Whether it is in the app is a question for the reporter's own phone, not the followed report's.
    const sent = notifications.filter((n) => n.report_id && told.has(n.report_id));
    const phone = phoneRollout(entry.own.environment, sent);
    out.set(id, { rollout: fixRollout(attempts, now, phone, markedFixed(sent)), fixUrl: reporterFixUrl(attempts, repos) });
  }
  return out;
}

/** Shape one row for the SDK. `status` is the effective status (canonical when followed). */
async function shapeRow(
  entry: InboxEntry,
  entries: InboxEntry[],
  notifications: InboxNotification[],
  sizes: Map<string, number>,
  projectId: string,
  rollouts: Map<string, FixState>,
  db: Db,
): Promise<Record<string, unknown>> {
  const { own, canonical } = entry;
  const effective = canonical ?? own;
  const ids = new Set(notificationReportIds(entry));
  const mine = notifications.filter((n) => n.report_id && ids.has(n.report_id));
  const unread = mine.filter((n) => !n.read_at && isReporterNews(n) && rowOfUpdate(entries, n) === own.id).length;
  // Latest event a reporter would care about (skip points-only rows).
  const latest = mine.find((n) => timelineKindForNotification(n.notification_type) || isAnswer(n));
  const groupId = effective.report_group_id;
  return {
    id: own.id,
    // An acceptance check or a quiet signal confirmed it, not the reporter: to them it is fixed,
    // waiting for their answer (ADR 0139), never "You confirmed the fix".
    status: reporterFacingStatus(effective),
    title: reporterTitle(own),
    // True when the title is the classifier's words: the widget marks it (EU AI Act Art. 50(2)).
    title_ai_generated: reporterTitleByAi(own),
    // Kept for SDKs up to 1.28, which title rows from these.
    summary: own.summary,
    description: wordsForReporter(own.description, own.environment),
    user_category: own.user_category,
    page: reporterPagePath(own.environment),
    app_version: own.app_version,
    screenshot_thumb_url: await signStoredObject(db, projectId, own.screenshot_path, SCREENSHOT_TTL_SECONDS),
    group_bucket: groupBucket(groupId ? sizes.get(groupId) : 0),
    closed_reason: canonical ? canonical.closed_reason : own.closed_reason,
    fixed_in_version: effective.fixed_in_version,
    fix_rollout: rollouts.get(effective.id)?.rollout ?? null,
    // Link to the change that fixed it (§I.5); a followed report shows the canonical report's fix.
    fix_url: rollouts.get(effective.id)?.fixUrl ?? null,
    awaiting_reporter: Boolean(own.awaiting_reporter_at),
    followed: Boolean(canonical),
    created_at: own.created_at,
    last_admin_reply_at: own.last_admin_reply_at,
    last_reporter_reply_at: own.last_reporter_reply_at,
    parent_report_id: own.parent_report_id,
    verified_at: own.verified_at,
    reopened_at: own.reopened_at,
    regression_count: own.regression_count ?? 0,
    last_event_at: latest?.created_at ?? own.created_at,
    last_event_preview: latest ? reporterEventPreview(latest) : null,
    unread_count: unread,
  };
}

/** Written by a person: a reply, or a question to the reporter. */
const isAnswer = (n: { notification_type: string }): boolean =>
  n.notification_type === 'comment_reply' || n.notification_type === 'info_requested';

/** What the notice shows first: a person's answer, then a question only the reporter can answer. */
const noticeRank = (n: { notification_type: string }): number =>
  isAnswer(n) ? 2 : ['fixed', 'released'].includes(timelineKindForNotification(n.notification_type) ?? '') ? 1 : 0;

function authFailure(c: Context, auth: Extract<ReporterAuth, { ok: false }>): Response {
  return c.json({ ok: false, error: { code: auth.code, message: auth.message } }, auth.status as 400 | 401);
}

export function registerReporterInboxRoutes(
  app: Hono<{ Variables: Variables }>,
  resolveReporterTokenHash: (c: Context, projectId: string) => Promise<ReporterAuth>,
): void {
  app.get('/v1/reporter/reports', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok) return authFailure(c, auth);
    const onlyOpen = c.req.query('status') === 'open';

    const db = getServiceClient();
    const caller = await reporterCaller(db, c, projectId, auth.tokenHash);
    const { entries, error } = await loadInbox(db, projectId, caller);
    if (error) return dbError(c, error);

    const { rows: notifications, error: notifErr } = await loadNotifications(db, projectId, entries);
    if (notifErr) return dbError(c, notifErr);

    const groupIds = [...new Set(entries.map((e) => (e.canonical ?? e.own).report_group_id).filter((g): g is string => Boolean(g)))];
    const [sizes, rollouts] = await Promise.all([groupSizes(db, groupIds), fixRollouts(db, projectId, entries, notifications)]);

    let reports = await Promise.all(entries.map((e) => shapeRow(e, entries, notifications, sizes, projectId, rollouts, db)));
    if (onlyOpen) reports = reports.filter((r) => !CLOSED_STATUSES.has(r.status as string));
    // Unread first, then most recent activity.
    reports.sort((a, b) => {
      const ua = (a.unread_count as number) > 0 ? 1 : 0;
      const ub = (b.unread_count as number) > 0 ? 1 : 0;
      if (ua !== ub) return ub - ua;
      return Date.parse(b.last_event_at as string) - Date.parse(a.last_event_at as string);
    });

    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, data: { reports } });
  });

  app.get('/v1/reporter/reports/:id', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const idParam = parseUuidParam(c);
    if (!idParam.ok) return idParam.error;
    const reportId = idParam.value;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok) return authFailure(c, auth);

    const db = getServiceClient();
    const caller = await reporterCaller(db, c, projectId, auth.tokenHash);
    const { entries, error } = await loadInbox(db, projectId, caller, { reportId });
    if (error) return dbError(c, error);
    const entry = entries[0];
    if (!entry) return jsonError(c, 'NOT_FOUND', 'Report not found', 404);

    const { rows: notifications, error: notifErr } = await loadNotifications(db, projectId, [entry]);
    if (notifErr) return dbError(c, notifErr);

    // Only the reporter's own thread: developer replies visible to them and
    // their own messages. Comments on a followed canonical report belong to
    // another reporter's conversation and are never included.
    const threadKey = entry.own.reporter_token_hash ?? '';
    const { data: comments, error: commentErr } = await db
      .from('report_comments')
      .select('id, author_kind, body, created_at')
      .eq('report_id', entry.own.id)
      .or(`visible_to_reporter.eq.true${TOKEN_HASH_RE.test(threadKey) ? `,reporter_token_hash.eq.${threadKey}` : ''}`)
      .order('created_at', { ascending: true });
    if (commentErr) return dbError(c, commentErr);

    const sizes = await groupSizes(
      db,
      [(entry.canonical ?? entry.own).report_group_id].filter((g): g is string => Boolean(g)),
    );
    const report = await shapeRow(entry, [entry], notifications, sizes, projectId, await fixRollouts(db, projectId, [entry], notifications), db);
    const timeline = buildReporterTimeline({
      reportCreatedAt: entry.own.created_at,
      notifications: [...notifications].reverse(),
      comments: ((comments ?? []) as Array<{ id: number; author_kind: string; body: string; created_at: string }>)
        .map((row) => ({ ...row, body: commentWords(row.body, entry.own.environment) })),
    });
    const status = report.status as string;

    c.header('Cache-Control', 'no-store');
    return c.json({
      ok: true,
      // A fix not seen in the app yet can not be confirmed by the reporter.
      data: { report, timeline, can_verify: (status === 'fixed' || status === 'resolved') && report.fix_rollout !== 'checking' },
    });
  });

  app.post('/v1/reporter/reports/:id/read', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const idParam = parseUuidParam(c);
    if (!idParam.ok) return idParam.error;
    const reportId = idParam.value;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok) return authFailure(c, auth);

    const db = getServiceClient();
    const caller = await reporterCaller(db, c, projectId, auth.tokenHash);
    const { entries, error } = await loadInbox(db, projectId, caller, { reportId });
    if (error) return dbError(c, error);
    const entry = entries[0];
    if (!entry) return jsonError(c, 'NOT_FOUND', 'Report not found', 404);

    const { error: updErr, count } = await db
      .from('reporter_notifications')
      .update({ read_at: new Date().toISOString() }, { count: 'exact' })
      .eq('project_id', projectId)
      .in('reporter_token_hash', threadKeys([entry]))
      .eq('status', 'sent')
      .is('read_at', null)
      .in('report_id', notificationReportIds(entry));
    if (updErr) return dbError(c, updErr);

    const unread = await ownNotifications<OwnNotification & { notification_type: string; payload: Record<string, unknown> | null }>(db, caller, projectId, 'id, report_id, notification_type, payload, created_at');
    if (unread.error) inboxLog.error('unread_total_failed', { error: errorForLog(unread.error) });

    return c.json({
      ok: true,
      data: { marked_read: count ?? 0, unread_total: unread.error ? null : unread.rows.filter(isReporterNews).length },
    });
  });

  app.post('/v1/reporter/notifications/read-all', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok) return authFailure(c, auth);

    const db = getServiceClient();
    const unread = await ownNotifications(db, await reporterCaller(db, c, projectId, auth.tokenHash), projectId, 'id, report_id, created_at');
    if (unread.error) return dbError(c, unread.error);
    let marked = 0;
    for (let i = 0; i < unread.rows.length; i += 100) {
      const { error, count } = await db
        .from('reporter_notifications')
        .update({ read_at: new Date().toISOString() }, { count: 'exact' })
        .in('id', unread.rows.slice(i, i + 100).map((n) => n.id))
        .is('read_at', null);
      if (error) return dbError(c, error);
      marked += count ?? 0;
    }
    return c.json({ ok: true, data: { marked_read: marked, unread_total: 0 } });
  });

  app.get('/v1/reporter/updates', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok) return authFailure(c, auth);

    const sinceParam = c.req.query('since');
    const since = sinceParam && !Number.isNaN(Date.parse(sinceParam)) ? new Date(sinceParam).toISOString() : null;

    const db = getServiceClient();
    const { rows: all, error } = await ownNotifications<ReporterNotificationRow & OwnNotification>(
      db,
      await reporterCaller(db, c, projectId, auth.tokenHash),
      projectId,
      'id, report_id, notification_type, payload, read_at, created_at, body_override',
    );
    if (error) return dbError(c, error);
    const unread = all.filter(isReporterNews);
    const rows = since ? unread.filter((n) => Date.parse(n.created_at) > Date.parse(since)) : unread;

    const latest = rows
      .filter((n) => timelineKindForNotification(n.notification_type) || isAnswer(n))
      // A person's answer first, then "does the fix work?": three newer status changes must not push them out of the notice.
      .sort((a, b) => noticeRank(b) - noticeRank(a))
      .slice(0, 3)
      .map((n) => ({
        // A followed report is shown under the reporter's own id, never the other reporter's.
        report_id: n.ownId,
        kind:
          n.notification_type === 'comment_reply'
            ? 'comment'
            : n.notification_type === 'info_requested'
              ? 'info_requested'
              : timelineKindForNotification(n.notification_type),
        preview: reporterEventPreview(n),
        at: n.created_at,
      }));

    c.header('Cache-Control', 'no-store');
    return c.json({
      ok: true,
      data: { unread_total: unread.length, latest, server_time: new Date().toISOString() },
    });
  });
}
