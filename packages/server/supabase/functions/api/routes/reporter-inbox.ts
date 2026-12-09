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
import { getStorageAdapter } from '../../_shared/storage.ts';
import {
  buildReporterTimeline,
  groupBucket,
  reporterEventPreview,
  reporterPagePath,
  reporterTitle,
  reporterTitleByAi,
  timelineKindForNotification,
  type ReporterNotificationRow,
} from '../../_shared/reporter-copy.ts';
import { dbError, jsonError } from '../shared.ts';
import type { ReporterAuth } from './reporter-auth.ts';
import { MUSHI_USER_TOKEN_HEADER, verifyEndUserToken } from '../../_shared/end-user-identity.ts';
import { fixRollout, githubRepoKeys, reporterFacingStatus, reporterFixUrl, type FixLinkAttempt, type FixRollout } from '../../_shared/reporter-fix-notice.ts';

type Db = ReturnType<typeof getServiceClient>;

const inboxLog = log.child('reporter-inbox');

const REPORT_COLUMNS =
  'id, project_id, status, title, summary, description, user_category, app_version, environment, screenshot_path, ' +
  'report_group_id, closed_reason, fixed_in_version, awaiting_reporter_at, created_at, last_admin_reply_at, ' +
  'last_reporter_reply_at, parent_report_id, verified_at, reopened_at, regression_count, custom_metadata';

const CLOSED_STATUSES = new Set(['fixed', 'resolved', 'verified', 'dismissed']);
const LIST_LIMIT = 25;
const SCREENSHOT_TTL_SECONDS = 600;

