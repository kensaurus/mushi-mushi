import { cleanText } from '../_shared/clean-text.ts';
import type { Context } from 'npm:hono@4';
import type { ContentfulStatusCode } from 'npm:hono@4/utils/http-status';
// `getServiceClient` is only referenced in `ReturnType<typeof
// getServiceClient>` annotations on `userCanAccessProject` /
// `resolveOwnedProject` — pull it in as a type-only import so `db.ts`
// stays out of the module graph until a caller actually needs the
// live client.
import type { getServiceClient } from '../_shared/db.ts';
import { reportError } from '../_shared/sentry.ts';
import {
  accessibleProjectIds as _accessibleProjectIds,
  accessibleProjectIdsInOrganization as _accessibleProjectIdsInOrganization,
  writableApps,
  ownedProjectIds as _ownedProjectIds,
  ProjectAccessReadError,
  type AccessReadOptions,
} from '../_shared/project-access.ts';
import { isUuid } from './ids.ts';
import { fanoutMemo } from '../_shared/request-memo.ts';
import { NEW_BUCKET_STATUSES } from '../_shared/report-list-filters.ts';
import { boundKeyTargetsOtherProject } from '../_shared/bound-key.ts';
import { keyAllowsProject } from '../_shared/key-project-scope.ts';
import { isOneAppKey } from '../_shared/one-app-key.ts';
import { inWriteRequest, isWriteMethod } from '../_shared/request-write-scope.ts';
import { denyViewerWrite } from './viewer-gate.ts';
import { mayUseKeptAccess, sharedAccess } from '../_shared/request-access-scope.ts';
import { createTtlCache } from '../_shared/ttl-cache.ts';
import {
  type ApiErrorCode,
  SAFE_DB_MESSAGE,
  SAFE_INTERNAL_MESSAGE,
  annotateEmptyGatewayError,
  dbDetail,
  dbDiagnosticMessage,
  isHtmlGatewayDbMessage,
  dbErrorFingerprint,
  dbFailureMessage,
  isTransientDbConnectionError,
} from '../_shared/error-codes.ts';

/**
 * Capture a Supabase / Postgres error to Sentry AND return the canonical 500
 * JSON response in one call. Most DB errors here returned
 * `c.json({ ok: false, error: { code: 'DB_ERROR', ... } }, 500)` directly
 * which sidesteps Hono's `app.onError` (no throw → no capture). That made
 * production drift like the 04-20 `nl_query_history.is_saved` 500 invisible
 * to Sentry. This helper centralises both behaviours so missing-column /
 * RLS / pool-exhaustion failures all page someone going forward.
 *
 * Postgres error codes propagate through `code` so Sentry filters can
 * single out e.g. `42703` (undefined column) vs `42501` (permission).
 *
 * TRANSIENT CONNECTIVITY ERRORS: pooler resets (`delayed connect error: 111`,
 * `upstream connect error`), HTML gateway pages (`<!DOCTYPE html>`, 502/503/
 * 504/520-527), an empty gateway body (the HTTP status is the only signal;
 * pass it as the third argument), and TCP-level connection failures are NOT
 * reported to Sentry — they are external infra noise that self-resolves and would
 * regress repeatedly (same pattern as the client-abort fix in
 * sentryHonoErrorHandler). They are emitted as a structured console.warn to
 * Supabase Logs instead, queryable via:
 *   metadata.parsed.event = "db_transient_error"
 * An HTML gateway page answers 503 with SAFE_INTERNAL_MESSAGE. The raw page
 * is never the client message, the log line, or the Sentry exception text.
 *
 * A statement timeout (57014) stays an exception: it is a slow query, not
 * an outage. It is fingerprinted by SQLSTATE + route so it does not merge
 * with every other failure thrown from this function.
 */
export function dbError(
  c: Context,
  err:
    | { message?: string; code?: string; details?: string | null; hint?: string | null; status?: number | null }
    | null
    | undefined,
  source?: { status?: number | null; statusText?: string | null },
): Response {
  // An empty gateway body keeps its status on the PostgREST result, not on
  // `error`. Without it, a 525 is "Unknown DB error" and a reported 500.
  const seen = err
    ? annotateEmptyGatewayError(err, source ?? { status: err.status })
    : err;
  const requestId = c.get('requestId') as string | undefined;
  if (isTransientDbConnectionError(seen)) {
    // Do NOT report transient pooler/network failures as Sentry exceptions —
    // they are infrastructure noise, not app bugs. Route to Supabase Logs.
    const gateway = isHtmlGatewayDbMessage(seen?.message);
    console.warn(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'warn',
        scope: 'mushi:api:db',
        event: 'db_transient_error',
        msg: 'transient DB connectivity failure — not an app bug, not reported to Sentry',
        path: cleanText(c.req.path),
        method: c.req.method,
        // Same id jsonError puts in the body, so a client-reported
        // requestId can be matched to this log line.
        ...(requestId ? { requestId } : {}),
        db_code: seen?.code ?? 'unknown',
        // Gateway HTML collapses to a title. Other messages cap at 500 chars.
        err_message: dbDiagnosticMessage(seen?.message),
      }),
    );
    return jsonError(c, 'DB_ERROR', gateway ? SAFE_INTERNAL_MESSAGE : SAFE_DB_MESSAGE, gateway ? 503 : 500);
  }

  // An id in the address that is not a UUID: the caller's to correct. One our own code built stays an error.
  if (seen?.code === '22P02' && refusedIdIsInUrl(c, seen.message)) {
    logRefusedValue(c, seen);
    return jsonValidationError(c, 'One of the ids is not a valid UUID.');
  }
  const diagnostic = dbFailureMessage(seen);
  // The Sentry issue webhook that filed this kept only the exception title.
  // An empty message became "Error" at this frame and the code was lost.
  console.error(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'error',
      scope: 'mushi:api:db',
      event: 'db_error',
      msg: 'database error',
      path: cleanText(c.req.path),
      method: c.req.method,
      ...(requestId ? { requestId } : {}),
      db_code: seen?.code ?? 'unknown',
      err_message: cleanText(diagnostic).slice(0, 500),
    }),
  );
  const captured =
    seen instanceof Error && seen.message === diagnostic
      ? seen
      : Object.assign(new Error(diagnostic), { name: 'DbError' });
  reportError(captured, {
    tags: {
      path: c.req.path,
      method: c.req.method,
      db_code: seen?.code ?? 'unknown',
      error_type: 'db',
    },
    extra: {
      pg_code: seen?.code ?? null,
      pg_details: dbDetail(seen?.details),
      pg_hint: dbDetail(seen?.hint),
    },
    fingerprint: dbErrorFingerprint(seen?.code, c.req.path),
  });
  return jsonError(c, 'DB_ERROR', SAFE_DB_MESSAGE, 500);
}

