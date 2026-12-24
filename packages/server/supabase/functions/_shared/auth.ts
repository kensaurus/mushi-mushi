import type { Context, Next } from 'npm:hono@4'
import { getServiceClient } from './db.ts'
import { upsertProjectSdkObservationAsync } from './sdk-observation.ts'
import { mergeLogContext, type LogContext } from './log-context.ts'
import { emitFunnelEvent } from './setup-funnel.ts'
import type { ApiErrorCode } from './error-codes.ts'
import { trustedSubRequestUser } from './request-memo.ts'
import { runWithKeyProjectScope } from './key-project-scope.ts'
import { log } from './logger.ts'
import { hashApiKey } from './api-key-mint.ts'
import { keepAlive } from './background.ts'
import { classifySdkOrigin, funnelStepForOriginKind, OriginWriteThrottle } from './sdk-origin.ts'
import { emitFunnelStep, funnelStepMemo } from './funnel-steps.ts'
import { createTtlCache } from './ttl-cache.ts'
import { mfaDenial } from './mfa-policy.ts'
import { requestBucketDenial } from './request-bucket-gate.ts'
import { noteRevokedKeyUse } from './revoked-key.ts'
import { isWriteMethod, runForRequestMethod } from './request-write-scope.ts'
import { runAsConsoleRead, runAsKeyRequest } from './request-access-scope.ts'
import { consoleWriteHappened } from './console-write-hooks.ts'

export interface ProjectContext {
  projectId: string
  projectName: string
}

/** Canonical auth failure envelope — always includes `ok: false`. */
function authError(
  c: Context,
  code: ApiErrorCode,
  message: string,
  status: 401 | 403 | 503 = 401,
): Response {
  const requestId = c.get('requestId') as string | undefined
  return c.json(
    {
      ok: false,
      error: { code, message, ...(requestId ? { requestId } : {}) },
    },
    status,
    status === 503 ? { 'Retry-After': '30' } : undefined,
  )
}

/**
 * The key lookup itself failed (the database or its gateway answered an
 * error), so nothing is known about the key. A 401 here told callers their key
 * was revoked: on 2026-10-30 a one-second gateway error (an HTML error page
 * at 00:31 UTC) made the local worker read INVALID_API_KEY, stop for good,
 * and stay offline for 11 hours. A 503 says "try again".
 */
const KEY_CHECK_UNAVAILABLE = 'Mushi Mushi could not check this API key just now. Try again in a moment.'

/** PostgREST answers PGRST116 for `.single()` with no row: that is "not found", not a failure. */
function isNoRow(error: { code?: string } | null | undefined): boolean {
  return error?.code === 'PGRST116'
}

/**
 * Shape of a `project_api_keys` row joined with `projects(name)` (left-join).
 * Declared locally so we don't have to thread the generated Supabase types
 * into every Edge Function just for this one query.
 *
 * project_id is nullable since the mcp_org_scoped_keys migration (20260617200000).
 * Org-scoped keys (is_org_scoped = true) have project_id = NULL and grant access
 * to all projects owned by owner_user_id.
 */
interface ApiKeyRow {
  id?: string
  key_prefix?: string | null
  project_id: string | null
  is_org_scoped?: boolean
  /** Account keys only: the projects this key is limited to (NULL = all). ADR 0026. */
  allowed_project_ids?: string[] | null
  is_active: boolean
  scopes: string[] | null
  owner_user_id: string | null
  projects: { name: string } | null
  last_seen_origin?: string | null
  browser_seen_at?: string | null
  /** Refused after this time (MCP OAuth access tokens: one hour, ADR 0097). NULL = no expiry. */
  expires_at?: string | null
}

/** True when a key row's expires_at has passed; also checked on a cached row. */
function keyRowExpired(row: ApiKeyRow, nowMs = Date.now()): boolean {
  if (!row.expires_at) return false
  const t = Date.parse(row.expires_at)
  return Number.isFinite(t) && t <= nowMs
}

/**
 * Why an agent-scope (mcp:*) use of this key must be refused, or null.
 *
 * A key that a web page sends is public: anyone can read it from the bundle.
 * The SDK only needs report:write, so an mcp:* scope on such a key lets a
 * stranger list and change the project's reports. Two signals, either enough:
 *   - this request comes from a browser (Origin, Referer or Sec-Fetch-Site —
 *     headers a page cannot strip from a cross-origin request);
 *   - the key has ever been seen from a browser. browser_seen_at is sticky;
 *     last_seen_origin is the older column, which a later origin-less call
 *     overwrites with null, so it only counts while it is still set.
 * Agents (CLI, MCP, hosted MCP, VS Code) call from a server process and send
 * none of these headers.
 */
export function mcpKeyBrowserExposure(
  headers: { origin?: string | null; referer?: string | null; secFetchSite?: string | null },
  key: { last_seen_origin?: string | null; browser_seen_at?: string | null },
): 'browser_request' | 'key_seen_in_browser' | null {
  if (headers.origin || headers.referer || headers.secFetchSite) return 'browser_request'
  if (key.browser_seen_at || key.last_seen_origin) return 'key_seen_in_browser'
  return null
}

const BROWSER_EXPOSURE_MESSAGE: Record<'browser_request' | 'key_seen_in_browser', string> = {
  browser_request:
    'Keys with MCP scopes cannot be used from a web page, because anything a page sends is public. ' +
    'Use this key from the CLI or an MCP client, and give web apps an SDK key (report:write only).',
  key_seen_in_browser:
    'This key has been used from a web page, so treat it as public: its MCP scopes are refused. ' +
    'Mint an agent key with `mushi login` (or in the console) and keep it out of browser bundles.',
}

/** The same refusal for an ops:write key, worded for an app's server. */
const OPS_KEY_BROWSER_MESSAGE =
  'Ops keys (ops:write) belong on your server, because anything a web page sends is public. ' +
  'Send events from your backend or a CI job, and mint a new ops key if this one reached a browser.'

function refuseBrowserExposedMcpKey(
  c: Context,
  key: { last_seen_origin?: string | null; browser_seen_at?: string | null },
  opsKey = false,
): Response | null {
  const reason = mcpKeyBrowserExposure(
    {
      origin: c.req.header('Origin'),
      referer: c.req.header('Referer'),
      secFetchSite: c.req.header('Sec-Fetch-Site'),
    },
    key,
  )
  if (!reason) return null
  return authError(c, 'KEY_EXPOSED_IN_BROWSER', opsKey ? OPS_KEY_BROWSER_MESSAGE : BROWSER_EXPOSURE_MESSAGE[reason], 403)
}

