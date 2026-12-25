/**
 * FILE: packages/server/supabase/functions/_shared/error-codes.ts
 * PURPOSE: Single source of truth for API error codes returned in the
 *          canonical `{ ok: false, error: { code, message } }` envelope.
 *
 * Inspired by packages/cli/src/errors.ts (CliErrorCode). Adding a new code
 * is a deliberate act — prefer reusing an existing code. Keep this list in
 * sync with apps/docs (error catalog) and the OpenAPI Error.code enum via
 * scripts/check-error-codes.mjs.
 *
 * Client-safe rule: codes are stable and machine-readable; never embed
 * Postgres / stack / secret detail in `message`. Use reportError / Sentry
 * for the full diagnostic.
 *
 * NOTES:
 * - isTransientDbConnectionError treats the hosted API gateway body
 *   "Project not specified." as transient infrastructure. A coded SQLSTATE
 *   still reports, including a RAISE that happens to use that sentence.
 */

import { cleanDbDetail, cleanText } from './clean-text.ts'

/** Closed set of well-known API error codes. */
export const API_ERROR_CODES = [
  // Auth / identity
  'MISSING_AUTH',
  'INVALID_TOKEN',
  'MISSING_API_KEY',
  'INVALID_API_KEY',
  'AUTH_UNAVAILABLE',
  'INSUFFICIENT_SCOPE',
  'KEY_NOT_MIGRATED',
  'ORG_KEY_NOT_ALLOWED',
  'KEY_EXPOSED_IN_BROWSER',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'SERVER_MISCONFIGURED',
  'STALE_REQUEST',
  'INVALID_HMAC',
  'BAD_SIGNATURE',
  'IDENTITY_SUBJECT_MISMATCH',

  // Tenant / scope
  'NO_ORG',
  'ORG_REQUIRED',
  'NO_ORGANIZATION',
  'NO_PROJECT',
  'PROJECT_NOT_FOUND',
  'PROJECT_NO_ORG',
  'INVALID_PROJECT_ID',
  'INVALID_ORGANIZATION_ID',

  // Validation / request shape
  'VALIDATION_ERROR',
  'BAD_REQUEST',
  'BAD_BODY',
  'BAD_JSON',
  'INVALID_JSON',
  'INVALID_BODY',
  'INVALID_PAYLOAD',
  'INVALID_INPUT',
  'INVALID_SIGNATURE',
  'MISSING_BODY',
  'MISSING_SIGNATURE',
  'NO_SECRET',
  'METHOD_NOT_ALLOWED',
  'NOT_FOUND',
  'CONFLICT',
  'DUPLICATE',
  'RATE_LIMITED',
  'EXPIRED',
  'INVALID_CONFIRM_TOKEN',
  'UNSUPPORTED_STORAGE_PROVIDER',

  // Reporter, SDK and ingest routes (the public SDK key)
  'MISSING_USER_ID',
  'USER_NOT_FOUND',
  'MISSING_PROJECT_ID',
  'PROJECT_MISMATCH',
  'INVALID_CATEGORY',
  'INVALID_ACTIVITY_BATCH',
  'INVALID_EVENT_BATCH',
  'INVALID_SESSION_EVENT',
  'INVALID_DISCOVERY_EVENT',
  'SERVER_ONLY_ACTION',
  'PAYLOAD_TOO_LARGE',
  'SPAN_TOO_LARGE',
  'MISSING_TRACE',
  'INVALID_TRACE',
  'INGEST_ERROR',
  'EMPTY_REPLY',
  'REPLY_TOO_LONG',
  'INVALID_FEEDBACK_SIGNAL',
  'ALREADY_APPLIED',
  'NOT_REOPENABLE',
  'EMAIL_NOT_AVAILABLE',
  'EMAIL_SEND_FAILED',
  'PUSH_NOT_AVAILABLE',
  'RATE_LIMIT_UNAVAILABLE',
  'END_USER_RESOLVE_FAILED',
  'CONSENT_WRITE_FAILED',
  'EXPORT_FAILED',
  'LEGAL_HOLD',
  'EMPTY_MESSAGE',
  'ASSISTANT_DISABLED',
  'ASSISTANT_ERROR',
  'ASSISTANT_NEEDS_KEY',
  'ASSISTANT_UNAVAILABLE',

  // Persistence
  'DB_ERROR',
  'RPC_ERROR',
  'INSERT_FAILED',
  'UPDATE_FAILED',
  'DELETE_FAILED',

  // Upstream / integrations
  'NETWORK_ERROR',
  'TIMEOUT',
  'UPSTREAM_ERROR',
  'GITHUB_ERROR',
  'GH_SECRETS_FORBIDDEN',
  'GH_NOT_CONNECTED',
  'LLM_ERROR',
  'LLM_UNAVAILABLE',
  'ALL_KEYS_EXHAUSTED',
  'SECRET_DETECTED',

  // Entitlement
  'FEATURE_NOT_IN_PLAN',
  'PLAN_UPGRADE_REQUIRED',
  'QUOTA_EXCEEDED',
  'VOICE_INTAKE_DISABLED',

  // Transport / platform
  'CLIENT_CLOSED_REQUEST',
  'INTERNAL',
  'INTERNAL_ERROR',
  'HTTP_ERROR',
] as const

