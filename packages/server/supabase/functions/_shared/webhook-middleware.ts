/**
 * FILE: packages/server/supabase/functions/_shared/webhook-middleware.ts
 * PURPOSE: Shared middleware for inbound webhook endpoints.
 *
 *          Provides three security layers that every webhook route should
 *          apply BEFORE processing the payload:
 *
 *          1. **Audit logging** — writes a row to `webhook_audit_log` on
 *             every request (pending → accepted/rejected on completion).
 *             Enables after-the-fact intrusion analysis and rate-limit
 *             dashboards in the admin console. Callers MUST resolve every
 *             audit row before returning, or rows accumulate as 'pending'
 *             forever and pollute dashboards.
 *
 *          2. **Replay detection** — checks whether the same
 *             (webhook_source, delivery_id) was previously *accepted* in the
 *             last 24 hours. Prevents replay attacks where an attacker
 *             records and re-submits a valid signed payload. Throws
 *             `ReplayAttackError` on hit. The caller answers 200: a sender
 *             that sees an error sends the delivery yet again. Work that
 *             failed must resolve as 'error' with a 5xx, never 'accepted', or
 *             the retry counts as a replay and is lost. Nor does a request
 *             nobody verified: it resolves as 'rejected_signature', or the
 *             real delivery with its id is lost. Note: this check is
 *             best-effort — two concurrent in-flight requests with the same
 *             delivery_id can both pass (TOCTOU). Downstream processing
 *             should be idempotent regardless.
 *
 *          3. **Per-source rate limiting** — uses an in-memory sliding
 *             window. NOTE: each Supabase edge-function isolate has its own
 *             window, so the effective global budget is
 *             `budget × num_isolates`. For per-source-IP correctness use a
 *             centralized store (Redis / Postgres). The in-memory limiter is
 *             still useful as a cheap brute-force gate and protects each
 *             isolate from runaway load.
 *             - Sentry / GitHub / Jira / PagerDuty: 30 req/min per IP
 *             - Unknown sources: 5 req/min per IP
 *             Throws `RateLimitError` (status 429) on hit.
 *
 * USAGE:
 *   import { createWebhookMiddleware } from '../_shared/webhook-middleware.ts'
 *
 *   const { audit, checkReplay, checkRateLimit } = createWebhookMiddleware('sentry')
 *   const auditRow = await audit(c, body, deliveryId)
 *   try {
 *     checkRateLimit(sourceIp)              // throws 429 if rate-limited
 *     await checkReplay(auditRow.id, deliveryId)  // throws if handled before
 *     // ... process webhook ...
 *     await auditRow.resolve('accepted', 200, Date.now() - t0)
 *   } catch (err) {
 *     if (err instanceof RateLimitError) {
 *       await auditRow.resolve('rejected_rate_limit', 429, Date.now() - t0, err.message)
 *       return c.json({ ok: false, error: err.message }, 429)
 *     }
 *     if (err instanceof ReplayAttackError) {
 *       await auditRow.resolve('rejected_replay', 200, Date.now() - t0, err.message)
 *       return c.json({ ok: true, data: { action: 'duplicate' } })
 *     }
 *     throw err
 *   }
 */

import type { Context } from 'jsr:@hono/hono'
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import { cleanText } from './clean-text.ts'
import { log } from './logger.ts'
import { TWO_MORE_TRIES_MS, dbReadFailure, isTransientDbFailure, isTransientGatewayStatus, logDbFailure, retryTransientRead } from './error-codes.ts'
import { clientIpOf } from './edge-proxy.ts'

type WebhookSource =
  | 'sentry' | 'sentry_seer' | 'github' | 'jira' | 'pagerduty'
  | 'linear' | 'slack' | 'discord' | 'datadog' | 'new_relic'
  | 'honeycomb' | 'opsgenie' | 'cloudwatch' | 'bugsnag' | 'rollbar'
  | 'crashlytics' | 'firebase_analytics' | 'openai' | 'unknown'

