/**
 * FILE: packages/server/supabase/functions/api/routes/sessions.ts
 * PURPOSE: POST /v1/sdk/session — ingest lightweight SDK session-lifecycle
 *          events (session_start, heartbeat, page_view, session_end).
 *
 * Auth:   Public SDK API key (same as /v1/sdk/discovery). Sets `projectId`.
 * Safety: Strict Zod validation, per-(project, session_id) upsert/update writes.
 *         The SDK sends its raw reporter token (a bearer credential for the
 *         end user's report threads) in `reporter_token_hash`; only the
 *         one-way reporter key is stored — the same key the report path
 *         stores — via _shared/reporter-token.ts. Until 2026-09-21 the raw
 *         token was stored verbatim. Rate-limit: per project and per client IP
 *         (ingest-budget.ts); one upsert per event.
 *
 * Automation: a session whose User-Agent names a headless browser, test
 * driver or crawler (_shared/automated-agent.ts) is stored with is_bot = true
 * and its page views are not recorded, so the activity RPCs can leave it out
 * of every count. Until 2026-09-21 a local Playwright run against a
 * production key made up 203 of one project's 212 weekly sessions.
 *
 * Identity: when the SDK forwards a signed X-Mushi-User-Token, the token is
 * verified (_shared/end-user-identity.ts) and end_user_id stored, which the
 * activity RPCs count as identified. Verifying reads Vault and upserts
 * end_users, so it runs at most once per session: on session_start, or on a
 * page_view whose session row has no end_user_id yet (identification can
 * arrive mid-session). Heartbeats and session_end never verify. An
 * unverified or failed token never blocks the write.
 *
 * Switch: with "Count visits" off for the app, or when that setting could not
 * be read, nothing is stored and nothing is looked up: no session, page view,
 * person row or rate-limit row (_shared/count-visits.ts).
 *
 * Rage clicks (review r3 P2-1, decision D26, lead on the owner's delegation):
 * `rage_clicks` is a count per session and nothing else (no element, text,
 * address or position). session_start sends 0 when the SDK counts them, so a
 * stored 0 is a measured zero and null is "this SDK did not count"; heartbeat
 * and session_end carry the running total, which overwrites the stored one.
 * Promise health N2 divides the total by the sessions that counted.
 *
 * Pages (2026-12-24): a full page load in the same tab keeps the session_id and sends session_start
 * again, counting from 1. That start is a page change like any other: its page is stored unless it is
 * the page the visit is on already (a reload). A retry carries the time of the first try, so it is
 * stored once (pageId). `page_view_count` is the first page plus the stored ones and never falls;
 * the number in the request is not used.
 *
 * Page vitals (2026-12-17): `lcp_ms`, `cls` and `inp_ms`, three numbers per session on heartbeat
 * and session_end, so N2 reads ordinary visits and not only people who filed a report. A value out
 * of range is dropped, never the event.
 */

import type { Hono } from 'npm:hono@4';
import { z } from 'npm:zod@3';
import type { Variables } from '../types.ts';
import { limitBody } from '../../_shared/body-limit.ts'
import { apiKeyAuth } from '../../_shared/auth.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { reporterKeyOrNull } from '../../_shared/reporter-token.ts';
import { isAutomatedUserAgent } from '../../_shared/automated-agent.ts';
import { MUSHI_USER_TOKEN_HEADER, verifyEndUserToken } from '../../_shared/end-user-identity.ts';
import { NOT_RECORDED, readCounting } from '../../_shared/count-visits.ts';
import { claimIngestBudget, clientIp } from './ingest-budget.ts';

/**
 * One request per session event: a tab sends session_start, a heartbeat a
 * minute and one page_view per navigation. The per-IP budget stops one host
 * spending the project's (the key is public).
 */
const SESSION_EVENTS_PER_MINUTE = 3000;
const SESSION_EVENTS_PER_IP_PER_MINUTE = 600;

// ─── Schema ──────────────────────────────────────────────────────────────────

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Most rage clicks one session can report (end_user_sessions.rage_clicks check). */
const MAX_RAGE_CLICKS = 10_000;
/** A page load or an answer to a tap past ten minutes, or a jump past 100, is not a measurement. */
const MAX_VITAL_MS = 600_000;
const MAX_CLS = 100;

type WriteResult = { error: { message: string } | null };

type SessionCounts = Partial<Record<'rage_clicks' | 'lcp_ms' | 'cls' | 'inp_ms', number>>;

/**
 * Run a session write with its counts, and once more without them when a column does not exist
 * yet (an API deployed before migration 20261216170500 or 20261218130000, or a self-host that has
 * not migrated): the session's own write must never be lost to a count.
 */
