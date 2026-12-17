/**
 * FILE: packages/server/supabase/functions/api/routes/reporter-own.ts
 * PURPOSE: Which reports and updates belong to the person asking on a
 *          /v1/reporter/* route. Two proofs exist: the device's reporter token
 *          and, when the app signs its users in with Mushi Mushi, a verified
 *          identity (X-Mushi-User-Token).
 *
 * A browser is shared: SDKs before the sign-out fix keep one token through a
 * sign-out, so the token alone does not say who is asking. The rule:
 *
 * - a report linked to the verified person asking is theirs, whichever device
 *   or token sent it;
 * - a report linked to another person is not, also with the right token;
 * - with no valid identity in the request, a token still opens a report nobody
 *   verified is linked to: an anonymous one, or one from an app that only names
 *   its users. A genuine identity token that just expired keeps its own person's
 *   reports on the same device, so a tab left open does not empty the list;
 * - an app without an identity secret cannot verify anyone, so there the token
 *   is the only proof. The person row is shared by the organization's apps, and
 *   another app may have verified them.
 */
import type { Context } from 'npm:hono@4';
import type { getServiceClient } from '../../_shared/db.ts';
import { MUSHI_USER_TOKEN_HEADER, recentlySignedSubject, verifyEndUserToken } from '../../_shared/end-user-identity.ts';

type Db = ReturnType<typeof getServiceClient>;
type DbErr = { message?: string } | null;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TOKEN_HASH_RE = /^[\w-]{16,128}$/;

export interface ReporterCaller {
  projectId: string;
  /** The stored key of the device's token. */
  tokenHash: string;
  /** The verified person (end_users.id), null without a valid identity token. */
  endUserId: string | null;
  /** The person a genuine token named until it expired (recentlySignedSubject). Only keeps what the device's token opens. */
  expiredSub: string | null;
}

export interface OwnedRow {
  id: string;
  reporter_token_hash: string | null;
  end_user_id: string | null;
}

export async function reporterCaller(db: Db, c: Context, projectId: string, tokenHash: string): Promise<ReporterCaller> {
  const raw = c.req.header(MUSHI_USER_TOKEN_HEADER);
  if (!raw) return { projectId, tokenHash, endUserId: null, expiredSub: null };
  const verified = await verifyEndUserToken(db as Parameters<typeof verifyEndUserToken>[0], projectId, raw).catch(() => null);
  const endUserId = verified && UUID_RE.test(verified.endUserId) ? verified.endUserId : null;
  const expiredSub = endUserId ? null : await recentlySignedSubject(db as Parameters<typeof verifyEndUserToken>[0], projectId, raw).catch(() => null);
  return { projectId, tokenHash, endUserId, expiredSub };
}

/** The rows that are the caller's own (rule above). */
export async function keepOwn<T extends OwnedRow>(db: Db, caller: ReporterCaller, rows: readonly T[]): Promise<{ own: T[]; error: DbErr }> {
  if (caller.endUserId) {
    return { own: rows.filter((r) => (r.end_user_id ? r.end_user_id === caller.endUserId : r.reporter_token_hash === caller.tokenHash)), error: null };
  }
  const byToken = rows.filter((r) => r.reporter_token_hash === caller.tokenHash);
  const people = [...new Set(byToken.map((r) => r.end_user_id).filter((id): id is string => Boolean(id)))];
  if (people.length === 0) return { own: byToken, error: null };
  const { data, error } = await db.from('end_users').select('id, external_user_id, jwt_verified_at').in('id', people);
  if (error) return { own: [], error };
  const others = new Set(
    ((data ?? []) as Array<{ id: string; external_user_id: string | null; jwt_verified_at: string | null }>)
      .filter((p) => p.jwt_verified_at && p.external_user_id !== caller.expiredSub)
      .map((p) => p.id),
  );
  if (others.size === 0) return { own: byToken, error: null };
  const settings = await db.from('project_settings').select('assistant_identity_secret_ref').eq('project_id', caller.projectId).maybeSingle();
  if (settings.error) return { own: [], error: settings.error };
  if (!(settings.data as { assistant_identity_secret_ref?: string | null } | null)?.assistant_identity_secret_ref) return { own: byToken, error: null };
  return { own: byToken.filter((r) => !r.end_user_id || !others.has(r.end_user_id)), error: null };
}

/** The PostgREST filter that finds the caller's candidate rows; keepOwn() decides. Null: filter on the token alone. */
export function ownReportsOrFilter(caller: Pick<ReporterCaller, 'tokenHash' | 'endUserId'>): string | null {
  if (!caller.endUserId || !UUID_RE.test(caller.endUserId) || !TOKEN_HASH_RE.test(caller.tokenHash)) return null;
  return `end_user_id.eq.${caller.endUserId},and(reporter_token_hash.eq.${caller.tokenHash},end_user_id.is.null)`;
}