function applyLogContext(c: Context, patch: LogContext): void {
  const prev = c.get('logContext') as LogContext | undefined
  c.set('logContext', mergeLogContext(prev, patch))
}

/**
 * Constant-time string equality.
 *
 * Classic `a === b` short-circuits on the first mismatched byte and leaks a
 * measurable timing side-channel under load — attackers with a few thousand
 * requests can infer correct-prefix-length. Deno ships a Web Crypto runtime
 * but no built-in `timingSafeEqual`, so we use a simple XOR-reduce over
 * same-length byte arrays. Lengths are always compared via the same shape.
 *
 * Exported so other Edge Functions (webhook HMAC verifiers, API key
 * comparisons) can share a single hardened primitive.
 */
export function timingSafeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const enc = new TextEncoder()
  const aBytes = enc.encode(a)
  const bBytes = enc.encode(b)
  // Always walk a fixed-length buffer so attackers can't use length-mismatch
  // early returns as a timing channel. We XOR a sentinel diff on length drift.
  const len = Math.max(aBytes.length, bBytes.length)
  let diff = aBytes.length ^ bBytes.length
  for (let i = 0; i < len; i++) {
    const ai = aBytes[i] ?? 0
    const bi = bBytes[i] ?? 0
    diff |= ai ^ bi
  }
  return diff === 0
}

/**
 * Gate an Edge Function handler to trusted internal callers.
 *
 * Why this exists: Supabase Edge Functions with `verify_jwt = false` are
 * publicly reachable by default. Functions like `fast-filter`,
 * `classify-report`, and `fix-worker` are meant for *internal* server-to-server
 * calls (from the `api` function and cron jobs) but used to have no auth
 * check of their own — making it trivial to burn LLM budget or trigger
 * fix-worker PR creation from outside.
 *
 * Accepted credentials (either one is sufficient):
 *   1. `MUSHI_INTERNAL_CALLER_SECRET` — a non-reserved shared secret we
 *      control, used by Postgres cron jobs (pg_net) that can't read the
 *      runtime-injected `SUPABASE_SERVICE_ROLE_KEY`. The Supabase CLI
 *      refuses to set secrets whose name starts with `SUPABASE_`, so
 *      cron can never know the exact value of the auto-injected key.
 *      A dedicated shared secret sidesteps that constraint entirely.
 *   2. `SUPABASE_SERVICE_ROLE_KEY` — still accepted for callers that run
 *      *inside* the edge runtime (e.g. `api` calling `fix-worker`), where
 *      the env var is auto-injected and guaranteed to match.
 *
 * The check uses constant-time string equality on stable header values and
 * returns a generic 401 so scanners can't distinguish "env missing" from
 * "token mismatched".
 *
 * @returns null when authorized; Response (401) when not — caller returns it.
 */
export function requireServiceRoleAuth(req: Request): Response | null {
  const internalSecret = Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

  if (!internalSecret && !serviceRoleKey) {
    // Logged here, not told to the caller: the body matches a token mismatch.
    log.error('requireServiceRoleAuth: neither MUSHI_INTERNAL_CALLER_SECRET nor SUPABASE_SERVICE_ROLE_KEY is set')
    return new Response(
      JSON.stringify({
        ok: false,
        error: { code: 'UNAUTHORIZED', message: 'Requires valid internal caller token' },
      }),
      { status: 401, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const header = req.headers.get('Authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : header
  if (!token) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: { code: 'UNAUTHORIZED', message: 'Requires valid internal caller token' },
      }),
      { status: 401, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const matches =
    (internalSecret !== undefined && timingSafeEqual(token, internalSecret)) ||
    (serviceRoleKey !== undefined && timingSafeEqual(token, serviceRoleKey))

  if (!matches) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: { code: 'UNAUTHORIZED', message: 'Requires valid internal caller token' },
      }),
      { status: 401, headers: { 'Content-Type': 'application/json' } },
    )
  }
  return null
}

/**
 * Every Mushi-issued API key is minted as `mushi_<hex>` (see
 * `api/routes/project-keys.ts` and `mcp-admin.ts`). A Supabase user JWT is a
 * base64url `eyJ…` string and never carries this prefix, so the prefix is a
 * safe, allocation-free discriminator for "is this bearer token an API key?".
 */
const MUSHI_API_KEY_PREFIX = 'mushi_'

// SHA-256 of a raw API key, lowercase hex — matches how keys are persisted in
// `project_api_keys.key_hash`. It lives in api-key-mint.ts, next to the
// minter, so `apiKeyAuth`, `adminOrApiKey` and every minter share one hash.

/**
 * SDK heartbeat: how recent must `last_seen_at` be for a key before we skip
 * a redundant heartbeat write. It gives operators "we just saw your SDK"
 * feedback on the dashboard without making every
 * report-batch submission contend on the same row.
 */
// 5 min since 2026-11-29 (was 30 s: up to 120 PATCHes an hour per busy key,
// ~140 an hour in all). Every reader works in days ("checked in today", "quiet
// for 2 d", setup's "never checked in"), and a key's first check-in still
// writes at once (`last_seen_at.is.null`). This is a write throttle only: the
// key lookup and its 30 s cache (API_KEY_CACHE_MS) are unchanged.
const SDK_HEARTBEAT_THROTTLE_MS = 5 * 60_000

/**
 * Truncate User-Agent values before they hit the DB. Some SDKs append
 * verbose plugin lists; cap at a sensible width to keep rows small.
 */
const MAX_HEARTBEAT_UA_LEN = 512

/**
 * Record an SDK heartbeat on `project_api_keys` after a successful API-key
 * auth. The heartbeat is the canonical "is the SDK reaching this backend"
 * signal that drives the `sdk_installed` step in /v1/admin/setup. It
 * replaces the old "wait for a non-admin report" heuristic which falsely
 * flagged correctly-installed SDKs as missing whenever (a) no real bug had
 * been triggered yet or (b) the SDK was talking to a different backend
 * than the admin (cross-env mismatches like local vs cloud Supabase).
 *
 * Three guarantees:
 *   1. Fire-and-forget. Auth has already succeeded; any heartbeat write
 *      failure is swallowed so the SDK request still completes.
 *   2. Throttled. We only update when `last_seen_at` is null or older
 *      than the throttle window. The conditional WHERE clause runs
 *      server-side so even concurrent SDK calls converge cheaply.
 *   3. Bounded payload. UA is truncated; origin/host come straight from
 *      headers we already trust. None of these fields contain user data.
 */
export const MUSHI_SDK_PACKAGE_HEADER = 'X-Mushi-SDK-Package'
export const MUSHI_SDK_VERSION_HEADER = 'X-Mushi-SDK-Version'