/** dbError for a route with a code and a sentence of its own: logged and captured the same, the caller reads `message`. */
export function dbErrorAs(c: Context, err: Parameters<typeof dbError>[1], code: ApiErrorCode | (string & {}), message: string, status: 500 | 502 = 500): Response {
  const answer = dbError(c, err ?? { message: `${code}: no row returned` });
  return answer.status === 503 ? answer : jsonError(c, code, message, status);
}

/** Postgres names the value it refused: did the caller send it in the path or the query? */
function refusedIdIsInUrl(c: Context, message: string | undefined): boolean {
  const value = /\btype uuid: "(.+)"$/s.exec(message ?? '')?.[1];
  if (!value || !c.req.url) return false;
  let url = c.req.url;
  try { url = decodeURIComponent(url.replace(/\+/g, ' ')); } catch { /* as sent */ }
  return url.includes(value);
}

function logRefusedValue(c: Context, err: Parameters<typeof dbError>[1]): void {
  console.warn(JSON.stringify({
    ts: new Date().toISOString(), level: 'warn', scope: 'mushi:api:db', event: 'db_value_refused',
    path: cleanText(c.req.path), method: c.req.method, db_code: err?.code, err_message: dbDiagnosticMessage(err?.message),
  }));
}

/** A value the table refuses: check, not-null, wrong type, out of range, too long. */
const REFUSED_VALUE = new Set(['23514', '23502', '22P02', '22003', '22001']);

/** dbError for a write of the caller's own values: one the table refuses is a 400 they can fix, not our outage. */
export function dbWriteError(c: Context, err: Parameters<typeof dbError>[1]): Response {
  if (!REFUSED_VALUE.has(err?.code ?? '')) return dbError(c, err);
  logRefusedValue(c, err);
  return jsonValidationError(c, 'One of the values is not allowed here. Check them and try again.');
}

/** Canonical success envelope for admin routes. */
export function jsonOk(
  c: Context,
  data: Record<string, unknown> | unknown[],
  status: ContentfulStatusCode = 200,
): Response {
  return c.json({ ok: true, data }, status);
}

/** Canonical error envelope for admin routes. */
export function jsonError(
  c: Context,
  code: ApiErrorCode | (string & {}),
  message: string,
  status: ContentfulStatusCode = 400,
  extra?: Record<string, unknown>,
): Response {
  const requestId = c.get('requestId') as string | undefined;
  return c.json(
    {
      ok: false,
      error: {
        code,
        message,
        ...(requestId ? { requestId } : {}),
        ...extra,
      },
    },
    status,
  );
}

/** Safe 500 for RPC / Postgres failures — detail stays in Sentry only. */
export function rpcError(
  c: Context,
  err:
    | { message?: string; code?: string; details?: string | null; hint?: string | null }
    | null
    | undefined,
): Response {
  const captured = err instanceof Error ? err : new Error(err?.message ?? 'Unknown RPC error');
  reportError(captured, {
    tags: {
      path: c.req.path,
      method: c.req.method,
      db_code: err?.code ?? 'unknown',
      error_type: 'rpc',
    },
    extra: {
      pg_code: err?.code ?? null,
      pg_details: dbDetail(err?.details),
      pg_hint: dbDetail(err?.hint),
    },
  });
  return jsonError(c, 'RPC_ERROR', SAFE_DB_MESSAGE, 500);
}

export function jsonValidationError(c: Context, message: string): Response {
  return jsonError(c, 'VALIDATION_ERROR', message, 400);
}

/**
 * Validate a path param is a UUID before hitting Postgres.
 * Prevents 22P02 → 500 noise in Sentry when smoke tools pass slug ids like `rep_smoke`.
 */
export function parseUuidParam(
  c: Context,
  paramName = 'id',
): { ok: true; value: string } | { ok: false; error: Response } {
  const raw = c.req.param(paramName);
  if (!raw || !isUuid(raw)) {
    return {
      ok: false,
      error: jsonValidationError(c, `${paramName} must be a valid UUID`),
    };
  }
  return { ok: true, value: raw };
}

export function jsonNotFound(c: Context, message = 'Not found'): Response {
  return jsonError(c, 'NOT_FOUND', message, 404);
}

export function jsonForbidden(c: Context, message = 'Forbidden'): Response {
  return jsonError(c, 'FORBIDDEN', message, 403);
}

// `accessibleProjectIds` lives in `_shared/project-access.ts` so Edge
// Functions outside `api/` (e.g. `inventory-crawler`) can reuse it
// without forcing the deploy bundler to reach into `../api/` (it can't —
// see scripts/deploy-edge-function.mjs and the 2026-05-05 inventory-
// crawler / synthetic-monitor deploy regression). The aliases here keep
// existing callers in `api/routes/*` working without churn.
export const accessibleProjectIds = _accessibleProjectIds;
/**
 * @deprecated Use `accessibleProjectIds`. Despite the name this returns every
 * project the user can reach as owner, org member or project member
 * (viewers included). It is NOT an owner or write check: gate mutations on
 * the role from `userCanAccessProject` / `callerCanAccessProject`.
 */
export const ownedProjectIds = _ownedProjectIds;

/**
 * Report statuses that still wait on a decision (dispatch, dismiss, fix). The
 * dashboard's triage queue and `GET /v1/admin/reports?status=open` share it so
 * the "View backlog" link opens the list the panel previewed. One copy, with
 * the open-bugs query every count of open bugs uses (_shared/open-bugs.ts).
 */
export { OPEN_REPORT_STATUSES } from '../_shared/open-bugs.ts';

/**
 * Report statuses that still wait for triage — the `new` bucket. The reports
 * list's `status=new` filter, the dashboard's triage backlog KPI and the
 * inbox Plan flag all use it, so each count equals the list its link opens
 * (before 2026-10-04 the KPI counted new|queued older than 1h in a 14-day
 * window while its link listed every new|queued|pending|submitted report).
 */
// One list: the reports filter's `status=new` bucket (report-list-filters.ts).
export const TRIAGE_BACKLOG_STATUSES = NEW_BUCKET_STATUSES;

/**
 * Full accessible project set for enumeration endpoints (project list,
 * setup/switcher, org-wide stats).
 *
 * Scoping contract (mirrors Supabase / Vercel team dashboards):
 *   - **Never** honours `X-Mushi-Project-Id` — the picker must always list
 *     every project the user can reach in the active team context.
 *   - **Optionally** honours `X-Mushi-Org-Id` when the admin console has a
 *     team selected — narrows the list to that org's projects only.
 *   - For a team the caller is not on, lists only the apps there they reach
 *     on their own (an app row, or apps they own); `[]` when there are none.
 *   - In a changing request, never an app where the caller is a viewer.
 *
 * Data pages (reports, fixes, …) continue to use {@link callerProjectIds}
 * which applies the pinned project header on top of this set.
 */
export async function enumerateAccessibleProjectIds(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  opts: AccessReadOptions = {},
): Promise<string[]> {
  const requestedOrg = requestedOrganizationId(c);
  if (!requestedOrg) return ownedProjectIds(db, userId, opts);
  if (!UUID_RE.test(requestedOrg)) return [];
  return _accessibleProjectIdsInOrganization(db, userId, requestedOrg, opts);
}