type AuditOutcome =
  | 'pending' | 'accepted' | 'rejected_signature'
  | 'rejected_rate_limit' | 'rejected_replay' | 'error'

interface AuditRowHandle {
  /** The UUID of the created audit log row */
  id: string
  /** SHA-256 of the raw body (after the signature, if `audit` got one), the key for `hasAcceptedDuplicate`. */
  bodyHash: string
  /**
   * Finalize the audit log row with the outcome, response status, and duration.
   * Call this on EVERY return path — orphaned 'pending' rows pollute the
   * audit dashboard and block accurate rate-limit accounting.
   */
  resolve(
    outcome: AuditOutcome,
    responseStatus?: number,
    durationMs?: number,
    errorMessage?: string,
  ): Promise<void>
  setProject(projectId: string): Promise<void>
}

// Per-source rate limit budget (requests per 60s per source IP). Tuned to
// the documented event volume of each upstream so we don't reject legitimate
// bursts (CI churn for GitHub, alert storms for PagerDuty, etc.).
const RATE_LIMIT_BUDGET: Record<WebhookSource, number> = {
  sentry: 30,
  sentry_seer: 30,
  github: 60, // GitHub can send many events during a CI run
  jira: 20,
  pagerduty: 20,
  linear: 20,
  slack: 30,
  discord: 30,
  datadog: 20,
  new_relic: 20,
  honeycomb: 20,
  opsgenie: 20,
  cloudwatch: 10,
  bugsnag: 20,
  rollbar: 20,
  crashlytics: 10,
  firebase_analytics: 10,
  openai: 5,
  unknown: 5,
}

// In-memory sliding window for rate limiting.
// Key: `${source}:${sourceIp}` → array of timestamps (ms)
//
// Memory management: every check filters out timestamps outside the window
// before evaluating. When the map exceeds `MAX_RATE_KEYS`, we evict the
// OLDEST (insertion-order) entry on every subsequent insert, regardless of
// whether its window is still active. The evicted IP just starts a fresh
// window on its next request — correctness is not affected; this is a
// memory-bound only.
const rateLimitWindows = new Map<string, number[]>()
const MAX_RATE_KEYS = 10_000

function checkInMemoryRateLimit(source: WebhookSource, sourceIp: string): boolean {
  const key = `${source}:${sourceIp}`
  const now = Date.now()
  const windowMs = 60_000
  const budget = RATE_LIMIT_BUDGET[source] ?? 5

  const hits = (rateLimitWindows.get(key) ?? []).filter((t) => now - t < windowMs)
  if (hits.length >= budget) {
    rateLimitWindows.set(key, hits)
    return false
  }

  hits.push(now)
  rateLimitWindows.set(key, hits)

  // Bounded GC — evict oldest entries when the map grows past the soft cap.
  // Map preserves insertion order so the first key is the least-recently-set.
  if (rateLimitWindows.size > MAX_RATE_KEYS) {
    const firstKey = rateLimitWindows.keys().next().value
    if (firstKey !== undefined) rateLimitWindows.delete(firstKey)
  }
  return true
}

/** Compute SHA-256 of a string and return hex */
async function sha256hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * Extract the best available source IP from CF/proxy headers.
 *
 * Same rule as every other per-IP limit (edge-proxy.ts clientIpOf):
 *   1. CF-Connecting-IP (Cloudflare-set, the actual client IP)
 *   2. the RIGHTMOST X-Forwarded-For hop, the one the nearest proxy added.
 * The leftmost hop and X-Real-IP are whatever the caller sent, so reading
 * them (as before 2026-12-14) let a caller rotate past the rate limit.
 *
 * Returns `null` if none of the headers carry a value that LOOKS like a
 * legitimate IPv4 / IPv6 address. `webhook_audit_log.source_ip` is a
 * Postgres `inet` column — a string like "unknown" or a hostname will
 * cause the audit insert to fail and silently degrade to a no-op handle,
 * which would (a) make those requests invisible to dashboards and (b)
 * collapse all such requests into one shared rate-limit bucket. Returning
 * `null` here surfaces the missing IP cleanly: the audit row records
 * `source_ip = NULL` and the rate-limit key uses `unknown`, which is
 * already accounted for in the budget.
 */