/**
 * Keys this worker sent a heartbeat write for in the last throttle window.
 * The conditional UPDATE below already refuses a second write inside the
 * window, but it was still sent on every SDK request: about 7k no-op PATCHes
 * a day on 2026-11-28. Skipping here keeps the server-side guard for writes
 * from other workers.
 */
const heartbeatSent = createTtlCache<true>(SDK_HEARTBEAT_THROTTLE_MS, 5_000)

function recordSdkHeartbeat(opts: {
  db: ReturnType<typeof getServiceClient>
  keyHash: string
  /** The key row read (or cached) for this request; browser_seen_at is set on it once written. */
  keyRow: Pick<ApiKeyRow, 'browser_seen_at'>
  projectId: string | null
  origin: string | null
  userAgent: string | null
  endpointHost: string | null
  sdkPackage?: string | null
  sdkVersion?: string | null
}): void {
  const { db, keyHash, keyRow, projectId, origin, userAgent, endpointHost, sdkPackage, sdkVersion } = opts

  // Sticky: once a page has sent this key it is public, and a later
  // origin-less call must not clear that (last_seen_origin below would).
  // Read by mcpKeyBrowserExposure. Sent only while the row read has it unset:
  // it fired on every browser request before (4.7k no-op PATCHes a day).
  if (origin && !keyRow.browser_seen_at) {
    const seenAt = new Date().toISOString()
    keyRow.browser_seen_at = seenAt
    void db
      .from('project_api_keys')
      .update({ browser_seen_at: seenAt })
      .eq('key_hash', keyHash)
      .is('browser_seen_at', null)
      .then(() => {}, () => {})
  }

  if (heartbeatSent.get(keyHash)) return
  heartbeatSent.set(keyHash, true)

  const cutoffIso = new Date(Date.now() - SDK_HEARTBEAT_THROTTLE_MS).toISOString()
  const truncatedUa =
    userAgent && userAgent.length > MAX_HEARTBEAT_UA_LEN
      ? userAgent.slice(0, MAX_HEARTBEAT_UA_LEN)
      : userAgent

  // Two-layer race guard: the .or() filter lets concurrent first-time
  // requests both update (no row gets stuck), and the throttle filter
  // collapses subsequent in-window writes into the first one.
  void db
    .from('project_api_keys')
    .update({
      last_seen_at: new Date().toISOString(),
      last_seen_origin: origin,
      last_seen_user_agent: truncatedUa,
      last_seen_endpoint_host: endpointHost,
    })
    .eq('key_hash', keyHash)
    .or(`last_seen_at.is.null,last_seen_at.lt.${cutoffIso}`)
    .select('id, owner_user_id, last_seen_at')
    .then((result) => {
      const row = result.data?.[0]
      // Only when this write landed (once per key per window): the
      // observation read + upsert ran on every SDK request before.
      if (row && projectId && sdkPackage && sdkVersion) {
        upsertProjectSdkObservationAsync(db, {
          projectId,
          sdkPackage,
          sdkVersion,
          source: 'heartbeat',
        })
      }
      // Emit sdk_first_heartbeat once per project — the UNIQUE constraint in
      // setup_funnel_events absorbs any concurrent or duplicate emits.
      if (projectId && row) {
        void emitFunnelEvent(db, {
          userId: row.owner_user_id ?? null,
          projectId,
          eventName: 'sdk_first_heartbeat',
          dedupKey: projectId, // once per project, not per key
          source: 'api',
          metadata: { key_id: row.id, origin, sdk_package: sdkPackage, sdk_version: sdkVersion },
        })
      }
    }, () => {
      // Swallow — never fail the auth path on a heartbeat write.
    })
}

/**
 * Per-origin check-ins (project_api_key_origins, plan-simplicity Phase 0).
 *
 * last_seen_origin above keeps only the latest origin, so a key seen live and
 * then from localhost reads "localhost". This keeps one row per (key, kind)
 * with first and last seen, and emits sdk_seen_localhost / sdk_seen_live the
 * first time a project's keys check in from that kind.
 *
 * It must never fail or slow ingest:
 *   - it runs after auth succeeded, detached from the request (keepAlive),
 *     and independent of the 30 s heartbeat update above: a key seen from
 *     localhost and from its live site within 30 s still records both;
 *   - one RPC with its own 2 s timeout; a failure is logged and the
 *     throttle entry released so the next check-in retries;
 *   - throttled to one write per (key, kind) per 5 minutes per isolate (the
 *     RPC repeats the window across isolates);
 *   - if the table or function is missing (an edge deploy that landed
 *     before the migration), the isolate stops trying after one warning.
 */
const ORIGIN_WRITE_GAP_MS = 5 * 60_000
const ORIGIN_WRITE_TIMEOUT_MS = 2_000
const originWriteThrottle = new OriginWriteThrottle(ORIGIN_WRITE_GAP_MS, 10_000)
let originWritesUnavailable = false
/** Undefined function (PostgREST), undefined table / function (Postgres). */
const MISSING_OBJECT_CODES: ReadonlySet<string> = new Set(['PGRST202', 'PGRST205', '42P01', '42883'])

function recordSdkOrigin(opts: {
  db: ReturnType<typeof getServiceClient>
  keyId: string | null | undefined
  origin: string | null
  userAgent: string | null
  sdkPackage: string | null
}): void {
  const { db, keyId } = opts
  if (originWritesUnavailable || !keyId) return
  const { kind, sample } = classifySdkOrigin({ origin: opts.origin, userAgent: opts.userAgent, sdkPackage: opts.sdkPackage })
  if (!originWriteThrottle.shouldWrite(keyId, kind, Date.now())) return

  keepAlive((async () => {
    const { data, error } = await db
      .rpc('record_api_key_origin', {
        p_key_id: keyId,
        p_origin_kind: kind,
        p_origin_sample: sample,
        p_min_gap_seconds: ORIGIN_WRITE_GAP_MS / 1000,
      })
      .abortSignal(AbortSignal.timeout(ORIGIN_WRITE_TIMEOUT_MS))
    if (error) {
      originWriteThrottle.forget(keyId, kind)
      if (error.code && MISSING_OBJECT_CODES.has(error.code)) {
        originWritesUnavailable = true
        log.warn('sdk-origin: record_api_key_origin is missing; per-origin check-ins are off in this isolate', { code: error.code })
        return
      }
      log.warn('sdk-origin: check-in write failed', { keyId, kind, code: error.code, error: error.message })
      return
    }
    const row = (Array.isArray(data) ? data[0] : data) as
      | { project_id?: string | null; first_for_project?: boolean | null }
      | null
      | undefined
    if (!row?.first_for_project || !row.project_id) return
    const step = funnelStepForOriginKind(kind)
    if (!step || !funnelStepMemo.claim(step, row.project_id)) return
    await emitFunnelStep(db, {
      step,
      projectId: row.project_id,
      properties: { origin_kind: kind, key_id: keyId },
    })
  })().catch((err: unknown) => {
    originWriteThrottle.forget(keyId, kind)
    log.warn('sdk-origin: check-in write failed', { keyId, kind, error: err instanceof Error ? err.message : String(err) })
  }))
}