/**
 * Single-project authorization check used by detail/mutation endpoints.
 *
 * Returns whether the caller can act on a specific project plus the
 * caller's effective role. Three paths to "allowed", in priority order:
 *
 *   1. `projects.owner_id == userId` — role is reported as 'owner'.
 *   2. The project belongs to an organization the caller is a member of —
 *      role is the org membership role ('owner' | 'admin' | 'member' |
 *      'viewer'). This is the Teams v1 path.
 *   3. The caller has an explicit `project_members` row — role is
 *      whatever project_members.role says.
 *
 * Endpoints that need write semantics should additionally check that the
 * returned role is in {'owner','admin'}; this helper deliberately does
 * NOT enforce that so the same primitive serves read/list/dispatch/etc.
 *
 * Returns `{ allowed: false, role: null }` when the project doesn't exist
 * or the caller has no relationship to it. Callers translate that to a
 * 403 (or 404 if they want to hide existence — keep the shape consistent
 * with the rest of the api).
 *
 * A failed read throws `ProjectAccessReadError` (app.onError answers 500)
 * rather than reading as "no access", so a DB outage is not a 403.
 *
 * A console session reads afresh on every request, so a removed member or a
 * lowered role takes effect on the next one; a read request shares one lookup
 * (_shared/request-access-scope.ts). Only an API key's read may use an allowed
 * answer kept per worker for PROJECT_ACCESS_CACHE_MS (projectAccessCache);
 * its changing requests read afresh (request-write-scope.ts). A refusal and a
 * failed read are never kept.
 */
export async function userCanAccessProject(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  projectId: string,
): Promise<ProjectAccess> {
  // An account key limited to some projects reaches only those (ADR 0026).
  // Checked on every call, before the cache: the limit belongs to the request.
  const a = await reachProject(db, userId, projectId);
  // In a changing request only the app's owner or a team member above viewer reaches it (review r5).
  return a.allowed && inWriteRequest() && !(await writableApps(db, userId, [projectId])).length ? { allowed: false, role: null } : a;
}

/** The guest rule's refusal (review r5): not on the app's team, so look but do not change. */
const GUEST_WRITE = "You are not on this app's team, so you can look at it but not change it. Ask a team owner to add you to the team.";

/** {@link userCanAccessProject} without the changing-request rule: the role the caller holds. */
async function reachProject(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  projectId: string,
): Promise<ProjectAccess> {
  if (!keyAllowsProject(userId, projectId)) return { allowed: false, role: null };
  const hit = keptAccess(userId, projectId);
  if (hit) return hit;
  const shared = sharedAccess(userId, projectId, (ids) => readProjectAccessMany(db, userId, ids));
  const answer = { ...(await (shared ?? readProjectAccess(db, userId, projectId))) };
  keepAccess(userId, projectId, answer);
  return answer;
}


/** An "allowed" answer kept on this worker, for an API key's read only. */
function keptAccess(userId: string, projectId: string): ProjectAccess | null {
  if (!mayUseKeptAccess() || inWriteRequest()) return null;
  const hit = projectAccessCache.get(`${userId}:${projectId}`);
  return hit ? { ...hit.value } : null;
}

/** Keep an API key's "allowed"; a fresh refusal, whoever asked, drops a kept one. */
function keepAccess(userId: string, projectId: string, answer: ProjectAccess): void {
  if (!answer.allowed) projectAccessCache.delete(`${userId}:${projectId}`);
  else if (mayUseKeptAccess()) projectAccessCache.set(`${userId}:${projectId}`, { ...answer });
}

type ProjectAccess = { allowed: boolean; role: 'owner' | 'admin' | 'member' | 'viewer' | null };

/**
 * Allowed project-access answers by `userId:projectId`, per worker.
 *
 * The check read projects + organization_members (and sometimes
 * project_members) on every console and worker request: about 12.6k of each
 * a day on 2026-11-28; since 2026-11-29 a miss is one `project_access_role`
 * RPC. The TTL stays 30 s: an in-memory invalidation on revoke would reach
 * only the worker that handled it. API keys' reads only (lead 2026-12-07):
 * removing a key's owner, or lowering their role, reaches a worker that already
 * answered "allowed" within 30 s; a changing request never uses a kept answer
 * (request-write-scope.ts), and a console session never does. A refusal is not
 * kept, so a new member gets in at once.
 */
const PROJECT_ACCESS_CACHE_MS = 30_000;
const projectAccessCache = createTtlCache<ProjectAccess>(PROJECT_ACCESS_CACHE_MS, 2_000);

/** PostgREST's "no such function" (migration 20261128235055 not applied yet). */
function isMissingFunction(error: { code?: string | null } | null): boolean {
  return error?.code === 'PGRST202' || error?.code === '42883';
}

/**
 * One RPC (`project_access_role`, migration 20261128235055) answers in the
 * same owner → org member → project member order as the three reads it
 * replaced, so a check costs one PostgREST call instead of two or three
 * (BL-257). The table reads stay as the fallback for a database without it.
 */
async function readProjectAccess(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  projectId: string,
): Promise<ProjectAccess> {
  if (typeof db.rpc !== 'function') return readProjectAccessByTable(db, userId, projectId);
  const { data, error } = await db.rpc('project_access_role', { p_user_id: userId, p_project_id: projectId });
  if (error) {
    if (isMissingFunction(error)) return readProjectAccessByTable(db, userId, projectId);
    throw new ProjectAccessReadError('project_access_role', error);
  }
  const role = typeof data === 'string' && data ? (data as NonNullable<ProjectAccess['role']>) : null;
  return role ? { allowed: true, role } : { allowed: false, role: null };
}

async function readProjectAccessByTable(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  projectId: string,
): Promise<ProjectAccess> {
  const { data: project, error: projectErr } = await db
    .from('projects')
    .select('id, owner_id, organization_id')
    .eq('id', projectId)
    .maybeSingle();
  if (projectErr) throw new ProjectAccessReadError('projects', projectErr);
  if (!project) return { allowed: false, role: null };

  // 1. Direct ownership wins immediately — owner has full rights regardless
  //    of org membership rows (legacy projects with no org still work).
  if (project.owner_id === userId) return { allowed: true, role: 'owner' };

  // 2. Org-scoped membership (Teams v1).
  if (project.organization_id) {
    const { data: orgMembership, error: orgErr } = await db
      .from('organization_members')
      .select('role')
      .eq('organization_id', project.organization_id)
      .eq('user_id', userId)
      .maybeSingle();
    if (orgErr) throw new ProjectAccessReadError('organization_members', orgErr);
    const role = (orgMembership?.role as 'owner' | 'admin' | 'member' | 'viewer' | undefined) ?? null;
    if (role) return { allowed: true, role };
  }

  // 3. Per-project membership (older system; still seeded for project
  //    creators and used by some dispatch gates).
  const { data: projectMembership, error: memberErr } = await db
    .from('project_members')
    .select('role')
    .eq('project_id', projectId)
    .eq('user_id', userId)
    .maybeSingle();
  if (memberErr) throw new ProjectAccessReadError('project_members', memberErr);
  const projRole = (projectMembership?.role as 'owner' | 'admin' | 'member' | 'viewer' | undefined) ?? null;
  // Not on the app's team: the app row reads, never writes (migration 20261216190100).
  if (projRole) return { allowed: true, role: project.organization_id ? 'viewer' : projRole };

  return { allowed: false, role: null };
}