const IPV4_RE = /^(?:25[0-5]|2[0-4]\d|[01]?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|[01]?\d?\d)){3}$/
const IPV6_RE = /^[0-9a-f:]+$/i

function isLikelyIp(value: string): boolean {
  if (!value) return false
  if (IPV4_RE.test(value)) return true
  // IPv6 incl. zone IDs (`fe80::1%eth0`); rough check, the inet column does
  // the strict parsing. We just keep `inet` from rejecting clearly-wrong
  // strings like `unknown` / `internal` / hostnames.
  const stripped = value.split('%')[0] ?? value
  return stripped.includes(':') && IPV6_RE.test(stripped)
}

function extractSourceIp(c: Context): string | null {
  const raw = clientIpOf((n) => c.req.header(n))
  if (!raw) return null
  return isLikelyIp(raw) ? raw : null
}

// Module-level service-client cache. createClient() is lightweight but
// recreating it 3-4× per webhook (audit / replay / resolve) on every request
// added measurable overhead under load. One instance per isolate is safe —
// the supabase-js client is stateless beyond the URL+key and connection pool.
let _serviceClient: SupabaseClient | null = null
function getServiceClient(): SupabaseClient {
  if (_serviceClient) return _serviceClient
  _serviceClient = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )
  return _serviceClient
}

/**
 * Factory that creates per-request middleware helpers for a given webhook source.
 */