/**
 * Best-effort host extraction from a request URL. Hono guarantees
 * `c.req.url` is well-formed, but Edge Functions can be invoked with a
 * malformed URL during local dev, so we fail closed to null.
 */
function extractEndpointHost(url: string): string | null {
  try {
    return new URL(url).host || null
  } catch {
    return null
  }
}

/**
 * RFC 4122 UUID format check — used to reject obviously bogus
 * `X-Mushi-Org-Id` values *before* we hand them to Postgres. Without
 * this guard a bad header turns into a `22P02 invalid input syntax for
 * type uuid` error in pg, which (a) wastes a round-trip and (b)
 * pollutes error telemetry with noise that's clearly client-side.
 *
 * Loose hex-quad pattern; we don't validate version/variant bits because
 * the database CHECK constraints already do.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Fire-and-forget activity heartbeat for `(org_id, user_id)` pairs.
 *
 * Why this exists: every annual seat audit and every "who's actually
 * using their paid seat" question needs to walk back from the API's
 * authenticated request stream to a per-member timestamp. Without it,
 * admins guessing at activity from `created_at` end up paying for
 * dormant seats and underestimating power users — both of which
 * surface as bad calls in support tickets.
 *
 * Three properties this implementation guarantees:
 *
 *   1. Coalesced. The actual UPDATE only fires when the row is stale
 *      by ≥ 5 minutes (enforced inside `private.touch_org_member_activity`).
 *      A user firing 100 requests in an hour generates ~12 row writes,
 *      not 100 — so MVCC bloat, replication lag, and the
 *      `(organization_id, last_active_at DESC)` index stay bounded
 *      regardless of org size or chattiness.
 *
 *   2. Fire-and-forget. The heartbeat runs after auth has already
 *      succeeded; any failure (DB unavailable, RPC missing, network
 *      blip) is swallowed so the user's request still completes.
 *      The cost of a missed heartbeat is "the next request reconciles
 *      it" — never a user-visible failure.
 *
 *   3. Validated. The org-id header is shape-checked before reaching
 *      Postgres so bad clients can't generate noisy 22P02 errors that
 *      drown signal in error telemetry.
 *
 * Called from {@link jwtAuth} once per authenticated admin request,
 * which already has both `userId` (from the JWT) and `X-Mushi-Org-Id`
 * (set by the admin SPA's `apiFetch` for every org-scoped call).
 */
/**
 * (org, user) pairs this worker already sent a touch for in the last
 * ORG_ACTIVITY_WINDOW_MS. The RPC itself writes at most once per 5 min, but
 * it was still called on every console request: 2,307 calls in 12 h on
 * 2026-11-29/30, 1,216 of them from nav-meta alone, while only ~460
 * distinct (worker, user) pairs served those requests.
 *
 * Staleness bound: a skipped call can delay `last_active_at` by at most one
 * window (5 min) beyond the database's own 5-min coalescing, so at most
 * ~10 min in all. Every reader works in days (seat audits, "active this
 * week"). A failed call forgets its key, so the next request retries.
 */
const ORG_ACTIVITY_WINDOW_MS = 5 * 60_000
const orgActivitySent = createTtlCache<true>(ORG_ACTIVITY_WINDOW_MS, 5_000)

function recordOrgMemberActivity(opts: {
  db: ReturnType<typeof getServiceClient>
  orgId: string
  userId: string
}): void {
  const { db, orgId, userId } = opts
  if (!UUID_RE.test(orgId) || !UUID_RE.test(userId)) return
  const key = `${orgId}:${userId}`
  if (orgActivitySent.get(key)) return
  orgActivitySent.set(key, true)

  void db
    .rpc('touch_org_member_activity', { p_org_id: orgId, p_user_id: userId }, { count: 'exact' })
    .then((res) => {
      // Coalesced UPDATE — no return value needed. An error comes back as
      // a value from supabase-js, not a rejection: forget the key either way.
      if (res?.error) orgActivitySent.delete(key)
    }, () => {
      // Best-effort: never fail an authenticated request because a
      // metadata heartbeat couldn't write. Sentry already breadcrumbs
      // the underlying RPC failure separately.
      orgActivitySent.delete(key)
    })
}

/**
 * Active key rows by key hash, per worker, for API_KEY_CACHE_MS.
 *
 * Every SDK, CLI, MCP and worker request read its key row: about 12.7k
 * PostgREST reads a day on 2026-11-28, about 8 requests per `api` worker.
 * Security cost, on purpose: revoking a key, or changing its scopes or
 * project limit, reaches a worker that already read it within 30 s (a worker
 * lives at most 400 s). Only an active row is kept. A miss and a failed read
 * are never cached, so a new key works at once and an outage is not
 * remembered.
 */
const API_KEY_CACHE_MS = 30_000
const apiKeyRows = createTtlCache<ApiKeyRow>(API_KEY_CACHE_MS, 2_000)

/**
 * A call that needs a write scope (merge, dispatch, change settings, run a
 * worker) uses a key row read at most this long ago (ADR 0088), so a revoked
 * or narrowed key stops writing within 2 s instead of 30 s. Read-only calls
 * and SDK ingest keep API_KEY_CACHE_MS.
 */
export const WRITE_KEY_MAX_AGE_MS = 2_000
const WRITE_SCOPES: ReadonlySet<string> = new Set(['mcp:write', 'fixes:merge', 'fixes:dispatch', 'worker:run', 'ops:write', 'runner:write', 'voice:write', 'videos:write'])

/** Whether a route's accepted scopes include a write scope (the key row must then be fresh). */
export function needsFreshKeyRow(accepted: readonly string[]): boolean {
  return accepted.some((s) => WRITE_SCOPES.has(s))
}

// One select for both middlewares, so one cached row serves either. A
// left-join (`projects(name)` not `projects!inner(name)`) keeps org-scoped
// keys (project_id = NULL).
const API_KEY_COLUMNS =
  'id, key_prefix, project_id, is_org_scoped, allowed_project_ids, is_active, scopes, owner_user_id, last_seen_origin, browser_seen_at, expires_at, projects(name)'