export type ApiErrorCode = (typeof API_ERROR_CODES)[number]

const CODE_SET: ReadonlySet<string> = new Set(API_ERROR_CODES)

export function isApiErrorCode(value: string): value is ApiErrorCode {
  return CODE_SET.has(value)
}


/**
 * Classify a Supabase/Postgres error as a transient infrastructure failure
 * (pooler reset, Cloudflare 522 origin timeout) versus a genuine
 * application-level DB error.
 *
 * Transient failures MUST NOT be reported to Sentry as exceptions — they
 * are external infra noise that self-resolves and would regress repeatedly
 * (the same pattern fixed in sentryHonoErrorHandler for client-abort errors).
 * Log them to Supabase Logs instead so they remain queryable without polluting
 * the error budget.
 *
 * SAFETY: the overriding requirement is to NEVER silence a real bug. The gate is
 * therefore biased toward reporting — a genuine coded SQLSTATE is never routed to
 * logs by message matching, and the message patterns are anchored to specific
 * pooler/Cloudflare signatures rather than broad tokens (a bare "522" or
 * "connection refused" would false-match IDs, values, or persistent misconfig).
 * The one exception is the 5-letter prefix `PGRST` on the gateway body below:
 * that prefix is not a SQLSTATE.
 *
 * Classification order:
 *   1. Hosted gateway body "Project not specified." with no SQLSTATE, or with
 *      the non-state prefix `PGRST`, is transient.
 *   2. Valid SQLSTATE present → transient ONLY for the connection_exception
 *      family (class 08) and 57P03 cannot_connect_now. Every other coded error
 *      (42703 undefined_column, P0001 raise_exception, 53300 too_many_connections,
 *      57014 statement_timeout, XX000, …) is a REAL error and always reported.
 *   3. PostgREST PGRST002 (it could not load its schema cache from the database
 *      and is retrying) is transient. Other PGRST codes are not: PGRST202 and
 *      PGRST204 also mention "the schema cache", but they mean a function or
 *      column is missing, which is a real bug.
 *   4. No SQLSTATE (socket-level failures carry none) → match specific transient
 *      transport signatures only.
 *
 * Pattern sources:
 *   - "delayed connect error: 111" / "upstream connect error" — Supabase pooler
 *     cold-start or transient reset (Supabase Discussions #26769).
 *   - Cloudflare / gateway HTML (body starts with `<!DOCTYPE` or `<html`, or
 *     names "Error code 502/503/504/520-527", "502 Bad Gateway", …). The raw
 *     page leaks into PostgREST error.message (MUSHI-61dfa948). 525-527 are
 *     the same gateway class as 520-524 (isTransientGatewayStatus). An empty
 *     body carries no HTML, so the status has to be copied into the message
 *     (annotateEmptyGatewayError) before this match can see it.
 *   - "Could not query the database for the schema cache. Retrying." — the
 *     PGRST002 message, matched verbatim for callers that kept only the text
 *     (MUSHI-MUSHI-SERVER-1M).
 *   - "Project not specified." — hosted API gateway plain-text 400 when it
 *     cannot route the request (Cloudflare / upstream). postgrest-js stores
 *     a non-JSON body as `{ message }` with no code, or with the 5-letter
 *     prefix `PGRST`, which is not a SQLSTATE.
 */