export function createWebhookMiddleware(source: WebhookSource, deps: { db?: SupabaseClient } = {}) {
  const db = deps.db ?? getServiceClient()
  /**
   * The replay answer `webhook_audit_open` gave with the row it opened, by row
   * id. checkReplay uses it for that row and delivery id instead of a second
   * count query (2026-11-29: insert + count + patch was three calls a delivery).
   */
  const replayKnown = new Map<string, { deliveryId: string | null; replayed: boolean }>()

  /**
   * Create an audit log row for this request. Returns a handle to finalize
   * the row after processing. Call this before ANY signature verification
   * so that even rejected requests are logged.
   *
   * Pass `signature` for a source where two webhooks with their own secrets
   * can send the same body: the body hash then covers both. Only for a
   * signature that is compared exactly.
   */
  async function audit(
    c: Context,
    rawBody: string,
    deliveryId?: string | null,
    signature?: string,
  ): Promise<AuditRowHandle> {
    const startMs = Date.now()
    const bodyHash = await sha256hex(signature ? `${signature}\n${rawBody}` : rawBody)
    const sourceIp = extractSourceIp(c)

    // project_id is omitted on purpose: the column is nullable, and the route
    // stamps it with setProject() after it knows which project the delivery
    // belongs to. A missing Mushi project is not an insert failure.
    let data: { id: string } | null = null
    let error: { message?: string; code?: string | null } | null = null
    let status = 0
    let opened = false
    try {
      // One call: insert the pending row and read the replay answer.
      const rpc = await db
        .rpc('webhook_audit_open', {
          p_source: source,
          p_delivery_id: deliveryId ?? null,
          p_body_hash: bodyHash,
          p_source_ip: sourceIp,
          p_http_method: c.req.method,
          p_http_path: new URL(c.req.url).pathname,
        })
        .single()
      const row = rpc.data as { id?: string; delivery_replayed?: boolean } | null
      if (!rpc.error && row?.id) {
        data = { id: row.id }
        replayKnown.set(row.id, { deliveryId: deliveryId ?? null, replayed: row.delivery_replayed === true })
        opened = true
      } else if (rpc.error && rpc.error.code !== 'PGRST202') {
        error = rpc.error
        status = rpc.status
        opened = true // a real failure: do not insert a second row
      }
    } catch (err) {
      error = { message: err instanceof Error ? err.message : String(err), code: null }
      opened = true
    }
    // Before migration 20261129050017 the function does not exist (PGRST202).
    if (!opened) {
      try {
        const inserted = await db
          .from('webhook_audit_log')
          .insert({
            webhook_source: source,
            delivery_id: deliveryId ?? null,
            body_hash: bodyHash,
            outcome: 'pending',
            source_ip: sourceIp,
            http_method: c.req.method,
            http_path: new URL(c.req.url).pathname,
          })
          .select('id')
          .single()
        data = inserted.data
        error = inserted.error
        status = inserted.status
      } catch (err) {
        // A thrown client/gateway error is the same class of failure as a
        // returned PostgREST error: the audit row is best-effort.
        error = { message: err instanceof Error ? err.message : String(err), code: null }
      }
    }

    if (error || !data) {
      // Audit insert failure is non-fatal — do NOT block the webhook.
      // A compromised logging system should not take down ingest.
      // "Project not specified." is the Supabase API gateway (no project ref
      // on the host), classified transient in isTransientDbConnectionError so
      // it stays in logs instead of opening a Sentry issue.
      // A gateway 5xx (Cloudflare 520-527, 502-504) or a failed fetch never
      // reached Postgres: a warn, like a pooler reset. Its JSON body often has
      // no `message`, so the status names the failure (MUSHI-MUSHI-SERVER-2R).
      const meta = {
        scope: 'webhook-middleware',
        source,
        delivery_id: deliveryId ?? null,
        status,
        err: error?.message || `HTTP ${status}, no row returned`,
      }
      if (isTransientGatewayStatus(status)) log.warn('audit insert failed', { ...meta, transient: true })
      else logDbFailure(log, 'audit insert failed', error, meta)
      return {
        id: crypto.randomUUID(),
        bodyHash,
        resolve: async () => {},
        setProject: async () => {},
      }
    }

    const rowId = data.id

    return {
      id: rowId,
      bodyHash,
      async resolve(
        outcome: AuditOutcome,
        responseStatus?: number,
        durationMs?: number,
        errorMessage?: string,
      ) {
        const elapsed = durationMs ?? Date.now() - startMs
        const { error } = await retryTransientRead(() => db
          .from('webhook_audit_log')
          .update({
            outcome,
            response_status: responseStatus ?? null,
            duration_ms: elapsed,
            error_message: errorMessage ? cleanText(errorMessage) : null,
          })
          .eq('id', rowId), TWO_MORE_TRIES_MS)
        // The row stays 'pending': a repeat of this delivery is not recognised.
        if (error) log.warn('audit resolve failed', { scope: 'webhook-middleware', rowId, outcome, err: error.message })
      },
      /**
       * Stamp the resolved project onto the audit row once the route knows it
       * (audit() runs before project resolution by design). Lets the console
       * show per-project "last inbound delivery" receipts. Best-effort.
       */
      async setProject(projectId: string) {
        // The radar's webhook_never_delivered check counts deliveries by
        // project_id, so an unstamped row reads as "never delivered". Never
        // block the webhook on it, but say so when it fails.
        const { error } = await db
          .from('webhook_audit_log')
          .update({ project_id: projectId })
          .eq('id', rowId)
        if (error) log.warn('audit setProject failed', { scope: 'webhook-middleware', rowId, err: error.message })
      },
    }
  }

  /**
   * Check for replay attacks. Looks for a row with the same (source, delivery_id)
   * previously *accepted* in the last 24 hours. Throws `ReplayAttackError` if
   * a replay is detected; the caller answers it with 200.
   *
   * Best-effort: two concurrent requests with the same delivery_id can both
   * pass this check (TOCTOU). Downstream processing should be idempotent.
   *
   * Call AFTER audit() but BEFORE processing.
   */
  async function checkReplay(
    currentRowId: string,
    deliveryId?: string | null,
  ): Promise<void> {
    if (!deliveryId) return // No delivery ID = cannot detect replay

    // Answered when the row was opened (webhook_audit_open), for this delivery.
    const known = replayKnown.get(currentRowId)
    if (known && known.deliveryId === deliveryId) {
      if (known.replayed) throw new ReplayAttackError(`Delivery ${deliveryId} already processed`)
      return
    }

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()

    const { count } = await db
      .from('webhook_audit_log')
      .select('id', { count: 'exact', head: true })
      .eq('webhook_source', source)
      .eq('delivery_id', deliveryId)
      .in('outcome', ['accepted'])
      .gte('created_at', since)
      .neq('id', currentRowId)

    if ((count ?? 0) > 0) {
      throw new ReplayAttackError(`Delivery ${deliveryId} already processed`)
    }
  }

  /**
   * True when a delivery with this delivery id, OR with this exact body, was
   * already *accepted* for this source in the last 24 hours (current row
   * excluded). For sources that sign the body but not the delivery-id header,
   * the body hash is the key a caller cannot rotate.
   *
   * Two equality queries rather than one `.or()` filter, so a header value is
   * never spliced into PostgREST filter syntax. A lookup that fails on an
   * outage is tried twice more: GitHub never sends a delivery again by itself.
   * Then it throws, instead of the check silently passing.
   */
  async function hasAcceptedDuplicate(
    currentRowId: string,
    key: { deliveryId?: string | null; bodyHash: string },
  ): Promise<boolean> {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const lookups: Array<['delivery_id' | 'body_hash', string]> = [['body_hash', key.bodyHash]]
    if (key.deliveryId) lookups.unshift(['delivery_id', key.deliveryId])
    for (const [column, value] of lookups) {
      // A normal read, not a HEAD request: the error of a HEAD request has no text.
      const { data, error } = await retryTransientRead(() => db
        .from('webhook_audit_log')
        .select('id')
        .eq('webhook_source', source)
        .eq(column, value)
        .eq('outcome', 'accepted')
        .gte('created_at', since)
        .neq('id', currentRowId)
        .limit(1), TWO_MORE_TRIES_MS)
      if (error) throw dbReadFailure('replay lookup failed', error)
      if ((data ?? []).length > 0) return true
    }
    return false
  }

  /**
   * Enforce per-source-IP rate limit. Uses an in-memory sliding window
   * (cheap, no DB round-trip). Throws `RateLimitError` (status 429) if over
   * budget.
   *
   * Call AFTER audit() but BEFORE signature verification to catch
   * brute-force signature-guessing attacks early.
   *
   * NOTE: per-isolate. Across N isolates the effective budget is N × the
   * documented limit. Use a centralized store for global enforcement.
   *
   * A missing source IP does NOT skip the limiter. Returning early there let
   * any caller who can strip / forge away the proxy headers rotate past the
   * throttle entirely — the one case where the limiter matters most. Those
   * requests share a single `unknown` bucket instead, which is what
   * `extractSourceIp` above already documents as the behaviour and what
   * `extractClientIp` in api/routes/cli-auth.ts does for the public
   * device-auth endpoints. The per-source budget already accounts for it.
   */
  function checkRateLimit(sourceIp: string | null): void {
    if (!checkInMemoryRateLimit(source, sourceIp ?? 'unknown')) {
      throw new RateLimitError(source, RATE_LIMIT_BUDGET[source] ?? 5)
    }
  }

  return { audit, checkReplay, hasAcceptedDuplicate, checkRateLimit }
}

/** What the audit row says when the check for a repeat failed: the status the throw is answered with, and why. */
export function replayCheckFailure(err: unknown): { status: 500 | 503; message: string } {
  const why = err instanceof Error ? err.message : String(err)
  return { status: isTransientDbFailure(err) ? 503 : 500, message: `Could not check for a repeated delivery: ${why}`.slice(0, 300) }
}

/** Thrown when a webhook delivery was already processed within the last 24h */
export class ReplayAttackError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReplayAttackError'
  }
}

/** Thrown when the per-IP rate limit for a webhook source is exceeded */
export class RateLimitError extends Error {
  readonly status = 429
  readonly retryAfterSeconds = 60
  constructor(source: string, budget: number) {
    super(`Rate limit exceeded for ${source}: max ${budget} req/min per IP`)
    this.name = 'RateLimitError'
  }
}