/** The same without expires_at, for a database before migration 20261202280000 (42703 = no such column). */
const API_KEY_COLUMNS_NO_EXPIRY = API_KEY_COLUMNS.replace(', expires_at', '')

async function lookupActiveKeyRow(keyHash: string, opts: { maxAgeMs?: number } = {}): Promise<ApiKeyRow | null | 'unavailable'> {
  const now = Date.now()
  const hit = apiKeyRows.get(keyHash, now)
  if (hit && (opts.maxAgeMs === undefined || now - hit.at <= opts.maxAgeMs)) return keyRowExpired(hit.value) ? null : hit.value
  const read = (columns: string) =>
    getServiceClient().from('project_api_keys').select(columns).eq('key_hash', keyHash).eq('is_active', true).single()
  let { data, error } = await read(API_KEY_COLUMNS)
  if ((error as { code?: string } | null)?.code === '42703') ({ data, error } = await read(API_KEY_COLUMNS_NO_EXPIRY))
  if (error && !isNoRow(error)) return 'unavailable'
  if (!data) {
    // Revoked since it was cached: read-only calls on this worker see it too.
    apiKeyRows.delete(keyHash)
    return null
  }
  const row = data as unknown as ApiKeyRow
  if (keyRowExpired(row)) return null
  apiKeyRows.set(keyHash, row)
  return row
}

async function lookupActiveApiKey(apiKey: string, opts: { maxAgeMs?: number } = {}): Promise<ApiKeyRow | null | 'unavailable'> {
  return lookupActiveKeyRow(await hashApiKey(apiKey), opts)
}

/**
 * Scopes an agent holds (the CLI, MCP): refused when the key has been seen in
 * a browser. fixes:merge and fixes:dispatch are agent scopes too (ADR 0088).
 */
const isAgentScope = (scope: McpScope): boolean =>
  scope === 'mcp:read' || scope === 'mcp:write' || scope === 'fixes:merge' || scope === 'fixes:dispatch'

/** True iff the key's scopes satisfy ANY of the accepted scopes (mcp:write implies mcp:read). */
export function keyGrantsAnyScope(scopes: string[], accepted: readonly McpScope[]): boolean {
  return accepted.some((s) => scopes.includes(s) || (s === 'mcp:read' && scopes.includes('mcp:write')))
}

/**
 * True iff the key was minted for an agent (the CLI or MCP: mcp:read or
 * mcp:write). The SDK key carries report:write only because it ships inside
 * the host app (web bundle, APK, IPA), so it is public even when no browser
 * has ever sent it — a native app sends no Origin.
 */
export function keyHasAgentScope(scopes: readonly string[]): boolean {
  return keyGrantsAnyScope([...scopes], ['mcp:read'])
}

/**
 * The 403 text for a key without the scope a route needs. fixes:merge and
 * fixes:dispatch (ADR 0088) say exactly where an owner turns them on.
 */
export function insufficientScopeMessage(scopes: readonly string[], accepted: readonly string[]): string {
  const have = scopes.length ? scopes.map((s) => `"${s}"`).join(', ') : 'no scopes'
  const wanted = accepted.length === 1 ? `"${accepted[0]}"` : `one of ${accepted.map((s) => `"${s}"`).join(', ')}`
  if (accepted.includes('fixes:merge') || accepted.includes('fixes:dispatch')) {
    const merge = accepted.includes('fixes:merge')
    const toggle = merge ? 'Can ask to merge' : 'Can ask to start fixes'
    return (
      `This API key has ${have} but ${merge ? 'merging a fix' : 'starting a fix agent'} needs ${wanted}, which mcp:write does not include. ` +
      `A project owner or admin can turn it on: console → Manage apps → your app → Keys → "${toggle}" on this key` +
      (merge ? '. ' : ' (or run `mushi login --upgrade-scope` for a new CLI key that has it). ') +
      `A person still approves each ${merge ? 'merge' : 'fix'} in the console.`
    )
  }
  return (
    `This API key has ${have} but this needs ${wanted}. ` +
    'From the CLI, run `mushi login --upgrade-scope` (add `--project-id <id>` for another app); in the console, create a key with that scope on Connect.'
  )
}

async function authenticateApiKey(
  c: Context,
  apiKey: string,
  requiredScope: McpScope | readonly McpScope[],
): Promise<Response | null> {
  const accepted: readonly McpScope[] = Array.isArray(requiredScope) ? requiredScope : [requiredScope as McpScope]
  const keyRow = await lookupActiveApiKey(apiKey, needsFreshKeyRow(accepted) ? { maxAgeMs: WRITE_KEY_MAX_AGE_MS } : {})
  if (keyRow === 'unavailable') return authError(c, 'AUTH_UNAVAILABLE', KEY_CHECK_UNAVAILABLE, 503)
  if (!keyRow) {
    return authError(c, 'INVALID_API_KEY', 'Invalid or revoked API key')
  }

  const scopes = keyRow.scopes ?? []
  if (!keyGrantsAnyScope(scopes, accepted)) {
    return authError(c, 'INSUFFICIENT_SCOPE', insufficientScopeMessage(scopes, accepted), 403)
  }

  if (accepted.some(isAgentScope)) {
    const exposed = refuseBrowserExposedMcpKey(c, keyRow)
    if (exposed) return exposed
  }

  // The key's own request bucket (determinism T2); off unless PER_USER_REQUEST_BUCKET is set.
  // The SDK ingest path (apiKeyAuth) is not bucketed here: one public key serves every end user
  // of an app, and ingest has its own quota.
  if (keyRow.id) {
    const throttled = await requestBucketDenial(c, { type: 'key', id: keyRow.id })
    if (throttled) return throttled
  }

  const ownerId = keyRow.owner_user_id
  if (!ownerId) {
    return authError(
      c,
      'KEY_NOT_MIGRATED',
      'API key is missing owner metadata. Rotate the key to regenerate it.',
    )
  }

  const isOrgScoped = keyRow.is_org_scoped ?? false

  c.set('userId', ownerId)
  // For org-scoped keys project_id is null; routes that need a specific project
  // should read X-Mushi-Project-Id header and verify ownership via enumerateAccessibleProjectIds.
  c.set('projectId', keyRow.project_id ?? null)
  c.set('projectName', keyRow.projects?.name ?? (isOrgScoped ? 'Account' : 'Unknown'))
  c.set('apiKeyScopes', scopes)
  c.set('authMethod', 'apiKey')
  c.set('isOrgScopedKey', isOrgScoped)
  // Read by runAfterApiKey: an account key limited to some projects runs the
  // rest of the request inside that limit (key-project-scope.ts).
  c.set(
    'keyAllowedProjectIds',
    isOrgScoped && Array.isArray(keyRow.allowed_project_ids) ? keyRow.allowed_project_ids : null,
  )
  if (keyRow.id) c.set('apiKeyId', keyRow.id)
  if (keyRow.key_prefix) c.set('apiKeyPrefix', keyRow.key_prefix)
  applyLogContext(c, {
    authMethod: 'apiKey',
    projectId: keyRow.project_id ?? undefined,
    userId: ownerId,
    apiKeyId: keyRow.id,
    apiKeyPrefix: keyRow.key_prefix ?? undefined,
  })
  return null
}