/**
 * {@link userCanAccessProject} for the current request. API keys authenticate
 * as their owner, so a project-bound key must also be aimed at its own
 * project (_shared/bound-key.ts). Use this in routes; use
 * userCanAccessProject only where there is no request context.
 */
export async function callerCanAccessProject(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  projectId: string,
): ReturnType<typeof userCanAccessProject> {
  if (boundKeyTargetsOtherProject(c.get('authMethod'), c.get('projectId'), projectId)) {
    return { allowed: false, role: null };
  }
  return userCanAccessProject(db, userId, projectId);
}

/** How often a live stream asks again whether its caller may still watch (MB-106). */
export const STREAM_ACCESS_RECHECK_MS = 60_000;

/**
 * For a live stream that has been open a while (MB-106, lead 2026-12-07): may this caller still
 * watch this app? Always read afresh: no answer kept for API keys and none shared with the request
 * that opened the stream. A stream opened with a key also ends when that key is revoked or expires.
 * A failed read throws (ProjectAccessReadError); the stream ends and the client reconnects.
 */
export async function stillHasAccess(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  projectId: string,
): Promise<boolean> {
  if (boundKeyTargetsOtherProject(c.get('authMethod'), c.get('projectId'), projectId)) return false;
  if (!keyAllowsProject(userId, projectId)) return false;
  const keyId = c.get('authMethod') === 'apiKey' ? (c.get('apiKeyId') as string | undefined) : undefined;
  if (c.get('authMethod') === 'apiKey') {
    if (!keyId) return false;
    const { data, error } = await db.from('project_api_keys').select('is_active, expires_at').eq('id', keyId).maybeSingle();
    if (error) throw new ProjectAccessReadError('project_api_keys', error);
    const row = data as { is_active?: boolean; expires_at?: string | null } | null;
    if (!row?.is_active) return false;
    if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return false;
  }
  const answer = await readProjectAccess(db, userId, projectId);
  if (!answer.allowed) projectAccessCache.delete(`${userId}:${projectId}`);
  return answer.allowed;
}

/**
 * {@link callerCanAccessProject} for several projects at once, with the same
 * rules per project (bound key, account key limit, the 30 s allowed-answer
 * cache) and every miss read in ONE `project_access_roles` call (migration
 * 20261130120000), not one call per project.
 *
 * Why: the worker heartbeat checks each of its apps on every beat, once a
 * minute, so the 30 s cache always misses: 5,232 of 6,168
 * project_access_role calls in 12 h (2026-11-29/30) came from heartbeats,
 * about 7 a beat. Same freshness as before; only the round trips change.
 * Falls back to one read per project while the function is missing.
 */
export async function callerCanAccessProjects(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  projectIds: readonly string[],
): Promise<Map<string, ProjectAccess>> {
  const out = new Map<string, ProjectAccess>();
  const misses: string[] = [];
  for (const projectId of new Set(projectIds)) {
    if (
      boundKeyTargetsOtherProject(c.get('authMethod'), c.get('projectId'), projectId) ||
      !keyAllowsProject(userId, projectId)
    ) {
      out.set(projectId, { allowed: false, role: null });
      continue;
    }
    const hit = keptAccess(userId, projectId);
    if (hit) out.set(projectId, hit);
    else misses.push(projectId);
  }
  if (misses.length === 0) return out;
  const readMany = (ids: string[]) => readProjectAccessMany(db, userId, ids);
  // Inside a console read every app asked for in this tick goes out as one lookup.
  const shared = await Promise.all(misses.map((id) => sharedAccess(userId, id, readMany)));
  const read = shared[0] ? null : await readMany(misses);
  for (const [i, projectId] of misses.entries()) {
    const answer = { ...(shared[i] ?? read!.get(projectId)!) };
    out.set(projectId, answer);
    keepAccess(userId, projectId, answer);
  }
  return writeScoped(db, userId, out);
}

/** {@link writableApps} over a several-apps answer, in a changing request (review r5). */
async function writeScoped(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  out: Map<string, ProjectAccess>,
): Promise<Map<string, ProjectAccess>> {
  if (!inWriteRequest()) return out;
  const reached = [...out].filter(([, a]) => a.allowed).map(([id]) => id);
  const ok = new Set(await writableApps(db, userId, reached));
  for (const id of reached) if (!ok.has(id)) out.set(id, { allowed: false, role: null });
  return out;
}

async function readProjectAccessMany(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  projectIds: string[],
): Promise<Map<string, ProjectAccess>> {
  const one = async () =>
    new Map(await Promise.all(projectIds.map(async (id) => [id, await readProjectAccess(db, userId, id)] as const)));
  if (projectIds.length === 1 || typeof db.rpc !== 'function') return one();
  const { data, error } = await db.rpc('project_access_roles', { p_user_id: userId, p_project_ids: projectIds });
  if (error) {
    if (isMissingFunction(error)) return one();
    throw new ProjectAccessReadError('project_access_roles', error);
  }
  const roles = new Map<string, string | null>();
  for (const row of (Array.isArray(data) ? data : []) as Array<{ project_id?: string; role?: string | null }>) {
    if (row.project_id) roles.set(row.project_id, row.role ?? null);
  }
  return new Map(
    projectIds.map((id) => {
      const role = roles.get(id) ?? null;
      return [id, role ? { allowed: true, role: role as NonNullable<ProjectAccess['role']> } : { allowed: false, role: null }] as const;
    }),
  );
}

export interface OwnedProjectRef {
  id: string;
  name?: string | null;
  organization_id?: string | null;
  organization_role?: string | null;
}

export type OwnedProjectResolution =
  | { project: OwnedProjectRef; explicit: boolean }
  | { response: Response };