async function withCounts<T extends WriteResult>(
  counts: SessionCounts,
  write: (counts: SessionCounts) => PromiseLike<T>,
): Promise<T> {
  const res = await write(counts);
  const missing = Object.keys(counts).find((k) => res.error?.message.includes(k));
  if (missing) {
    log.warn('sessions: a count column is missing, wrote the session without it', { column: missing, err: errorForLog(res.error) });
    const { rage_clicks } = counts;
    // The vitals came later than the rage count: an older database may still take that one.
    return missing !== 'rage_clicks' && rage_clicks !== undefined ? withCounts({ rage_clicks }, write) : write({});
  }
  return res;
}

const sessionEventSchema = z.object({
  kind: z.enum(['session_start', 'session_heartbeat', 'session_end', 'page_view']),
  session_id: z.string().min(1).max(128),
  ts: z.string().datetime({ offset: true }).optional(),
  route: z.string().max(1024).optional().nullable(),
  referrer: z.string().max(1024).optional().nullable(),
  page_view_count: z.number().int().min(0).max(100_000).optional(),
  reporter_token_hash: z.string().max(128).optional().nullable(),
  // Not stored. The web SDK sends the identity token's raw `sub` here, so
  // anything that is not a SHA-256 hex digest becomes null instead of a 422
  // (which would drop the whole event) and can never be persisted by mistake.
  user_id_hash: z
    .string()
    .max(256)
    .optional()
    .nullable()
    .transform((v) => (v && SHA256_HEX.test(v) ? v : null)),
  user_agent: z.string().max(512).optional().nullable(),
  sdk_version: z.string().max(32).optional(),
  // A running total, never a delta; the column has the same bound.
  rage_clicks: z.number().int().min(0).max(MAX_RAGE_CLICKS).optional(),
  // end_user_sessions has the same bounds. A value out of range (a clock jump) is left out.
  lcp_ms: z.number().int().min(0).max(MAX_VITAL_MS).optional().catch(undefined),
  cls: z.number().min(0).max(MAX_CLS).optional().catch(undefined),
  inp_ms: z.number().int().min(0).max(MAX_VITAL_MS).optional().catch(undefined),
});

type SessionEvent = z.infer<typeof sessionEventSchema>;

type Db = ReturnType<typeof getServiceClient>;

type VisitPage = { project_id: string; session_id: string; route: string; ts: string };