/**
 * Middleware: validate API key from X-Mushi-Api-Key header.
 * Sets projectId and projectName on the Hono context. Records an SDK
 * heartbeat on the matched key (see {@link recordSdkHeartbeat}).
 *
 * Used for SDK ingestion paths (report submission, notifications). Callers
 * that need admin semantics should use {@link adminOrApiKey} instead — it
 * accepts either an API key OR a user JWT and enforces scope.
 */
export async function apiKeyAuth(c: Context, next: Next) {
  const apiKey = c.req.header('X-Mushi-Api-Key')

  if (!apiKey) {
    return authError(c, 'MISSING_API_KEY', 'X-Mushi-Api-Key header required')
  }

  const db = getServiceClient()
  const keyHash = await hashApiKey(apiKey)

  const keyRow = await lookupActiveKeyRow(keyHash)
  if (keyRow === 'unavailable') return authError(c, 'AUTH_UNAVAILABLE', KEY_CHECK_UNAVAILABLE, 503)
  if (!keyRow) {
    // An app still sending a revoked key (UW-KEY): Home says so instead of "never used".
    const stamp = noteRevokedKeyUse(db as never, keyHash)
    if (stamp) keepAlive(stamp)
    return authError(c, 'INVALID_API_KEY', 'Invalid or revoked API key')
  }

  // Org-scoped keys are for MCP/admin use only; they cannot ingest SDK events
  // without an explicit project scope. This keeps the SDK ingest path predictable.
  if (keyRow.is_org_scoped) {
    return authError(
      c,
      'ORG_KEY_NOT_ALLOWED',
      'Org-scoped keys cannot be used for SDK ingest. Use a project-scoped key.',
      403,
    )
  }

  // Skip the heartbeat stamp for the ingest-setup diagnostic route: its
  // pollers (`mushi connect --wait`, `mushi doctor --ingest`, MCP
  // diagnose_setup mode=ingest) authenticate with the same SDK key but are NOT the
  // SDK — stamping last_seen_at here would make the route's own
  // "SDK heartbeat" step self-satisfy from the second poll onward. The runner
  // ingest (Plan 022) is not the SDK either: a runner key pushing heartbeats
  // must not make the project read "SDK installed".
  // An ops key (POST /v1/ops/events) is a server's key, not the SDK either,
  // and neither is CI posting scanner results (POST /v1/security/results, ADR 0074).
  // The CLI says who it is: a test report sent from a terminal proves the key,
  // not the app, and it must not take the app's next check-in slot. A terminal
  // sends no page address; a page that claims to be the CLI is still recorded.
  const fromCli = Boolean(c.req.header('X-Mushi-Cli-Version')) && !c.req.header('Origin') && !c.req.header('Referer')
  if (!c.req.path.endsWith('/ingest-setup') && !c.req.path.endsWith('/ingest/runner') && !c.req.path.endsWith('/ops/events') && !c.req.path.endsWith('/security/results') && !fromCli) {
    const sdkPackage = c.req.header(MUSHI_SDK_PACKAGE_HEADER) ?? null
    const sdkVersion = c.req.header(MUSHI_SDK_VERSION_HEADER) ?? null
    const origin = c.req.header('Origin') ?? c.req.header('Referer') ?? null
    const userAgent = c.req.header('User-Agent') ?? null
    recordSdkHeartbeat({
      db,
      keyHash,
      keyRow,
      projectId: keyRow.project_id,
      origin,
      userAgent,
      endpointHost: extractEndpointHost(c.req.url),
      sdkPackage,
      sdkVersion,
    })
    recordSdkOrigin({ db, keyId: keyRow.id, origin, userAgent, sdkPackage })
  }

  c.set('projectId', keyRow.project_id ?? undefined)
  c.set('projectName', keyRow.projects?.name ?? 'Unknown')
  c.set('apiKeyScopes', keyRow.scopes ?? [])
  // Read by requireApiKeyScope for agent scopes (see mcpKeyBrowserExposure).
  c.set('apiKeyBrowserSignals', {
    last_seen_origin: keyRow.last_seen_origin ?? null,
    browser_seen_at: keyRow.browser_seen_at ?? null,
  })
  if (keyRow.id) c.set('apiKeyId', keyRow.id)
  if (keyRow.key_prefix) c.set('apiKeyPrefix', keyRow.key_prefix)
  applyLogContext(c, {
    authMethod: 'apiKey',
    projectId: keyRow.project_id ?? undefined,
    apiKeyId: keyRow.id,
    apiKeyPrefix: keyRow.key_prefix ?? undefined,
  })
  // A changing request checks project access afresh (request-write-scope.ts).
  await runAsKeyRequest(() => runForRequestMethod(c.req.method, () => next()))
}

/**
 * Middleware factory: after {@link apiKeyAuth}, require the key to carry a
 * scope. apiKeyAuth itself accepts ANY active project key, because the public
 * SDK key (report:write only, shipped in every customer's browser bundle) must
 * reach the ingest routes. Routes that read or change a project's reports on
 * the owner's behalf — the CLI/MCP `/v1/sync/*` family — must also sit behind
 * this, or any key lifted from a public bundle can list every report, change
 * statuses and reply to end users as the team (live until 2026-09-21).
 *
 * `mcp:write` implies `mcp:read`, as everywhere else.
 */
export function requireApiKeyScope(scope: McpScope) {
  return async (c: Context, next: Next) => {
    const scopes = (c.get('apiKeyScopes') as string[] | undefined) ?? []
    if (!keyGrantsAnyScope(scopes, [scope])) {
      return authError(
        c,
        'INSUFFICIENT_SCOPE',
        `API key is missing required scope "${scope}". Public SDK keys (report:write) cannot use this route; ` +
          'use a key minted for the CLI or MCP, or upgrade this one with `mushi login --upgrade-scope`.',
        403,
      )
    }
    // ops:write is a server-side key too: a page that sends it has published it.
    if (isAgentScope(scope) || scope === 'ops:write') {
      const signals = (c.get('apiKeyBrowserSignals') as
        | { last_seen_origin: string | null; browser_seen_at: string | null }
        | undefined) ?? { last_seen_origin: null, browser_seen_at: null }
      const exposed = refuseBrowserExposedMcpKey(c, signals, scope === 'ops:write')
      if (exposed) return exposed
    }
    await next()
  }
}