interface ReportRow {
  id: string;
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

/** Short-lived signed thumbnail for the reporter's own screenshot; null on any failure. */
async function signScreenshot(projectId: string, storagePath: string | null): Promise<string | null> {
  if (!storagePath) return null;
  const match = storagePath.match(/^storage:\/\/[^/]+\/[^/]+\/(.+)$/);
  if (!match) return null;
  try {
    const adapter = await getStorageAdapter(projectId);
    return await adapter.signedUrl(match[1], SCREENSHOT_TTL_SECONDS);
  } catch (err) {
    inboxLog.warn('screenshot_sign_failed', { err: String(err) });
    return null;
  }
}

/** The reporter's own reports plus, per row, the canonical report it follows. */
const TOKEN_HASH_RE = /^[\w-]{16,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The PostgREST filter for "this reporter's own reports": the device's token, or
 * (only with a signature-verified identity) the reports linked to that person.
 * A reinstall, a new device or a lost token used to empty "Your reports" for a
 * signed-in user (2026-11-16, yen-yen). An unverified `reporter_user_id` is never
 * matched: anyone holding the public SDK key could claim it. Null when the token
 * hash is not a hash (then the caller filters on the token alone).
 * @internal Exported for tests only.
 */
export function ownReportsOrFilter(tokenHash: string, endUserId: string | null): string | null {
  if (!endUserId || !UUID_RE.test(endUserId) || !TOKEN_HASH_RE.test(tokenHash)) return null;
  return `reporter_token_hash.eq.${tokenHash},end_user_id.eq.${endUserId}`;
}

/** The person behind a valid X-Mushi-User-Token for this project, else null. */
async function verifiedEndUserId(db: Db, c: Context, projectId: string): Promise<string | null> {
  const raw = c.req.header(MUSHI_USER_TOKEN_HEADER);
  if (!raw) return null;
  const verified = await verifyEndUserToken(db as Parameters<typeof verifyEndUserToken>[0], projectId, raw).catch(() => null);
  return verified?.endUserId ?? null;
}

async function loadInbox(
  db: Db,
  projectId: string,
  tokenHash: string,
  opts: { reportId?: string; endUserId?: string | null } = {},
): Promise<{ entries: InboxEntry[]; error: { message?: string } | null }> {
  const either = ownReportsOrFilter(tokenHash, opts.endUserId ?? null);
  let q = db
    .from('reports')
    .select(REPORT_COLUMNS)
    .eq('project_id', projectId);
  q = either ? q.or(either) : q.eq('reporter_token_hash', tokenHash);
  q = q
    .order('created_at', { ascending: false })
    .limit(opts.reportId ? 1 : LIST_LIMIT);
  if (opts.reportId) q = q.eq('id', opts.reportId);
  const { data: ownRows, error } = await q;
  if (error) return { entries: [], error };
  // closed_reason 'spam' hides the report from its reporter entirely.
  const own = ((ownRows ?? []) as unknown as ReportRow[]).filter((r) => r.closed_reason !== 'spam');
  if (own.length === 0) return { entries: [], error: null };

  const { data: follows, error: followErr } = await db
    .from('reporter_report_follows')
    .select('report_id, source_report_id')
    .eq('project_id', projectId)
    .eq('reporter_token_hash', tokenHash)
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

async function loadNotifications(
  db: Db,
  projectId: string,
  tokenHash: string,
  reportIds: string[],
  limit = 200,
): Promise<{ rows: ReporterNotificationRow[]; error: { message?: string } | null }> {
  if (reportIds.length === 0) return { rows: [], error: null };
  const { data, error } = await db
    .from('reporter_notifications')
    .select('id, report_id, notification_type, payload, read_at, created_at, body_override')
    .eq('project_id', projectId)
    .eq('reporter_token_hash', tokenHash)
    .eq('status', 'sent')
    .in('report_id', reportIds)
    .order('created_at', { ascending: false })
    .limit(limit);
  return { rows: (data ?? []) as ReporterNotificationRow[], error };
}

async function groupSizes(db: Db, groupIds: string[]): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  if (groupIds.length === 0) return sizes;
  const { data, error } = await db.from('report_groups').select('id, report_count').in('id', groupIds);
  if (error) inboxLog.warn('group_sizes_failed', { error: error.message });
  for (const g of (data ?? []) as Array<{ id: string; report_count: number }>) sizes.set(g.id, g.report_count);
  return sizes;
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
    inboxLog.warn('fix_link_settings_read_failed', { error: settings.error.message });
    return new Set();
  }
  const row = settings.data as { github_repo_url?: string | null; reporter_fix_link?: boolean | null } | null;
  if (row?.reporter_fix_link !== true) return new Set();
  const repos = await db.from('project_repos').select('repo_url').eq('project_id', projectId).limit(50);
  if (repos.error) {
    inboxLog.warn('fix_link_repos_read_failed', { error: repos.error.message });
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
async function fixRollouts(db: Db, projectId: string, entries: InboxEntry[]): Promise<Map<string, FixState>> {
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
    inboxLog.warn('fix_rollout_read_failed', { error: error.message });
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
    out.set(id, { rollout: fixRollout(attempts, now), fixUrl: reporterFixUrl(attempts, repos) });
  }
  return out;
}

/** Shape one row for the SDK. `status` is the effective status (canonical when followed). */
async function shapeRow(
  entry: InboxEntry,
  notifications: ReporterNotificationRow[],
  sizes: Map<string, number>,
  projectId: string,
  rollouts: Map<string, FixState>,
): Promise<Record<string, unknown>> {
  const { own, canonical } = entry;
  const effective = canonical ?? own;
  const ids = new Set(notificationReportIds(entry));
  const mine = notifications.filter((n) => n.report_id && ids.has(n.report_id));
  const unread = mine.filter((n) => !n.read_at).length;
  // Latest event a reporter would care about (skip points-only rows).
  const latest = mine.find((n) => timelineKindForNotification(n.notification_type) || n.notification_type === 'comment_reply' || n.notification_type === 'info_requested');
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
    description: own.description,
    user_category: own.user_category,
    page: reporterPagePath(own.environment),
    app_version: own.app_version,
    screenshot_thumb_url: await signScreenshot(projectId, own.screenshot_path),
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

function authFailure(c: Context, auth: Extract<ReporterAuth, { ok: false }>): Response {
  return c.json({ ok: false, error: { code: auth.code, message: auth.message } }, auth.status as 400 | 401);
}

async function unreadTotal(db: Db, projectId: string, tokenHash: string): Promise<number | null> {
  const { count, error } = await db
    .from('reporter_notifications')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .eq('reporter_token_hash', tokenHash)
    .eq('status', 'sent')
    .is('read_at', null);
  if (error) {
    inboxLog.error('unread_total_failed', { error: error.message });
    return null;
  }
  return count ?? 0;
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
    const { entries, error } = await loadInbox(db, projectId, auth.tokenHash, { endUserId: await verifiedEndUserId(db, c, projectId) });
    if (error) return dbError(c, error);

    const { rows: notifications, error: notifErr } = await loadNotifications(
      db,
      projectId,
      auth.tokenHash,
      entries.flatMap(notificationReportIds),
    );
    if (notifErr) return dbError(c, notifErr);

    const groupIds = [...new Set(entries.map((e) => (e.canonical ?? e.own).report_group_id).filter((g): g is string => Boolean(g)))];
    const [sizes, rollouts] = await Promise.all([groupSizes(db, groupIds), fixRollouts(db, projectId, entries)]);

    let reports = await Promise.all(entries.map((e) => shapeRow(e, notifications, sizes, projectId, rollouts)));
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
    const reportId = c.req.param('id')!;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok) return authFailure(c, auth);

    const db = getServiceClient();
    const { entries, error } = await loadInbox(db, projectId, auth.tokenHash, { reportId, endUserId: await verifiedEndUserId(db, c, projectId) });
    if (error) return dbError(c, error);
    const entry = entries[0];
    if (!entry) return jsonError(c, 'NOT_FOUND', 'Report not found', 404);

    const { rows: notifications, error: notifErr } = await loadNotifications(
      db,
      projectId,
      auth.tokenHash,
      notificationReportIds(entry),
    );
    if (notifErr) return dbError(c, notifErr);

    // Only the reporter's own thread: developer replies visible to them and
    // their own messages. Comments on a followed canonical report belong to
    // another reporter's conversation and are never included.
    const { data: comments, error: commentErr } = await db
      .from('report_comments')
      .select('id, author_kind, body, created_at')
      .eq('report_id', entry.own.id)
      .or(`visible_to_reporter.eq.true,reporter_token_hash.eq.${auth.tokenHash}`)
      .order('created_at', { ascending: true });
    if (commentErr) return dbError(c, commentErr);

    const sizes = await groupSizes(
      db,
      [(entry.canonical ?? entry.own).report_group_id].filter((g): g is string => Boolean(g)),
    );
    const report = await shapeRow(entry, notifications, sizes, projectId, await fixRollouts(db, projectId, [entry]));
    const timeline = buildReporterTimeline({
      reportCreatedAt: entry.own.created_at,
      notifications: [...notifications].reverse(),
      comments: (comments ?? []) as Array<{ id: number; author_kind: string; body: string; created_at: string }>,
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
    const reportId = c.req.param('id')!;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok) return authFailure(c, auth);

    const db = getServiceClient();
    const { entries, error } = await loadInbox(db, projectId, auth.tokenHash, { reportId, endUserId: await verifiedEndUserId(db, c, projectId) });
    if (error) return dbError(c, error);
    const entry = entries[0];
    if (!entry) return jsonError(c, 'NOT_FOUND', 'Report not found', 404);

    const { error: updErr, count } = await db
      .from('reporter_notifications')
      .update({ read_at: new Date().toISOString() }, { count: 'exact' })
      .eq('project_id', projectId)
      .eq('reporter_token_hash', auth.tokenHash)
      .eq('status', 'sent')
      .is('read_at', null)
      .in('report_id', notificationReportIds(entry));
    if (updErr) return dbError(c, updErr);

    return c.json({
      ok: true,
      data: { marked_read: count ?? 0, unread_total: await unreadTotal(db, projectId, auth.tokenHash) },
    });
  });

  app.post('/v1/reporter/notifications/read-all', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok) return authFailure(c, auth);

    const db = getServiceClient();
    const { error, count } = await db
      .from('reporter_notifications')
      .update({ read_at: new Date().toISOString() }, { count: 'exact' })
      .eq('project_id', projectId)
      .eq('reporter_token_hash', auth.tokenHash)
      .eq('status', 'sent')
      .is('read_at', null);
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { marked_read: count ?? 0, unread_total: 0 } });
  });

  app.get('/v1/reporter/updates', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok) return authFailure(c, auth);

    const sinceParam = c.req.query('since');
    const since = sinceParam && !Number.isNaN(Date.parse(sinceParam)) ? new Date(sinceParam).toISOString() : null;

    const db = getServiceClient();
    let q = db
      .from('reporter_notifications')
      .select('id, report_id, notification_type, payload, read_at, created_at, body_override')
      .eq('project_id', projectId)
      .eq('reporter_token_hash', auth.tokenHash)
      .eq('status', 'sent')
      .is('read_at', null)
      .order('created_at', { ascending: false })
      .limit(20);
    if (since) q = q.gt('created_at', since);
    const { data, error } = await q;
    if (error) return dbError(c, error);

    const total = await unreadTotal(db, projectId, auth.tokenHash);
    if (total === null) return jsonError(c, 'DB_ERROR', 'Could not count unread updates', 500);

    // Followed canonical reports surface under the reporter's own report id.
    const rows = (data ?? []) as ReporterNotificationRow[];
    const { data: follows, error: followErr } = await db
      .from('reporter_report_follows')
      .select('report_id, source_report_id')
      .eq('project_id', projectId)
      .eq('reporter_token_hash', auth.tokenHash);
    // Without the follow map a canonical report's id would leak out as
    // report_id — another reporter's report, which 404s for this one.
    if (followErr) return dbError(c, followErr);
    const ownByCanonical = new Map<string, string>();
    for (const f of (follows ?? []) as Array<{ report_id: string; source_report_id: string | null }>) {
      if (f.source_report_id) ownByCanonical.set(f.report_id, f.source_report_id);
    }

    const latest = rows
      .filter((n) => timelineKindForNotification(n.notification_type) || n.notification_type === 'comment_reply' || n.notification_type === 'info_requested')
      .slice(0, 3)
      .map((n) => ({
        report_id: ownByCanonical.get(n.report_id ?? '') ?? n.report_id,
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
      data: { unread_total: total, latest, server_time: new Date().toISOString() },
    });
  });
}