/**
 * True when `message` is an upstream HTML/gateway page rather than a Postgres
 * error. A bare "502" or "522" does not match — those show up in real values.
 */
export function isHtmlGatewayDbMessage(message: string | null | undefined): boolean {
  const lower = (message ?? '').replace(/^\uFEFF/, '').trim().toLowerCase()
  if (!lower) return false
  if (lower.startsWith('<!doctype') || lower.startsWith('<html') || lower.includes('<!doctype')) return true
  if (/\berror code:?\s*(?:50[234]|52[0-7])\b/.test(lower)) return true
  if (/\b502 bad gateway\b/.test(lower)) return true
  if (/\b503 service (?:temporarily )?unavailable\b/.test(lower)) return true
  if (/\b504 gateway time/.test(lower)) return true
  if (/\b52[0-7]:\s*(?:connection timed out|web server|origin is unreachable|a timeout occurred|ssl handshake failed)/.test(lower)) {
    return true
  }
  return false
}

/**
 * Text safe to log or attach to a Sentry exception. Gateway HTML collapses to
 * a title summary so the page body never becomes the issue message.
 */
export function dbDiagnosticMessage(message: string | null | undefined): string {
  const raw = message ?? ''
  if (!isHtmlGatewayDbMessage(raw)) return cleanText(raw).slice(0, 500)
  const title = /<title[^>]*>([^<]{1,160})/i.exec(raw)?.[1]?.replace(/\s+/g, ' ').trim()
  if (title) return `[upstream gateway error] ${title}`.slice(0, 500)
  if (!raw.includes('<')) return `[upstream gateway error] ${raw.trim()}`.slice(0, 500)
  return '[upstream gateway error]'
}

/** `details` or `hint` of a database error for the log or Sentry. */
export function dbDetail(value: string | null | undefined): string | null {
  return value && isHtmlGatewayDbMessage(value) ? dbDiagnosticMessage(value) : cleanDbDetail(value)
}

function isSupabaseGatewayProjectUnspecified(message: string): boolean {
  const text = message.trim().replace(/\.$/, '').toLowerCase()
  return (
    text === 'project not specified' ||
    text === 'bad request - please check your parameters: project not specified'
  )
}

/**
 * Text for a Sentry exception and the log line. An empty `message` used to
 * become `new Error("")`, which Sentry titles "Error" and groups on the
 * `dbError` frame. Details, then hint, then the code, keep the cause in the
 * title. Gateway HTML collapses to its title (dbDiagnosticMessage).
 */
export function dbFailureMessage(
  err:
    | { message?: string; code?: string | null; details?: string | null; hint?: string | null }
    | null
    | undefined,
): string {
  const text = (value: unknown) => {
    const t = typeof value === 'string' ? value.trim() : ''
    return t && isHtmlGatewayDbMessage(t) ? dbDiagnosticMessage(t) : t
  }
  const message = text(err?.message)
  if (message) return message
  // One that is only a length says less than the code below.
  const details = dbDetail(err?.details)
  if (details && !details.startsWith('(')) return details
  const hint = dbDetail(err?.hint)
  if (hint && !hint.startsWith('(')) return hint
  const code = (typeof err?.code === 'string' ? err.code.trim() : '') || 'unknown'
  return `Unknown DB error (${code})`
}