/** A JSON Web Key Set as `auth.getClaims` takes it. */
type Jwks = { keys: Array<Record<string, unknown>> }

/** The part of the supabase-js auth client `verifyUserToken` uses. */
export interface ClaimsVerifier {
  getClaims(
    jwt: string,
    options?: { jwks?: Jwks },
  ): Promise<{ data: { claims: Record<string, unknown> } | null; error: unknown }>
}

let platformJwksCache: { raw: string | undefined; jwks: Jwks | null } | null = null

/**
 * The project's signing keys from the Edge Runtime (`SUPABASE_JWKS`), so a
 * cold isolate can verify a token without fetching the JWKS first. Null when
 * unset or unreadable: getClaims then fetches and caches the JWKS itself.
 * Read lazily: a module-level Deno.env.get aborts permissionless test runs.
 */
function platformJwks(): Jwks | null {
  let raw: string | undefined
  try {
    raw = (globalThis as { Deno?: { env: { get(n: string): string | undefined } } }).Deno?.env.get('SUPABASE_JWKS')
  } catch {
    raw = undefined
  }
  if (platformJwksCache && platformJwksCache.raw === raw) return platformJwksCache.jwks
  let jwks: Jwks | null = null
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown
      const keys = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as { keys?: unknown })?.keys)
          ? (parsed as { keys: unknown[] }).keys
          : null
      if (keys && keys.length > 0) jwks = { keys: keys as Jwks['keys'] }
    } catch {
      jwks = null
    }
  }
  platformJwksCache = { raw, jwks }
  return jwks
}

/**
 * Verify a console user's access token. With the project's asymmetric
 * signing keys (ES256) `getClaims` checks the signature and expiry locally;
 * a legacy HS256 token makes it call GoTrue's /user instead, as before.
 *
 * It replaced a `getUser(token)` GoTrue round trip on every console request.
 * The trade-off: a signed-out session, a deleted user or a banned user keeps
 * working until the token expires (Supabase's default is 1 hour), because
 * nothing asks GoTrue. Routes that must see fresh account state read it
 * themselves (entitlements and requireSuperAdmin call `auth.admin.getUserById`).
 *
 * Only a user token passes: it must carry a `sub` and the `authenticated`
 * role. An anon or service-role token has no user, which getUser rejected too.
 */
export async function verifyUserToken(
  auth: ClaimsVerifier,
  token: string,
  jwks: Jwks | null = platformJwks(),
): Promise<{ id: string; email: string | undefined; aal?: string; amr?: Array<{ method: string; timestamp: number }>; sessionId?: string } | null> {
  try {
    const { data, error } = await auth.getClaims(token, jwks ? { jwks } : undefined)
    if (error || !data?.claims) return null
    const { sub, role, email, aal, amr, session_id } = data.claims
    if (typeof sub !== 'string' || sub.length === 0) return null
    if (role !== 'authenticated') return null
    return {
      id: sub,
      email: typeof email === 'string' ? email : undefined,
      // Assurance level: 'aal2' after a second factor (ADR 0093).
      aal: typeof aal === 'string' ? aal : undefined,
      // How and when this session signed in or verified a factor (R4-2, person-proof.ts reads it).
      amr: Array.isArray(amr)
        ? amr.filter((e): e is { method: string; timestamp: number } => !!e && typeof e.method === 'string' && typeof e.timestamp === 'number').slice(0, 8)
        : undefined,
      sessionId: typeof session_id === 'string' ? session_id : undefined,
    }
  } catch {
    return null
  }
}

/**
 * Middleware: validate Supabase JWT for admin endpoints.
 * Requires authenticated user.
 */
export async function jwtAuth(c: Context, next: Next) {
  const authHeader = c.req.header('Authorization')
  if (!authHeader?.startsWith('Bearer ')) {
    return authError(c, 'MISSING_AUTH', 'Authorization Bearer token required')
  }

  // An in-process sub-request built by a fan-out route (nav-meta) that has
  // already verified this exact token. Keyed by Request identity, so nothing
  // arriving over the network can claim it. The outer request already ran the
  // membership heartbeat, so it is skipped here.
  const preVerified = trustedSubRequestUser(c.req.raw)
  if (preVerified) {
    c.set('userId', preVerified.id)
    c.set('userEmail', preVerified.email ?? undefined)
    c.set('authMethod', 'jwt')
    applyLogContext(c, { authMethod: 'jwt', userId: preVerified.id })
    if (isWriteMethod(c.req.method)) await runForRequestMethod(c.req.method, () => next())
    else await runAsConsoleRead(preVerified.id, () => next())
    return
  }

  const db = getServiceClient()
  const token = authHeader.replace('Bearer ', '')

  // Wave T audit (2026-04-23): token verification throws — not just
  // returns an error — on malformed JWTs, anon-role tokens with no sub
  // claim, and GoTrue timeouts. Pre-fix, every scanner probe and expired
  // admin session turned into a 500 `{"error":"internal"}` via
  // `sentryHonoErrorHandler`, masking real failures and wasting auth
  // bandwidth. verifyUserToken never throws, so unauthenticated / malformed
  // callers get a clean 401 and the sentry handler only fires for genuine
  // server bugs. It verifies locally (getClaims) instead of a GoTrue
  // getUser round trip per request (2026-10-16).
  const user = await verifyUserToken(db.auth as unknown as ClaimsVerifier, token)
  if (!user) {
    return authError(c, 'INVALID_TOKEN', 'Invalid or expired auth token')
  }

  // Per-user request bucket (request-bucket-gate.ts, determinism T2), before any database read.
  // Off unless the operator sets PER_USER_REQUEST_BUCKET. The pre-verified fan-out path above
  // never takes a token: its sub-requests are one action of a person already counted here.
  const throttled = await requestBucketDenial(c, { type: 'user', id: user.id })
  if (throttled) return throttled

  // A member of a team that requires two-step sign-in needs an aal2
  // session for every console call (ADR 0093). Checked before anything else
  // runs for this request.
  const mfaRefused = await mfaDenial(c, db, user.id, user.aal)
  if (mfaRefused) return mfaRefused

  c.set('userId', user.id)
  c.set('userEmail', user.email)
  c.set('authMethod', 'jwt')
  c.set('authAal', user.aal ?? 'aal1')
  c.set('authAmr', user.amr ?? [])
  if (user.sessionId) c.set('authSessionId', user.sessionId)
  applyLogContext(c, { authMethod: 'jwt', userId: user.id })

  // Membership activity heartbeat. The admin SPA stamps every API call
  // with `X-Mushi-Org-Id` for the active workspace; pairing that with
  // the just-verified user gives us a coalesced touch on the right
  // organization_members row. Anonymous routes, project-scoped SDK
  // routes, and management-API calls all skip this naturally because
  // they don't run through jwtAuth.
  const activeOrgId = c.req.header('x-mushi-org-id') ?? c.req.header('X-Mushi-Org-Id') ?? null
  if (activeOrgId) {
    recordOrgMemberActivity({ db, orgId: activeOrgId, userId: user.id })
  }

  // Every console request reads project access afresh; a read shares one lookup
  // (request-access-scope.ts), a changing one asks each time (request-write-scope.ts). A console
  // write can add or remove projects and members, so this worker forgets what it kept for
  // reads (console-write-hooks.ts); other workers follow within their TTL.
  if (!isWriteMethod(c.req.method)) {
    await runAsConsoleRead(user.id, () => next())
    return
  }
  try {
    await runForRequestMethod(c.req.method, () => next())
  } finally {
    consoleWriteHappened()
  }
}