/** The same page change always gets the same row id, so the primary key refuses a second copy of a retried request. */
async function pageId(page: VisitPage, sentAt: string): Promise<string> {
  const name = new TextEncoder().encode(JSON.stringify([page.project_id, page.session_id, page.route, sentAt]));
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', name)).slice(0, 16);
  // The layout of a name-based UUID (RFC 9562), as deterministicCursorAgentId does.
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Store a page the visit moved to, then count the visit's pages: the first one plus the stored ones.
 * `sentAt` is the time in the request, before a wrong clock is corrected: a retry repeats it.
 */
async function storePage(db: Db, page: VisitPage, sentAt: string): Promise<void> {
  const { error } = await db
    .from('session_page_views')
    .upsert({ id: await pageId(page, sentAt), ...page }, { onConflict: 'id', ignoreDuplicates: true });
  if (error) {
    log.warn('page_view insert failed', { err: errorForLog(error) });
    return;
  }
  const { count, error: countError } = await db
    .from('session_page_views')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', page.project_id)
    .eq('session_id', page.session_id);
  if (countError || count === null) {
    log.warn('page count read failed', { err: countError ? errorForLog(countError) : undefined, projectId: page.project_id });
    return;
  }
  // Two pages stored at the same moment may finish in either order: only ever raise it.
  const { error: writeError } = await db
    .from('end_user_sessions')
    .update({ page_view_count: count + 1 })
    .eq('project_id', page.project_id)
    .eq('session_id', page.session_id)
    .lt('page_view_count', count + 1);
  if (writeError) log.warn('page count write failed', { err: errorForLog(writeError), projectId: page.project_id });
}

/**
 * session_start for a visit that is stored already: the tab loaded a document anew. Nothing the
 * first load stored is replaced. A person who signed in since is linked, as on a page view; a start of
 * another signed-in person does not touch the visit. The device token cannot decide that: until the
 * sign-in is checked, every page load sends a token of its own.
 */
async function continueVisit(
  db: Db,
  visit: { projectId: string; sessionId: string; route: string | null; ts: string; sentAt: string; endUserId: string | null },
): Promise<void> {
  const { projectId, sessionId, route, ts, sentAt, endUserId } = visit;
  const [session, before] = await Promise.all([
    db
      .from('end_user_sessions')
      .select('entry_route, started_at, end_user_id')
      .eq('project_id', projectId)
      .eq('session_id', sessionId)
      .maybeSingle(),
    db
      .from('session_page_views')
      .select('route')
      .eq('project_id', projectId)
      .eq('session_id', sessionId)
      .lt('ts', ts)
      .order('ts', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  const readError = session.error ?? before.error;
  if (readError || !session.data) {
    log.warn('session_start: visit read failed', { err: readError ? errorForLog(readError) : undefined, projectId });
    return;
  }
  if (endUserId && session.data.end_user_id && session.data.end_user_id !== endUserId) return;
  // A retry of the visit's first start: that page is the entry_route already.
  if (Date.parse(ts) <= Date.parse(session.data.started_at)) return;

  const visits = () => db.from('end_user_sessions');
  const [seen, linked] = await Promise.all([
    visits().update({ last_seen_at: ts }).eq('project_id', projectId).eq('session_id', sessionId).lt('last_seen_at', ts),
    endUserId
      ? visits().update({ end_user_id: endUserId }).eq('project_id', projectId).eq('session_id', sessionId).is('end_user_id', null)
      : Promise.resolve({ error: null }),
    // The page the visit was on when this one loaded; the same page is a reload.
    route && route !== (before.data?.route ?? session.data.entry_route)
      ? storePage(db, { project_id: projectId, session_id: sessionId, route, ts }, sentAt)
      : Promise.resolve(),
  ]);
  const updateError = seen.error ?? linked.error;
  if (updateError) log.warn('session_start update failed', { err: errorForLog(updateError), projectId });
}

// ─── Route registration ───────────────────────────────────────────────────────

export function registerSessionRoutes(app: Hono<{ Variables: Variables }>): void {
  // POST /v1/sdk/session
  // Upserts an end_user_sessions row and inserts a session_page_views row for
  // each page after the first (page_view, or a full page load).
  // Fire-and-forget on the client side — always returns { accepted: true } for valid payloads so the client doesn't retry.
  // CORS is handled by the /v1/sdk/* middleware registered in index.ts.
  app.post('/v1/sdk/session', apiKeyAuth, limitBody('sdk'), async (c) => {
    const projectId = c.get('projectId') as string;
    if ((await readCounting(getServiceClient(), projectId)).visits !== 'on') return c.json({ ok: true, data: NOT_RECORDED });

    const budget = await claimIngestBudget(
      getServiceClient(),
      projectId,
      clientIp((name) => c.req.header(name)),
      { scope: 'sdk_sessions', perProjectPerMinute: SESSION_EVENTS_PER_MINUTE, perIpPerMinute: SESSION_EVENTS_PER_IP_PER_MINUTE },
      (scope, err) => log.error('sessions: rate-limit claim failed — failing closed', { err: err == null ? err : errorForLog(err), scope }),
    );
    if (budget === 'limited') {
      c.header('Retry-After', '60');
      return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Session ingest rate limit exceeded. Retry in 60 seconds.' } }, 429);
    }

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'JSON body required' } }, 400);
    }

    const parsed = sessionEventSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'INVALID_SESSION_EVENT',
            message: parsed.error.issues[0]?.message ?? 'session event failed validation',
            issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          },
        },
        422,
      );
    }

    const event: SessionEvent = parsed.data;
    const db = getServiceClient();
    const ts = sessionEventTime(event.ts, new Date());
    // The SDK copies navigator.userAgent into every event; fall back to the
    // request header for clients that omit it.
    const automated = isAutomatedUserAgent(event.user_agent ?? c.req.header('user-agent'));

    // Sanitise route: strip query strings and fragments to avoid storing PII
    // in URL parameters (mirrors the discovery_events route sanitisation).
    const sanitisedRoute = sanitiseRoute(event.route);

    // Only when sent: an older SDK (or a host with analytics.rageCounts off) leaves it null.
    const counts: SessionCounts = {};
    for (const key of ['rage_clicks', 'lcp_ms', 'cls', 'inp_ms'] as const) {
      if (event[key] !== undefined) counts[key] = event[key];
    }

    const userToken = c.req.header(MUSHI_USER_TOKEN_HEADER);
    const verifiedEndUserId = async (): Promise<string | null> => {
      if (!userToken) return null;
      const verified = await verifyEndUserToken(db, projectId, userToken).catch((err: unknown) => {
        log.warn('sessions: verifyEndUserToken threw (fail-open)', { projectId, err: errorForLog(err) });
        return null;
      });
      return verified?.endUserId ?? null;
    };

    if (event.kind === 'session_start') {
      const endUserId = await verifiedEndUserId();
      const reporterKey = await reporterKeyOrNull(event.reporter_token_hash);
      const { data: created, error } = await withCounts(counts, (r) => db.from('end_user_sessions').upsert(
        {
          ...r,
          project_id: projectId,
          session_id: event.session_id,
          reporter_token_hash: reporterKey,
          user_agent: event.user_agent ?? null,
          entry_route: sanitisedRoute,
          page_view_count: 1,
          started_at: ts,
          last_seen_at: ts,
          ...(endUserId ? { end_user_id: endUserId } : {}),
          // Only sent when true: the column defaults to false, so human
          // sessions keep writing even before migration 20260921000010 lands.
          ...(automated ? { is_bot: true } : {}),
        },
        { onConflict: 'project_id,session_id', ignoreDuplicates: true },
      ).select('session_id'));
      if (error) log.warn('session_start upsert failed', { err: errorForLog(error), projectId });
      // No row came back: the visit is stored already.
      else if (!created?.length) {
        await continueVisit(db, {
          projectId,
          sessionId: event.session_id,
          route: automated ? null : sanitisedRoute,
          ts,
          sentAt: event.ts ?? ts,
          endUserId,
        });
      }
    } else if (event.kind === 'session_heartbeat') {
      const { error } = await withCounts(counts, (r) => db
        .from('end_user_sessions')
        .update({ last_seen_at: ts, ...r })
        .eq('project_id', projectId)
        .eq('session_id', event.session_id));
      if (error) log.warn('session_heartbeat update failed', { err: errorForLog(error), projectId });
    } else if (event.kind === 'session_end') {
      const { error } = await withCounts(counts, (r) => db
        .from('end_user_sessions')
        .update({
          last_seen_at: ts,
          ended_at: ts,
          ...r,
        })
        .eq('project_id', projectId)
        .eq('session_id', event.session_id));
      if (error) log.warn('session_end update failed', { err: errorForLog(error), projectId });
    } else if (event.kind === 'page_view') {
      const [updateRes] = await Promise.all([
        db
          .from('end_user_sessions')
          .update({ last_seen_at: ts })
          .eq('project_id', projectId)
          .eq('session_id', event.session_id)
          .select('end_user_id'),
        sanitisedRoute && !automated
          ? storePage(db, { project_id: projectId, session_id: event.session_id, route: sanitisedRoute, ts }, event.ts ?? ts)
          : Promise.resolve(),
      ]);
      if (updateRes.error) log.warn('page_view session update failed', { err: errorForLog(updateRes.error) });
      // Link identity once: only a session row that has none yet pays for
      // verification, so an identified session does not hit Vault per page.
      const row = (updateRes.data as Array<{ end_user_id: string | null }> | null)?.[0];
      if (userToken && row && !row.end_user_id) {
        const endUserId = await verifiedEndUserId();
        if (endUserId) {
          const { error: linkErr } = await db
            .from('end_user_sessions')
            .update({ end_user_id: endUserId })
            .eq('project_id', projectId)
            .eq('session_id', event.session_id)
            .is('end_user_id', null);
          if (linkErr) log.warn('page_view identity link failed', { err: errorForLog(linkErr), projectId });
        }
      }
    }

    return c.json({ ok: true, data: { accepted: true, ...(automated ? { automated: true } : {}) } });
  });
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** A client clock may be ahead by up to this much before its time is ignored. */
export const MAX_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * The event's time: the client's, unless it is missing or ahead of the server
 * by more than MAX_CLOCK_SKEW_MS. A device with a wrong clock stored page
 * views weeks in the future (yen-yen, 2026-12-03 rows seen on 2026-11-13),
 * which time-windowed reads (Journeys, Activity) then counted.
 */
export function sessionEventTime(clientTs: string | undefined, now: Date): string {
  if (!clientTs) return now.toISOString();
  const t = Date.parse(clientTs);
  if (!Number.isFinite(t) || t > now.getTime() + MAX_CLOCK_SKEW_MS) return now.toISOString();
  return clientTs;
}

/** Strip query string and fragment from a route to avoid storing URL-embedded PII. */
function sanitiseRoute(route: string | null | undefined): string | null {
  if (!route) return null;
  try {
    const u = new URL(route);
    return u.pathname;
  } catch {
    // Already a path — strip from ? or # onward.
    return route.split('?')[0].split('#')[0] || null;
  }
}