/**
 * Group DB exceptions by SQLSTATE and route shape. `dbError` wraps every
 * plain PostgREST error in `new Error` on one line, so Sentry's default
 * stack fingerprint merged statement timeouts and real SQL errors into a
 * single issue titled "Error". UUIDs and long numeric ids are folded so one
 * row is not its own issue.
 */
export function dbErrorFingerprint(code: string | null | undefined, path: string): string[] {
  const dbCode = (code ?? '').trim() || 'unknown'
  const route = (path || 'unknown')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/\/\d{2,}(?=\/|$)/g, '/:n')
  return ['db-error', dbCode, route]
}

export function isTransientDbConnectionError(
  err:
    | { message?: string; code?: string | null; details?: string | null }
    | null
    | undefined,
): boolean {
  if (!err) return false
  const msg = (err.message ?? '').toLowerCase()
  const rawCode = (err.code ?? '').trim()

  // A Postgres/PostgREST SQLSTATE is exactly 5 alphanumeric chars (2-char class +
  // 3-char subclass), e.g. 42703, P0001, 22P02, 08006, XX000 — NOT necessarily
  // 5 digits. If a valid SQLSTATE is present, trust it over the message.
  const sqlstate = /^[0-9A-Za-z]{5}$/.test(rawCode) ? rawCode.toUpperCase() : null
  // Before the SQLSTATE short-circuit: bare `PGRST` is 5 letters, so it would
  // otherwise hide this gateway body as a "coded" error. Any other SQLSTATE
  // (including P0001) still wins and is reported.
  if (
    isSupabaseGatewayProjectUnspecified(err.message ?? '') &&
    (sqlstate === null || sqlstate === 'PGRST')
  ) {
    return true
  }
  if (sqlstate) {
    // Class 08 = connection_exception (connection_failure 08006,
    // sqlclient_unable_to_establish_sqlconnection 08001, etc.); 57P03 =
    // cannot_connect_now (server starting up). These are genuinely transient.
    if (sqlstate.startsWith('08') || sqlstate === '57P03') return true
    // Any OTHER coded error is a real DB/app error — never silence it, regardless
    // of what the message text happens to contain.
    return false
  }
  if (rawCode.toUpperCase() === 'PGRST002') return true


  // No SQLSTATE — socket / gateway-level failures. Match NARROW, specific
  // signatures only (each denotes a reset/disconnect/origin-timeout, not a
  // persistent misconfiguration or an incidental substring).
  if (isHtmlGatewayDbMessage(err.message)) return true
  return (
    msg.includes('upstream connect error') ||
    // The API gateway's plain-text 504 body when PostgREST did not answer in
    // time. No SQLSTATE: the query never reported back
    // (MUSHI-MUSHI-SERVER-35, project_members read, 2026-10-31).
    msg.includes('upstream request timeout') ||
    msg.includes('delayed connect error') ||
    msg.includes('remote connection failure') ||
    msg.includes('transport failure reason') ||
    msg.includes('econnreset') ||
    msg.includes('connection reset by peer') ||
    msg.includes('socket hang up') ||
    msg.includes('server closed the connection unexpectedly') ||
    msg.includes('could not query the database for the schema cache')
  )
}

type DbFailureLogger = {
  warn(msg: string, meta?: Record<string, unknown>): void
  error(msg: string, meta?: Record<string, unknown>): void
}

/**
 * Log a failed query. A transient outage (isTransientDbConnectionError) is a
 * warn with `transient: true`, which the logger does not send to Sentry; any
 * other failure stays an error. Pass the whole PostgREST error, not its
 * message, so the code is classified too. Returns whether it was transient,
 * so a caller can answer 503 and let its trigger retry.
 */
export function logDbFailure(
  logger: DbFailureLogger,
  msg: string,
  err: { message?: string; code?: string | null } | null | undefined,
  meta: Record<string, unknown> = {},
): boolean {
  const transient = isTransientDbConnectionError(err)
  if (transient) logger.warn(msg, { ...meta, db_code: err?.code ?? null, transient: true })
  else logger.error(msg, meta)
  return transient
}