/**
 * Scope required for a route. mcp:write implies mcp:read. `voice:write` is
 * the narrow scope for the phone-resident key behind POST /v1/intake/voice —
 * it grants nothing else, and no other scope implies it. `runner:write` is the
 * same for the key that lives on a CI runner host (POST /v1/ingest/runner,
 * Plan 022): CI jobs run as the runner's user and can read it, so it unlocks
 * that route only, and mcp:write does not imply it. `worker:run` is the key of
 * a local worker (`mushi work --daemon`, ADR 0048): the /v1/worker/* routes,
 * the local follow-up routes, report filing, and recording a fix on a report
 * the worker holds an active claim on (_shared/work-claims.ts). Never merge,
 * settings or keys; mcp:write does not imply it either. `ops:write` is an
 * app server's key for its operational events (POST /v1/ops/events, the Ops
 * hub): that route only, refused from a browser, implied by nothing.
 * `videos:write` is the key Lazycow Studio holds on a person's computer (ADR
 * 0074): the app video routes only (project-videos.ts), implied by nothing.
 */
// fixes:merge / fixes:dispatch (ADR 0088): ask Mushi to merge a fix PR / start
// a fix agent. Not implied by mcp:write; a person approves each one.
export type McpScope = 'mcp:read' | 'mcp:write' | 'voice:write' | 'runner:write' | 'worker:run' | 'ops:write' | 'videos:write' | 'fixes:merge' | 'fixes:dispatch'

interface AdminOrApiKeyOptions {
  /**
   * Scope the API-key caller must hold. JWT callers bypass this check (they
   * are the project owner — scopes only matter for delegated, rotatable
   * credentials). Defaults to 'mcp:read' — read-only admin endpoints.
   */
  scope?: McpScope | readonly McpScope[]
}

/**
 * Middleware: accept either a Supabase user JWT OR a project API key with
 * the required MCP scope. Sets the Hono `userId` context slot either way,
 * so existing admin handlers (which query `projects.owner_id = userId`)
 * work unchanged.
 *
 * Decision rationale:
 *   - API-key auth takes precedence when `X-Mushi-Api-Key` is present so
 *     MCP clients don't have to omit their always-set `Authorization` header.
 *   - For API-key auth we set `userId` to the key's project owner; for JWT
 *     auth it's the authenticated user. Either resolves to the same
 *     `owner_id` projection in admin queries.
 *   - We set `authMethod` so audit logs can distinguish a human console
 *     click from an MCP-issued action.
 *   - Scope implication (`mcp:write` grants `mcp:read`) is handled in SQL
 *     (`api_key_has_scope`) and mirrored here for fast-path checks.
 */
/**
 * Continue an API-key request. A key of one app, and an account key limited to
 * some projects (allowed_project_ids), run the rest of the request inside that
 * limit, so accessibleProjectIds and userCanAccessProject only ever answer with
 * those projects, on every route.
 */
async function runAfterApiKey(c: Context, next: Next): Promise<void> {
  const ownApp = c.get('isOrgScopedKey') ? null : (c.get('projectId') as string | null | undefined)
  const allowed = ownApp ? [ownApp] : (c.get('keyAllowedProjectIds') as string[] | null | undefined)
  const ownerId = c.get('userId') as string | undefined
  if (allowed && ownerId) {
    await runAsKeyRequest(() => runWithKeyProjectScope(ownerId, allowed, () => runForRequestMethod(c.req.method, () => next())))
    return
  }
  await runAsKeyRequest(() => runForRequestMethod(c.req.method, () => next()))
}

export function adminOrApiKey(options: AdminOrApiKeyOptions = {}) {
  const requiredScope: McpScope | readonly McpScope[] = options.scope ?? 'mcp:read'

  return async function middleware(c: Context, next: Next) {
    const explicitKey = c.req.header('X-Mushi-Api-Key')
    const bearer = c.req.header('Authorization')?.startsWith('Bearer ')
      ? c.req.header('Authorization')!.slice(7)
      : null

    if (explicitKey) {
      const authErr = await authenticateApiKey(c, explicitKey, requiredScope)
      if (authErr) return authErr
      await runAfterApiKey(c, next)
      return
    }

    if (bearer && bearer.startsWith(MUSHI_API_KEY_PREFIX)) {
      // Only Mushi-issued keys carry the `mushi_` prefix; a Supabase user JWT
      // never does. Gating on the prefix avoids the wasted `lookupActiveApiKey`
      // DB round-trip on every JWT-authenticated console request and removes
      // the prior double lookup (here + a second one inside authenticateApiKey).
      // An invalid/revoked `mushi_` key now fails closed as 401 INVALID_API_KEY
      // rather than being silently retried as a JWT.
      const authErr = await authenticateApiKey(c, bearer, requiredScope)
      if (authErr) return authErr
      await runAfterApiKey(c, next)
      return
    }

    // Fall through to JWT — keeps existing console flows unchanged.
    return await jwtAuth(c, next)
  }
}

/**
 * Extract the active org ID from the request context.
 * The admin SPA stamps every request with the `X-Mushi-Org-Id` header.
 * Returns null when the header is absent (public / SDK routes).
 */
export function getOrgIdFromContext(c: { req: { header: (k: string) => string | undefined } }): string | null {
  return c.req.header('x-mushi-org-id') ?? c.req.header('X-Mushi-Org-Id') ?? null
}