/** One report, when it is the caller's. Its own `reporter_token_hash` is the key of its thread. */
export async function ownReport<T extends OwnedRow = OwnedRow>(
  db: Db,
  caller: ReporterCaller,
  projectId: string,
  reportId: string,
  columns = '',
): Promise<{ report: T | null; error: DbErr }> {
  const { data, error } = await db
    .from('reports')
    .select(`id, reporter_token_hash, end_user_id${columns ? `, ${columns}` : ''}`)
    .eq('id', reportId)
    .eq('project_id', projectId)
    .maybeSingle();
  if (error || !data) return { report: null, error };
  const { own, error: ownErr } = await keepOwn(db, caller, [data as unknown as T]);
  return { report: own[0] ?? null, error: ownErr };
}

export interface OwnNotification {
  id: string;
  report_id: string | null;
  reporter_token_hash: string;
  created_at: string;
}

/** Reports whose tokens are also the verified person's (their other devices, or before a sign-out). */
const OWN_TOKENS_MAX = 25;
/** More unread updates than one person has; the badge stops counting there. */
const NOTIFICATIONS_MAX = 500;

/**
 * The caller's sent updates, newest first. An update is addressed to a token,
 * so each one is checked against the report it is about. `ownId` is the
 * caller's own report: for a report they follow (theirs was grouped under it)
 * their own row, never the other reporter's id.
 */
export async function ownNotifications<T extends OwnNotification>(
  db: Db,
  caller: ReporterCaller,
  projectId: string,
  columns: string,
  opts: { includeRead?: boolean; since?: string | null; limit?: number } = {},
): Promise<{ rows: Array<T & { ownId: string | null }>; error: DbErr }> {
  const tokens = new Set([caller.tokenHash]);
  if (caller.endUserId) {
    const { data, error } = await db
      .from('reports')
      .select('reporter_token_hash')
      .eq('project_id', projectId)
      .eq('end_user_id', caller.endUserId)
      .order('created_at', { ascending: false })
      .limit(OWN_TOKENS_MAX);
    if (error) return { rows: [], error };
    for (const r of (data ?? []) as Array<{ reporter_token_hash: string | null }>) if (r.reporter_token_hash) tokens.add(r.reporter_token_hash);
  }
  let q = db
    .from('reporter_notifications')
    .select(`${columns}, reporter_token_hash`)
    .eq('project_id', projectId)
    .in('reporter_token_hash', [...tokens])
    .eq('status', 'sent')
    .order('created_at', { ascending: false })
    .limit(opts.limit ?? NOTIFICATIONS_MAX);
  if (!opts.includeRead) q = q.is('read_at', null);
  if (opts.since) q = q.gt('created_at', opts.since);
  const { data, error } = await q;
  if (error) return { rows: [], error };
  const rows = (data ?? []) as unknown as T[];
  const about = [...new Set(rows.map((n) => n.report_id).filter((id): id is string => Boolean(id)))];
  if (about.length === 0) return { rows: rows.filter((n) => n.reporter_token_hash === caller.tokenHash).map((n) => ({ ...n, ownId: null })), error: null };

  const { data: follows, error: followErr } = await db
    .from('reporter_report_follows')
    .select('report_id, source_report_id, reporter_token_hash')
    .eq('project_id', projectId)
    .in('reporter_token_hash', [...tokens]);
  // Without the follow map another reporter's report id would be shown as the caller's.
  if (followErr) return { rows: [], error: followErr };
  const followed = new Map(
    ((follows ?? []) as Array<{ report_id: string; source_report_id: string | null; reporter_token_hash: string }>)
      .filter((f) => f.source_report_id)
      .map((f) => [`${f.reporter_token_hash} ${f.report_id}`, f.source_report_id as string]),
  );
  const ownIdOf = (n: T) => (n.report_id ? followed.get(`${n.reporter_token_hash} ${n.report_id}`) ?? n.report_id : null);

  const ids = [...new Set(rows.map(ownIdOf).filter((id): id is string => Boolean(id)))];
  const mine = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data: reports, error: reportErr } = await db.from('reports').select('id, reporter_token_hash, end_user_id').in('id', ids.slice(i, i + 100));
    if (reportErr) return { rows: [], error: reportErr };
    const { own, error: ownErr } = await keepOwn(db, caller, (reports ?? []) as OwnedRow[]);
    if (ownErr) return { rows: [], error: ownErr };
    for (const r of own) mine.add(r.id);
  }
  return {
    rows: rows
      .map((n) => ({ ...n, ownId: ownIdOf(n) }))
      .filter((n) => (n.ownId ? mine.has(n.ownId) : n.reporter_token_hash === caller.tokenHash)),
    error: null,
  };
}