/**
 * A query that failed on a platform outage (isTransientDbConnectionError: a
 * Cloudflare/Supabase gateway page, a pooler reset, PGRST002), thrown by code
 * that cannot answer for itself. `withSentry` and `sentryHonoErrorHandler`
 * log it as a warn and answer 503 instead of reporting it. They check the
 * type, not the text, so an unrelated throw that quotes HTML still reports.
 * The message keeps only the page title (dbDiagnosticMessage): the raw 5 KB
 * Cloudflare page reached Sentry as the exception text from merge-queue and
 * sentry-seer-poll during the 2026-10-31 04:11 UTC "521: Web server is down"
 * window (Sentry 7821462678, 7821508537).
 */
export class TransientDbError extends Error {
  readonly transient = true as const
  readonly dbCode: string | null

  constructor(what: string, err: { message?: string; code?: string | null }) {
    super(`${what}: ${dbDiagnosticMessage(err.message) || err.code || 'transient failure'}`)
    this.name = 'TransientDbError'
    this.dbCode = err.code ?? null
  }
}

/**
 * The error to throw for a failed query: TransientDbError on an outage, else
 * a plain Error named by `what` whose text never carries a gateway page. A
 * statement timeout (57014) is a slow query and stays a plain Error.
 */
export function dbReadFailure(
  what: string,
  err: { message?: string; code?: string | null; details?: string | null; hint?: string | null },
): Error {
  if (isTransientDbConnectionError(err)) return new TransientDbError(what, err)
  return new Error(`${what}: ${dbFailureMessage(err)}`)
}

/**
 * True for an error thrown because of an outage, not a bug: a TransientDbError,
 * or a ProjectAccessReadError flagged transient (project-access.ts, which
 * imports this module, so it is matched by name).
 */
export function isTransientDbFailure(err: unknown): boolean {
  if (err instanceof TransientDbError) return true
  return (
    err instanceof Error &&
    err.name === 'ProjectAccessReadError' &&
    (err as { transient?: unknown }).transient === true
  )
}

/**
 * True when the database was not reached, so the same call can work a moment
 * later: a gateway page or status (502, 503, 504, 520 to 527), a pooler reset,
 * or a dropped socket. Deno's own words for the last name no peer: "error
 * sending request … connection error: connection reset" (2026-12-22, got one
 * try and no retry). A coded SQL error is not this.
 */
export function isWorthAnotherTry(err: { message?: string; code?: string | null } | null | undefined): boolean {
  if (!err) return false
  if (isTransientDbConnectionError(err)) return true
  if ((err.code ?? '').trim()) return false
  return /fetch failed|econnreset|socket hang up|^timed out$|error sending request|connection (?:reset|refused|closed)/i.test(err.message ?? '')
}

/**
 * The waits before the second and the third try of a read that nobody repeats
 * for us: GitHub sends a delivery once (8d78693b: two lost in an outage of
 * under a minute). A 522 itself takes about 20 s, so three tries reach past
 * such an outage.
 */
export const TWO_MORE_TRIES_MS: readonly number[] = [1_000, 3_000]

/**
 * Run an idempotent call, and run it again after each wait while it fails on
 * an outage. The gateway pages seen so far lasted from seconds (520) to an
 * hour (521 during a restart), so by default one retry clears the short blips
 * and a second would only hold the worker. Never use it for a write that is
 * not idempotent. An error without a text (a HEAD request, an empty gateway
 * body) comes back naming the HTTP status.
 */
export async function retryTransientRead<
  T extends { error: { message?: string; code?: string | null } | null; status?: number },