export interface ResolveOwnedProjectOptions {
  noProjectResponse?: () => Response;
  /**
   * When set, use this project ID instead of reading from request
   * headers/query-params. Useful for named-resource routes like
   * `GET /v1/admin/projects/:id/…` where the project is identified
   * by the URL segment rather than the conventional headers.
   */
  overrideProjectId?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requestedProjectId(c: Context): string | null {
  return (
    c.req.query('project_id') ??
    c.req.query('projectId') ??
    c.req.header('x-mushi-project-id') ??
    c.req.header('x-project-id') ??
    null
  );
}

/** The team the request names (the console's switcher), or null: a key, the CLI and MCP name none. */
export function requestedOrganizationId(c: Context): string | null {
  return (
    c.req.query('organization_id') ??
    c.req.query('organizationId') ??
    c.req.header('x-mushi-org-id') ??
    c.req.header('x-organization-id') ??
    null
  );
}

/**
 * An account-level (org-scoped) API key: no bound project, reaches every
 * project its owner can reach (callerProjectIds lists them all). Decided from
 * the key alone, never from `projectId`: resolving a project pins
 * `projectId` on the request, and the key must not then read as a
 * project-bound key, which is treated as the project's owner.
 */
function isAccountKey(c: Context): boolean {
  return c.get('authMethod') === 'apiKey' && Boolean(c.get('isOrgScopedKey'));
}

export { isOneAppKey };

/**
 * For an answer that covers a whole team: refuses a key made for one app, unless that app is the
 * team's only one. Null when the caller may go on. A failed read refuses.
 */
export async function refuseOneAppKey(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  organizationId: string,
): Promise<Response | null> {
  if (!isOneAppKey(c)) return null;
  const { data, error } = await db.from('projects').select('id').eq('organization_id', organizationId).limit(2);
  if (error) return dbError(c, error);
  const apps = (data ?? []) as Array<{ id: string }>;
  if (apps.length === 1 && apps[0]!.id === c.get('projectId')) return null;
  return jsonError(
    c,
    'KEY_IS_FOR_ONE_APP',
    'This key is for one app, and this covers every app of the team. Use the console or an account key.',
    403,
  );
}

/**
 * {@link resolveOwnedProject} for an account-level key. The project must be
 * named (project_id / X-Mushi-Project-Id, or the route's URL id) or already
 * pinned earlier in the request: there is no "first project" fallback for a key,
 * and no route's empty no-project payload either (always 400 PROJECT_REQUIRED). The key acts with its owner's real role
 * on that project (never a blanket 'owner', so requireProjectAdmin still
 * refuses a member's key), and a project the owner cannot reach is a 404.
 */
async function resolveAccountKeyProject(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  options: ResolveOwnedProjectOptions,
): Promise<OwnedProjectResolution> {
  // The project named on this request, else the one an earlier check pinned.
  const requested =
    (options.overrideProjectId ?? requestedProjectId(c)) || (c.get('projectId') as string | null | undefined) || null;
  // Never the route's noProjectResponse: those empty payloads mean "this user
  // has no project yet", which is false for a key that simply named none.
  if (!requested) {
    return {
      response: jsonError(
        c,
        'PROJECT_REQUIRED',
        'This account-level API key reaches several projects: name one with project_id (or the X-Mushi-Project-Id header).',
        400,
      ),
    };
  }
  if (!UUID_RE.test(requested)) {
    return { response: jsonError(c, 'INVALID_PROJECT_ID', 'project_id must be a UUID', 400) };
  }
  const notFound = (): OwnedProjectResolution => ({
    response: jsonError(c, 'PROJECT_NOT_FOUND', 'Project not found', 404),
  });
  const access = await userCanAccessProject(db, userId, requested);
  if (!access.allowed || !access.role) return notFound();
  const { data } = await db
    .from('projects')
    .select('id, name, organization_id, owner_id')
    .eq('id', requested)
    .maybeSingle();
  if (!data) return notFound();
  const { owner_id, ...row } = data;
  const requestedOrg = requestedOrganizationId(c);
  if (requestedOrg && requestedOrg !== row.organization_id) {
    return { response: jsonForbidden(c, 'Project is not in the active organization') };
  }
  // A key of someone not on the app's team: the app, never its team (security review r5, H1), and
  // no change unless they own the app (the console's guest rule).
  if (row.organization_id && !(await memberTeams(db, userId)).has(row.organization_id)) {
    if (owner_id !== userId && (inWriteRequest() || isWriteMethod(c.req.method))) return { response: jsonForbidden(c, GUEST_WRITE) };
    row.organization_id = null;
  }
  if (row.organization_id) c.set('organizationId', row.organization_id);
  c.set('projectId', row.id);
  return { project: { ...row, organization_role: access.role }, explicit: true };
}

/**
 * Resolve the admin's active project consistently across route modules.
 *
 * New admin builds send `X-Mushi-Project-Id` based on ProjectSwitcher. Older
 * deployed builds did not, so we keep the previous "first owned project"
 * fallback for backward compatibility while validating explicit ids strictly.
 */
export async function resolveOwnedProject(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  options: ResolveOwnedProjectOptions = {},
): Promise<OwnedProjectResolution> {
  // API-key callers are pinned to the key's project — never elevated via owner_id.
  if (isAccountKey(c)) return resolveAccountKeyProject(c, db, userId, options);
  if (c.get('authMethod') === 'apiKey') {
    const bound = c.get('projectId') as string | undefined;
    if (!bound) {
      return { response: jsonForbidden(c, 'API key missing project binding') };
    }
    const requested = options.overrideProjectId ?? requestedProjectId(c);
    if (requested && requested !== bound) {
      return { response: jsonForbidden(c, 'Project scope mismatch for API key') };
    }
    const { data: row } = await db
      .from('projects')
      .select('id, name, organization_id')
      .eq('id', bound)
      .maybeSingle();
    if (!row) {
      return {
        response: c.json(
          { ok: false, error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' } },
          404,
        ),
      };
    }
    if (row.organization_id) c.set('organizationId', row.organization_id);
    c.set('projectId', row.id);
    return { project: { ...row, organization_role: 'owner' }, explicit: Boolean(requested) };
  }

  // Named-resource routes (e.g. GET /projects/:id/…) pass the URL segment
  // directly rather than relying on headers/query-params.
  const requested = options.overrideProjectId ?? requestedProjectId(c);
  const requestedOrg = requestedOrganizationId(c);
  if (requested && !UUID_RE.test(requested)) {
    return {
      response: c.json(
        { ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'project_id must be a UUID' } },
        400,
      ),
    };
  }
  if (requestedOrg && !UUID_RE.test(requestedOrg)) {
    return {
      response: c.json(
        {
          ok: false,
          error: { code: 'INVALID_ORGANIZATION_ID', message: 'organization_id must be a UUID' },
        },
        400,
      ),
    };
  }

  // Shared across the slices of one nav-meta fan-out (see request-memo.ts).
  const rolesByOrg = await memberTeams(db, userId);
  const orgIds = Array.from(rolesByOrg.keys());

  let project: OwnedProjectRef | null = null;

  if (orgIds.length > 0) {
    let query = db
      .from('projects')
      .select('id, name, organization_id, owner_id')
      .in('organization_id', orgIds)
      .order('created_at', { ascending: true });
    if (requested) query = query.eq('id', requested);
    if (requestedOrg) query = query.eq('organization_id', requestedOrg);
    const { data } = await query.limit(1).maybeSingle();
    if (data) {
      const { owner_id, ...row } = data;
      // The app's owner is its owner whatever their team role, as project_access_role answers.
      project = { ...row, organization_role: owner_id === userId ? 'owner' : row.organization_id ? rolesByOrg.get(row.organization_id) ?? null : null };
    }
  }

  if (!project) {
    // Legacy fallback: pre-org dev DB or account created before the backfill.
    let query = db.from('projects').select('id, name, organization_id').eq('owner_id', userId);
    if (requested) query = query.eq('id', requested);
    if (requestedOrg) query = query.eq('organization_id', requestedOrg);
    const { data } = await query.limit(1).maybeSingle();
    // An app's owner who is not on its team gets no team on the answer, as a guest (review r5).
    if (data) project = { ...data, organization_id: data.organization_id && rolesByOrg.has(data.organization_id) ? data.organization_id : null, organization_role: 'owner' };
  }

  // A team the caller is on had its answer above; only a named app, or a team they are not on, can
  // still be reached through an app's own row.
  if (!project && (requested || (requestedOrg && !rolesByOrg.has(requestedOrg)))) {
    // Not on the app's team: someone given this one app (a project_members row) or owning it, such
    // as the viewer account of a signed-in Screens check (review r5).
    // A named app must be one they reach and, with a team named too, be in it; a team named alone
    // opens on its first app they reach (accessibleProjectIdsInOrganization: for someone not on
    // the team, only those apps). The role is their own row's, as userCanAccessProject answers.
    const ids = requested ? [requested] : await _accessibleProjectIdsInOrganization(db, userId, requestedOrg!);
    const { data: row } = ids.length
      ? await db.from('projects').select('id, name, organization_id').in('id', ids).order('created_at', { ascending: true }).limit(1).maybeSingle()
      : { data: null };
    const access = row && (!requestedOrg || row.organization_id === requestedOrg) ? await reachProject(db, userId, row.id) : null;
    if (row && access?.role) {
      // Read only by construction, whatever the row's role: someone not on the app's team never
      // changes it through this resolver.
      if (inWriteRequest() || isWriteMethod(c.req.method)) {
        return { response: jsonForbidden(c, GUEST_WRITE) };
      }
      // No team on the answer: routes read team-wide data (other apps, team keys, SSO domains, the
      // team's settings) by `project.organization_id`, and a guest is not on the team.
      project = { ...row, organization_id: null, organization_role: access.role };
    }
  }

  if (!project) {
    if (!requested && options.noProjectResponse) {
      return { response: options.noProjectResponse() };
    }
    return {
      response: c.json(
        {
          ok: false,
          error: {
            code: requested ? 'PROJECT_NOT_FOUND' : 'NO_PROJECT',
            message: requested ? 'Project not found' : 'No project',
          },
        },
        404,
      ),
    };
  }

  // A team viewer is read only too (review r5).
  if (project.organization_role === 'viewer' && (inWriteRequest() || isWriteMethod(c.req.method))) {
    return { response: denyViewerWrite(c, 'viewer', 'change this app')! };
  }
  if (project.organization_id) c.set('organizationId', project.organization_id);
  c.set('projectId', project.id);
  return { project, explicit: Boolean(requested) };
}

/**
 * The teams the caller is on, with their role in each: one read per request, shared across the
 * slices of a fan-out. Team data (plans, invoices, team members, team keys, cost checks) needs a
 * team role, never just access to one of the team's apps (review r5).
 */
export async function memberTeams(db: ReturnType<typeof getServiceClient>, userId: string): Promise<Map<string, string>> {
  const { data, error } = await fanoutMemo(userId, 'organizationMemberRoles', async () =>
    await db.from('organization_members').select('organization_id, role').eq('user_id', userId),
  );
  // A failed read is an error (503 / Sentry), never "not on the team".
  if (error) throw new ProjectAccessReadError('organization_members', error);
  return new Map((data ?? []).map((m: { organization_id: string; role: string }) => [m.organization_id, m.role]));
}

/**
 * Fail-closed project scope for list/search endpoints.
 *
 * - API-key auth (MCP / SDK): always `[key.project_id]`; mismatched
 *   `project_id` query/header returns `[]` so list routes never leak rows.
 * - JWT admin: honours `X-Mushi-Project-Id` when set; otherwise the apps of the
 *   chosen team (`X-Mushi-Org-Id`); every app they reach when neither is sent.
 * - For what a page lists, counts or adds up. To check one named row, use
 *   {@link callerReachableProjectIds}: its app may be in another team.
 * - Strict: a failed org/project/member read throws ProjectAccessReadError
 *   (app.onError answers 500) instead of an empty list. A blank reports list
 *   during a DB blip read as "no bugs" (owner decision 2026-10-10, Plan 020 P-1).
 */
const STRICT: AccessReadOptions = { strict: true };

export async function callerProjectIds(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
): Promise<string[]> {
  if (c.get('authMethod') === 'apiKey') {
    const bound = c.get('projectId') as string | undefined;
    const isOrgScoped = Boolean(c.get('isOrgScopedKey'));
    const requested = requestedProjectId(c);

    // Org-scoped keys (project_id NULL on the key row) enumerate every
    // project the key owner can reach — same set JWT callers see.
    if (isOrgScoped && !bound) {
      const all = await accessibleProjectIds(db, userId, STRICT);
      if (!requested) return all;
      if (!UUID_RE.test(requested)) return [];
      return all.includes(requested) ? [requested] : [];
    }

    if (!bound) return [];
    if (requested && requested !== bound) return [];
    return [bound];
  }
  return scopedOwnedProjectIds(c, db, userId, STRICT);
}

/**
 * The apps this caller may open or change one named row in: as {@link callerProjectIds}, but the
 * chosen team never narrows it, so a link to a row of another team's app keeps working. A named
 * app still does, and so does a key's own app.
 */
export async function callerReachableProjectIds(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
): Promise<string[]> {
  if (c.get('authMethod') === 'apiKey') return callerProjectIds(c, db, userId);
  return namedOr(c, await ownedProjectIds(db, userId, STRICT));
}

/** The named app when it is one of `ids`, nothing when it is not, and `ids` when none is named. */
function namedOr(c: Context, ids: string[]): string[] {
  const requested = requestedProjectId(c);
  if (!requested) return ids;
  if (!UUID_RE.test(requested)) return [];
  return ids.includes(requested) ? [requested] : [];
}

/**
 * Authorize read access to a report's owning project on detail endpoints.
 *
 * List routes stay pinned via {@link callerProjectIds}; detail routes fetch
 * by UUID first, then gate with this helper so a JWT user (or org-scoped
 * MCP key) can open a report in project B while the console header pins A.
 */
export async function canAccessReportProject(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  reportProjectId: string,
): Promise<boolean> {
  if (c.get('authMethod') === 'apiKey') {
    const bound = c.get('projectId') as string | undefined;
    const isOrgScoped = Boolean(c.get('isOrgScopedKey'));
    if (isOrgScoped && !bound) {
      // A project the caller pinned (X-Mushi-Project-Id / project_id) is a
      // limit for an account key: the hosted MCP sends it for a ?project=
      // connection, and the stdio server for MUSHI_PROJECT_ID.
      const pinned = requestedProjectId(c);
      if (pinned && pinned !== reportProjectId) return false;
      const allowed = await accessibleProjectIds(db, userId);
      return allowed.includes(reportProjectId);
    }
    return bound === reportProjectId;
  }
  const access = await userCanAccessProject(db, userId, reportProjectId);
  return access.allowed;
}

/**
 * The 404 a report read answers when the report is missing or
 * canAccessReportProject refused it, worded so the caller can act. Before
 * 2026-12-06 every case said "Report not found": an agent on an account
 * connection that named one of its projects got that for a report in
 * another of its projects, and read the AI review from GitHub instead.
 * - The report is in another project the caller can reach (an account key
 *   whose request named a different project): REPORT_IN_OTHER_PROJECT, with
 *   that project's id, since the caller can already open it.
 * - An account key limited to some projects: says the search covered only
 *   those, the same words whether or not the report exists anywhere else.
 * - Anything else: "Report not found".
 * `reportProjectId` is null when no report has that id.
 */
export async function reportNotFoundResponse(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  reportProjectId: string | null,
): Promise<Response> {
  const notFound = (code: string, message: string, extra: Record<string, unknown> = {}) =>
    c.json({ ok: false, error: { code, message, ...extra } }, 404);
  const accountKey =
    c.get('authMethod') === 'apiKey' && Boolean(c.get('isOrgScopedKey')) && !c.get('projectId');
  if (!accountKey) return notFound('NOT_FOUND', 'Report not found');
  const pinned = requestedProjectId(c);
  if (reportProjectId && pinned && pinned !== reportProjectId) {
    // accessibleProjectIds honours a key's project limit (key-project-scope.ts).
    const reachable = await accessibleProjectIds(db, userId);
    if (reachable.includes(reportProjectId)) {
      return notFound(
        'REPORT_IN_OTHER_PROJECT',
        `This report is in another of your projects (${reportProjectId}), not the one this request named (${pinned}). Ask again with projectId ${reportProjectId}.`,
        { projectId: reportProjectId },
      );
    }
  }
  const limit = c.get('keyAllowedProjectIds');
  if (Array.isArray(limit)) {
    const n = limit.length;
    return notFound(
      'NOT_FOUND',
      `Report not found in the ${n} ${n === 1 ? 'project' : 'projects'} this connection was given. If it is in another of your projects, connect again and include that project, or choose All my apps.`,
    );
  }
  return notFound('NOT_FOUND', 'Report not found');
}

/** Explicit 403 when a named-resource route targets a project outside API-key scope. */
export function assertCallerProjectScope(c: Context, projectId: string): Response | null {
  if (c.get('authMethod') !== 'apiKey') return null;
  const bound = c.get('projectId') as string | undefined;
  if (!bound || projectId !== bound) {
    return jsonForbidden(c, 'Project scope mismatch for API key');
  }
  return null;
}

/**
 * List endpoints honour `X-Mushi-Project-Id` when the admin console sends it
 * (ProjectSwitcher). Without it, the apps of the chosen team (`X-Mushi-Org-Id`);
 * without either, every app the caller reaches (the CLI and MCP send none). If the header names a project the
 * caller doesn't own, returns [] so the UI renders an empty state instead of
 * leaking cross-project rows.
 *
 * Prefer {@link callerProjectIds} in routes behind `adminOrApiKey`.
 */
export async function scopedOwnedProjectIds(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  opts: AccessReadOptions = {},
): Promise<string[]> {
  if (c.get('authMethod') === 'apiKey') {
    return callerProjectIds(c, db, userId);
  }
  const requestedOrg = requestedOrganizationId(c);
  if (requestedOrg && !requestedProjectId(c)) {
    return UUID_RE.test(requestedOrg) ? _accessibleProjectIdsInOrganization(db, userId, requestedOrg, opts) : [];
  }
  return namedOr(c, await ownedProjectIds(db, userId, opts));
}

export const resolveAccessibleProject = resolveOwnedProject;

/**
 * Credential writes (integration tokens, storage keys, bot tokens) and other
 * owner-level actions are for org owners and admins; members and viewers keep
 * read access and ordinary settings. API keys resolve as 'owner' in
 * {@link resolveOwnedProject}. Pass `message` when the action is not a
 * credential change, so the refusal names what was refused.
 */
/**
 * Whether the caller may make {@link requireProjectAdmin} writes on this
 * project. GET routes return it so the console can disable owner-only
 * controls with a reason instead of letting every click end in a 403.
 */
export function isProjectAdmin(project: Pick<OwnedProjectRef, 'organization_role'>): boolean {
  const role = project.organization_role;
  return role === 'owner' || role === 'admin';
}

export function requireProjectAdmin(
  c: Context,
  project: Pick<OwnedProjectRef, 'organization_role'>,
  message = 'Only organization owners and admins can change credentials.',
): Response | null {
  if (isProjectAdmin(project)) return null;
  return jsonForbidden(c, message);
}

export type OrgRole = 'owner' | 'admin' | 'member' | 'viewer';

export type AccessibleOrgResolution =
  | { ok: true; organizationId: string; role: OrgRole }
  | { ok: false; response: Response };

/**
 * {@link resolveAccessibleOrg} for an account-level key. The organization is
 * the one named on the request, else the org of the project an earlier check
 * pinned; the two must agree. The key acts with its owner's real membership
 * role there, never the bound-key 'owner' shortcut, so a member's account key
 * stays a member after a project resolver has set `projectId`.
 */
async function resolveAccountKeyOrg(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  requested: string | null,
): Promise<AccessibleOrgResolution> {
  if (requested && !UUID_RE.test(requested)) {
    return { ok: false, response: jsonValidationError(c, 'organization_id must be a UUID') };
  }
  const pinnedProjectId = (c.get('projectId') as string | null | undefined) || null;
  let pinnedOrg: string | null = null;
  if (pinnedProjectId) {
    const { data: project, error } = await db
      .from('projects')
      .select('organization_id')
      .eq('id', pinnedProjectId)
      .maybeSingle();
    if (error) return { ok: false, response: jsonError(c, 'DB_ERROR', 'Could not read the project', 500) };
    pinnedOrg = (project?.organization_id as string | null | undefined) ?? null;
    if (requested && pinnedOrg && requested !== pinnedOrg) {
      return { ok: false, response: jsonForbidden(c, 'Project is not in the active organization') };
    }
  }
  // A key limited to some projects acts on an organization only through one
  // of its projects: organization-wide reads and settings would otherwise
  // reach every other project in it (ADR 0026).
  if (c.get('keyAllowedProjectIds') && (!pinnedProjectId || !keyAllowsProject(userId, pinnedProjectId))) {
    return {
      ok: false,
      response: jsonForbidden(
        c,
        'This key is limited to selected projects: name one of them with project_id, or connect with access to all projects for organization-wide actions.',
      ),
    };
  }
  const organizationId = requested ?? pinnedOrg;
  if (!organizationId) {
    return {
      ok: false,
      response: jsonError(
        c,
        'ORG_REQUIRED',
        'This account-level API key reaches several organizations: name one with organization_id (or the X-Mushi-Org-Id header).',
        400,
      ),
    };
  }
  const { data: membership, error: memberErr } = await db
    .from('organization_members')
    .select('role')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .maybeSingle();
  if (memberErr) return { ok: false, response: jsonError(c, 'DB_ERROR', 'Could not read the organization membership', 500) };
  const role = (membership?.role as OrgRole | undefined) ?? null;
  if (!role) {
    return { ok: false, response: jsonForbidden(c, 'Access to this organization is not allowed') };
  }
  c.set('organizationId', organizationId);
  return { ok: true, organizationId, role };
}

/**
 * Validates `X-Mushi-Org-Id` for JWT callers (membership gate, fail closed).
 * A key of one app acts for the team only when that app is the team's only one
 * ({@link refuseOneAppKey}); account-level keys use their owner's membership
 * ({@link resolveAccountKeyOrg}).
 */
export async function resolveAccessibleOrg(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
): Promise<AccessibleOrgResolution> {
  const requested = requestedOrganizationId(c);

  if (isAccountKey(c)) return resolveAccountKeyOrg(c, db, userId, requested);
  if (c.get('authMethod') === 'apiKey') {
    const boundProjectId = c.get('projectId') as string | undefined;
    if (!boundProjectId) {
      return { ok: false, response: jsonForbidden(c, 'API key missing project binding') };
    }
    const { data: project } = await db
      .from('projects')
      .select('organization_id')
      .eq('id', boundProjectId)
      .maybeSingle();
    const orgFromProject = (project?.organization_id as string | null) ?? null;
    if (!orgFromProject) {
      return {
        ok: false,
        response: jsonError(c, 'PROJECT_NO_ORG', 'Project has no organization', 422),
      };
    }
    if (requested && requested !== orgFromProject) {
      return { ok: false, response: jsonForbidden(c, 'Organization scope mismatch for API key') };
    }
    const refused = await refuseOneAppKey(c, db, orgFromProject);
    if (refused) return { ok: false, response: refused };
    c.set('organizationId', orgFromProject);
    return { ok: true, organizationId: orgFromProject, role: 'owner' };
  }

  if (!requested) {
    return { ok: false, response: jsonError(c, 'ORG_REQUIRED', 'X-Mushi-Org-Id required', 400) };
  }
  if (!UUID_RE.test(requested)) {
    return { ok: false, response: jsonValidationError(c, 'organization_id must be a UUID') };
  }

  const { data: membership } = await db
    .from('organization_members')
    .select('role')
    .eq('organization_id', requested)
    .eq('user_id', userId)
    .maybeSingle();
  const role = (membership?.role as OrgRole | undefined) ?? null;
  if (!role) {
    return { ok: false, response: jsonForbidden(c, 'Access to this organization is not allowed') };
  }

  c.set('organizationId', requested);
  return { ok: true, organizationId: requested, role };
}

export type TargetProjectAccessResult =
  | {
      ok: true;
      projectId: string;
      organizationId: string | null;
      role: OrgRole;
    }
  | { ok: false; response: Response };

/**
 * Fail-closed access check for a specific project id (body, query, header, or URL).
 * Project-bound API keys stay bound to the key project; JWT callers and
 * account-level (org-scoped) keys use the caller's org/project membership,
 * so an account key acts with its owner's real role.
 */
export async function assertTargetProjectAccess(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  projectId: string,
): Promise<TargetProjectAccessResult> {
  if (!UUID_RE.test(projectId)) {
    return {
      ok: false,
      response: jsonValidationError(c, 'project_id must be a UUID'),
    };
  }

  const accountKey = isAccountKey(c);
  const scopeErr = accountKey ? null : assertCallerProjectScope(c, projectId);
  if (scopeErr) return { ok: false, response: scopeErr };

  if (c.get('authMethod') === 'apiKey' && !accountKey) {
    const { data: row } = await db
      .from('projects')
      .select('id, organization_id')
      .eq('id', projectId)
      .maybeSingle();
    if (!row) return { ok: false, response: jsonNotFound(c, 'Project not found') };
    c.set('projectId', row.id);
    if (row.organization_id) c.set('organizationId', row.organization_id);
    return {
      ok: true,
      projectId: row.id,
      organizationId: (row.organization_id as string | null) ?? null,
      role: 'owner',
    };
  }

  const access = await userCanAccessProject(db, userId, projectId);
  if (!access.allowed || !access.role) {
    return { ok: false, response: jsonForbidden(c, 'Access to this project is not allowed') };
  }

  const requestedOrg = requestedOrganizationId(c);
  const { data: row } = await db
    .from('projects')
    .select('organization_id, owner_id')
    .eq('id', projectId)
    .maybeSingle();
  if (requestedOrg && row?.organization_id && requestedOrg !== row.organization_id) {
    return { ok: false, response: jsonForbidden(c, 'Project is not in the active organization') };
  }
  // The guest rule (security review r5, C2): someone not on the app's team gets the app with no
  // team, and changes nothing unless they own the app, whatever their app row's role.
  let organizationId = (row?.organization_id as string | null) ?? null;
  if (organizationId && !(await memberTeams(db, userId)).has(organizationId)) {
    if (row?.owner_id !== userId && (inWriteRequest() || isWriteMethod(c.req.method))) {
      return { ok: false, response: jsonForbidden(c, GUEST_WRITE) };
    }
    organizationId = null;
  }

  c.set('projectId', projectId);
  if (organizationId) c.set('organizationId', organizationId);
  return { ok: true, projectId, organizationId, role: access.role };
}

/**
 * Team-level changes (plan, checkout, billing portal, spend cap, alert email) need an owner or
 * admin of the team itself, never just a role on one of its apps (security review r5, C2).
 */
export async function requireTeamAdmin(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  organizationId: string | null,
): Promise<Response | null> {
  const oneApp = organizationId ? await refuseOneAppKey(c, db, organizationId) : null;
  if (oneApp) return oneApp;
  const role = organizationId ? (await memberTeams(db, userId)).get(organizationId) : null;
  return role === 'owner' || role === 'admin' ? null : jsonForbidden(c, "Only the team's owners and admins can change its billing.");
}

/**
 * Project-data list scope: intersect optional org + project headers with accessible ids.
 * Returns `[]` on mismatch (empty state, not cross-tenant leak).
 */
export async function intersectOrgAndProjectScope(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
): Promise<string[]> {
  if (c.get('authMethod') === 'apiKey') {
    return callerProjectIds(c, db, userId);
  }

  const requestedOrg = requestedOrganizationId(c);
  const requestedProject = requestedProjectId(c);

  let projectIds = await ownedProjectIds(db, userId);

  if (requestedOrg) {
    if (!UUID_RE.test(requestedOrg)) return [];
    projectIds = await _accessibleProjectIdsInOrganization(db, userId, requestedOrg);
  }

  if (requestedProject) {
    if (!UUID_RE.test(requestedProject)) return [];
    return projectIds.includes(requestedProject) ? [requestedProject] : [];
  }

  return projectIds;
}