>(
  run: () => PromiseLike<T>,
  waitsMs: number | readonly number[] = 750,
  worth: (err: NonNullable<T['error']>, tries: number) => boolean = isWorthAnotherTry,
): Promise<T> {
  const once = async (): Promise<T> => {
    const res = await run()
    return res.error ? { ...res, error: annotateEmptyGatewayError(res.error, res) } : res
  }
  let res = await once()
  for (const [i, waitMs] of (typeof waitsMs === 'number' ? [waitsMs] : waitsMs).entries()) {
    if (!res.error || !worth(res.error, i + 1)) break
    await new Promise((resolve) => setTimeout(resolve, waitMs))
    res = await once()
  }
  return res
}

/**
 * A write refused by this foreign key (SQLSTATE 23503 naming `constraint`):
 * the row it points at does not exist. On its own that is not proof the row
 * was deleted (a wrong id gives the same error, which kept the ingest rate
 * limit off for months in 2026-07), so pair it with `rowIsGone`.
 */
export function isForeignKeyViolation(
  err: { code?: string | null; message?: string | null } | null | undefined,
  constraint: string,
): boolean {
  return err?.code === '23503' && (err.message ?? '').includes(constraint)
}

/**
 * True only when the read succeeded and `table` has no row with this id. A
 * failed read answers false, so a caller that turns "the report was deleted
 * mid-pipeline" into a warn keeps the error whenever it cannot tell
 * (MUSHI-MUSHI-SERVER-4P, -26: a project and its report deleted 2026-12-07
 * while classification was still running).
 */
export async function rowIsGone(db: unknown, table: string, id: string): Promise<boolean> {
  try {
    const q = db as {
      from: (t: string) => {
        select: (c: string) => { eq: (k: string, v: string) => { maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }> } }
      }
    }
    const { data, error } = await q.from(table).select('id').eq('id', id).maybeSingle()
    return !error && !data
  } catch {
    return false
  }
}

/** Generic, non-leaking message for 5xx / DB failures shown to clients. */
export const SAFE_INTERNAL_MESSAGE =
  'Something went wrong on our side. The failure was logged — retry in a moment, or report this with the error code.'

/** Safe client message for DB/RPC failures (detail stays in Sentry). */
export const SAFE_DB_MESSAGE =
  'We could not load this data right now. Retry in a moment; if it keeps failing, quote the error code in a bug report.'

/**
 * The HTTP status of a PostgREST call that never reached a query: 0 (the
 * fetch itself failed), 502/503/504 from the API gateway, or a Cloudflare
 * 520-527 origin error. postgrest-js parses a JSON gateway body into `error`,
 * often without a `message`, so the status is the only reliable signal.
 * MUSHI-MUSHI-SERVER-2R: on 2026-10-23 10:08-10:12 UTC every webhook audit
 * insert got a 520/522/525 and was reported as "insert returned no row".
 */
export function isTransientGatewayStatus(status: number | null | undefined): boolean {
  if (status === 0) return true
  if (status === 502 || status === 503 || status === 504) return true
  return typeof status === 'number' && status >= 520 && status <= 527
}

/**
 * postgrest-js stores a non-JSON body as `{ message: body }` and leaves the
 * HTTP status on the result (PostgrestBuilder). A gateway 525 with an empty
 * body is therefore `{ message: '' }`: no SQLSTATE, no HTML, and
 * isTransientDbConnectionError returned false, so dbError filed a DbError
 * titled "Unknown DB error (unknown)" and answered 500 (repo activity,
 * 2026-12). Copy a transient gateway status into the message the classifier
 * already matches. A non-empty message, a SQLSTATE, and any other status
 * (including an empty 500) stay as they are.
 */
export function annotateEmptyGatewayError<
  E extends { message?: string | null; code?: string | null },
>(
  err: E,
  res: { status?: number | null; statusText?: string | null } = {},
): E {
  if ((err.message ?? '').trim() || (err.code ?? '').trim()) return err
  const status = typeof res.status === 'number' ? res.status : null
  if (!isTransientGatewayStatus(status)) return err
  return { ...err, message: `Error code ${status} from the API gateway, no response body` }
}
