/**
 * FILE: packages/server/supabase/functions/_shared/sentry.ts
 * PURPOSE: Single chokepoint for the Deno Sentry SDK across edge functions.
 *
 *          - ensureSentry()  — idempotent init from SENTRY_DSN_SERVER env var
 *          - sentryHonoErrorHandler — drop-in for app.onError(...)
 *          - withSentry(name, handler) — wrap a Deno.serve handler
 *          - reportError(err, ctx?) — manual capture
 *
 *          No-op when SENTRY_DSN_SERVER is unset (local dev, self-hosted forks
 *          that don't want to send telemetry to our org).
 *
 * INTEGRATION NOTE: The shared logger forwards .error() and .fatal() to
 * Sentry.captureMessage automatically, so most code paths get coverage just
 * by using `log.error(...)` — no scattering of capture calls required.
 */

import * as Sentry from 'npm:@sentry/deno@^9'
import type { Context } from 'npm:hono@4'
import { cleanDeep, cleanText } from './clean-text.ts'
import { noteFetch, requestNotes, withRequestNotes } from './request-steps.ts'
import { dbDiagnosticMessage, isHtmlGatewayDbMessage, isTransientDbFailure, SAFE_DB_MESSAGE } from './error-codes.ts'

let inited = false

export function ensureSentry(functionName?: string): void {
  if (inited) return
  // Accept both SENTRY_DSN_SERVER (preferred, server-specific) and SENTRY_DSN
  // (fallback, useful for self-hosters who only set one DSN env var).
  const dsn = Deno.env.get('SENTRY_DSN_SERVER') ?? Deno.env.get('SENTRY_DSN')
  if (!dsn) return
  Sentry.init({
    dsn,
    environment: Deno.env.get('SUPABASE_ENV') ?? Deno.env.get('DENO_ENV') ?? 'production',
    release: Deno.env.get('SENTRY_RELEASE') ?? undefined,
    sendDefaultPii: false,
    tracesSampleRate: Number(Deno.env.get('SENTRY_TRACES_SAMPLE_RATE') ?? '0.05'),
    initialScope: functionName ? { tags: { function: functionName } } : undefined,
    // The SDK's own list of steps is shared by all requests of the worker, so nothing goes on it.
    // Console lines and earlier events are left out: they hold text of any request.
    beforeBreadcrumb(step) {
      if (step.category === 'fetch') noteFetch(step)
      return null
    },
    // Errors and messages only: this SDK (9.x) records no request and no fetch as a span, and nothing
    // here starts one. Whoever adds one also adds beforeSendTransaction with the same cleaning.
    beforeSend(event) {
      try {
        return prepareEvent(event)
      } catch {
        // The SDK would send the error of this hook as an event of its own, past this hook.
        console.error('[sentry] event dropped: it could not be cleaned')
        return null
      }
    },
  })
  inited = true
}

/** What goes to Sentry of one event: its own request's steps, no key, no address beyond the host. */
function prepareEvent<E extends Sentry.ErrorEvent>(event: E): E {
  const notes = requestNotes()
  event.breadcrumbs = notes?.steps.length ? notes.steps : undefined
  if (notes?.traceId) event.tags = { ...event.tags, 'langfuse.trace_id': notes.traceId }
  // Sentry drops a tag named `function` on ingest (a reserved name in getsentry/relay), so no
  // event ever said which edge function sent it. Callers keep writing `function`; it is sent
  // as `edge_function`.
  if (event.tags?.function !== undefined) {
    const { function: edgeFunction, ...tags } = event.tags
    event.tags = { ...tags, edge_function: edgeFunction }
  }
  return cleanEvent(event)
}

/** The texts of an event, cleaned in place: clean-text.ts says what may stay. */
function cleanEvent<E extends Sentry.ErrorEvent>(event: E): E {
  if (event.message) event.message = cleanText(event.message)
  if (event.logentry) event.logentry = cleanDeep(event.logentry) as E['logentry']
  // An error behind the error is in this list too.
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = cleanText(exception.value)
  }
  if (event.extra) event.extra = cleanDeep(event.extra) as E['extra']
  if (event.tags) event.tags = cleanDeep(event.tags) as E['tags']
  // The path of the request is in both. Sentry's own `{{ default }}` stays.
  if (event.fingerprint) event.fingerprint = event.fingerprint.map(cleanText)
  if (event.transaction) event.transaction = cleanText(event.transaction)
  if (event.request) event.request = { method: event.request.method, headers: cleanDeep(event.request.headers) as Record<string, string> | undefined, url: event.request.url && cleanText(event.request.url) }
  return event
}

export function reportError(
  err: unknown,
  ctx?: {
    tags?: Record<string, string>
    extra?: Record<string, unknown>
    /** Replaces Sentry's stack fingerprint. `dbError` passes one so different
     *  SQLSTATEs on the same wrapper line do not collapse into one issue. */
    fingerprint?: string[]
  },
): void {
  if (!inited) return
  Sentry.captureException(err, ctx)
}

export function reportMessage(
  msg: string,
  level: 'info' | 'warning' | 'error' | 'fatal',
  ctx?: { tags?: Record<string, string>; extra?: Record<string, unknown> },
): void {
  if (!inited) return
  Sentry.captureMessage(msg, { level, ...ctx })
}

/** Correlate Sentry issues with Langfuse traces for LLM routes: the events of this request carry the id. */
export function tagLangfuseTrace(traceId: string): void {
  const notes = requestNotes()
  if (notes && traceId) notes.traceId = traceId
}

/**
 * Drop-in handler for `app.onError(sentryHonoErrorHandler)` on a Hono app.
 *
 * Sentry MUSHI-MUSHI-SERVER-H / -P story so far:
 *   - 2026-04-23: First seen. RangeError "status (0) is not equal to 101 and
 *     outside [200, 599]" thrown by Deno's `new Response()` when Hono's
 *     `Context.set res` tried to clone a Response whose `status === 0`.
 *     16 events across 6 days, all on long-running admin GETs
 *     (/v1/admin/dashboard, /v1/admin/reports) and fire-and-forget POSTs
 *     (/v1/admin/fixes/dispatch).
 *   - 2026-04-24 (commit e218bbf): Added diagnostic tagging
 *     (`range_error_status_0=true`) so we could see which routes were
 *     affected, but kept reporting as a Sentry error.
 *   - 2026-04-29: With the diagnostic data in hand, confirmed there is NO
 *     app-code Response with status 0 anywhere in the codebase
 *     (grep'd `c.json(.*,\s*0)`, `status:\s*0`, `Response.error()`). The
 *     recurring path is the documented Deno/Supabase Edge Runtime quirk where
 *     a client disconnect mid-response surfaces inside Hono as a status-0
 *     Response on `c.res`. References:
 *       - https://stackoverflow.com/questions/77097886 (Deno aborts)
 *       - github.com/denoland/deno/issues/28632
 *       - github.com/supabase/supabase/issues/39287
 *     So this is a CLIENT-side disconnection event, not a server bug. The
 *     handler was downgraded to `reportMessage(... 'warning')` on the
 *     mistaken assumption that warning-level messages would not surface as
 *     Issues. They do — per the Sentry JS SDK docs, every `captureMessage`
 *     call creates an issue regardless of severity; level only affects
 *     alert rules and priority. Sentry MUSHI-MUSHI-SERVER-P kept regressing
 *     because of this, accumulating 9 events on the same client-abort path.
 *   - 2026-05-24 (this fix): Stop calling `captureMessage` for client
 *     aborts entirely. Volume tracking moves to `console.warn` with a
 *     structured JSON payload — Supabase Logs aggregates these and the
 *     `client_abort=true` field is queryable from the Logs Explorer
 *     (`metadata.parsed.client_abort=true`). The Sentry side stays clean
 *     for actual server bugs, and the 499 response is unchanged so any
 *     proxy/CDN telemetry that pivots on status code keeps working.
 *
 * Anything else (real RangeErrors, TypeErrors, network failures from the
 * server-side, etc.) is still reported as a normal Sentry exception.
 */
export function sentryHonoErrorHandler(err: Error, c: Context): Response {
  const requestId = c.get('requestId') as string | undefined
  const isRangeStatusZero =
    err instanceof RangeError && /status.*\(0\)|status.+not equal to 101/i.test(err.message)

  if (isRangeStatusZero) {
    // Structured warning to Supabase Logs only — no Sentry capture. Query
    // volume in production via:
    //   logs explorer → filter `metadata.parsed.event="client_aborted_response"`
    // If that volume ever spikes on a NEW path/method, that's the operator's
    // cue to investigate (probably means a regression elsewhere is causing
    // long-running responses that legitimate clients now abort).
    console.warn(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'warn',
        scope: 'mushi:sentry-hono-handler',
        event: 'client_aborted_response',
        msg: 'client disconnected before response could be written',
        path: cleanText(c.req.path),
        method: c.req.method,
        ...(requestId ? { requestId } : {}),
        client_abort: true,
        range_error_status_0: true,
        cause:
          err.cause !== undefined
            ? cleanText((err.cause as { message?: string }).message ?? err.cause).slice(0, 500)
            : null,
        message: cleanText(err.message),
      }),
    )
    return c.json(
      {
        ok: false,
        error: {
          code: 'CLIENT_CLOSED_REQUEST',
          message:
            'The client disconnected before the response could be written. This is informational; the connection is already closed.',
          ...(requestId ? { requestId } : {}),
        },
      },
      // 499 (Nginx) communicates "client closed connection". Hono accepts any
      // numeric status code; only 1xx/0 are forbidden by `new Response()`.
      // Cast needed because Hono's ContentfulStatusCode union omits non-standard codes.
      499 as Parameters<typeof c.json>[1],
    )
  }

  // Pooler resets and Cloudflare HTML pages are infra noise. dbError() already
  // drops them; a thrown ProjectAccessReadError used to reach reportError with
  // the raw HTML body (MUSHI-a8a03270). Only that error carries the flag, so
  // an unrelated throw whose text happens to quote HTML still reports.
  // TransientDbError (error-codes.ts) carries the same flag.
  if (isTransientDbFailure(err)) {
    console.warn(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'warn',
        scope: 'mushi:sentry-hono-handler',
        event: 'db_transient_error',
        msg: 'transient DB connectivity failure — not an app bug, not reported to Sentry',
        path: cleanText(c.req.path),
        method: c.req.method,
        ...(requestId ? { requestId } : {}),
        err_message: dbDiagnosticMessage(err.message),
      }),
    )
    // A 503 with Retry-After, as withSentry answers: the client retries a platform blip (review r5).
    return new Response(
      JSON.stringify({ ok: false, error: { code: 'DB_ERROR', message: SAFE_DB_MESSAGE, ...(requestId ? { requestId } : {}) } }),
      { status: 503, headers: { 'Content-Type': 'application/json', 'Retry-After': '60' } },
    )
  }

  // A gateway HTML page never becomes the Sentry exception text.
  const reported = isHtmlGatewayDbMessage(err.message)
    ? Object.assign(new Error(dbDiagnosticMessage(err.message)), { name: err.name, stack: err.stack, cause: err.cause })
    : err
  reportError(reported, {
    tags: {
      path: c.req.path,
      method: c.req.method,
      ...(requestId ? { request_id: requestId } : {}),
    },
    extra: {
      cause:
        reported.cause !== undefined
          ? String((reported.cause as { message?: string }).message ?? reported.cause).slice(0, 500)
          : null,
      message: reported.message.slice(0, 500),
      ...(requestId ? { requestId } : {}),
    },
  })
  return c.json(
    {
      ok: false,
      error: {
        code: 'INTERNAL',
        message: 'Something went wrong on our side. The failure was logged for investigation.',
        ...(requestId ? { requestId } : {}),
      },
    },
    500,
  )
}

/**
 * Wrap a plain `Deno.serve` handler so unhandled exceptions get reported
 * to Sentry before being re-thrown (Deno surfaces them as 500s).
 *
 * Accepts both signatures for backwards-compatibility with edge functions
 * that were written before the `functionName` parameter was added:
 *   withSentry('my-fn', handler)   ← preferred, named
 *   withSentry(handler)            ← legacy, uses 'unknown' as function name
 */
export function withSentry(
  functionNameOrHandler: string | ((req: Request) => Response | Promise<Response>),
  handlerArg?: (req: Request) => Response | Promise<Response>,
): (req: Request) => Promise<Response> {
  const functionName = typeof functionNameOrHandler === 'string' ? functionNameOrHandler : 'unknown'
  const handler = typeof functionNameOrHandler === 'function' ? functionNameOrHandler : handlerArg!
  ensureSentry(functionName)
  return (req: Request): Promise<Response> => withRequestNotes(async () => {
    try {
      return await handler(req)
    } catch (err) {
      // A platform outage (TransientDbError, or a ProjectAccessReadError
      // flagged transient) is a warn and a 503, so a cron caller retries on
      // its next tick. Before this, merge-queue sent the raw Cloudflare 521
      // page to Sentry as its exception (Sentry 7821462678).
      if (isTransientDbFailure(err)) {
        const message = (err as Error).message
        console.warn(
          JSON.stringify({
            ts: new Date().toISOString(),
            level: 'warn',
            scope: 'mushi:with-sentry',
            event: 'db_transient_error',
            msg: 'transient DB connectivity failure — not an app bug, not reported to Sentry',
            function: functionName,
            method: req.method,
            err_message: dbDiagnosticMessage(message),
          }),
        )
        return new Response(
          JSON.stringify({ ok: false, error: { code: 'DB_ERROR', message: SAFE_DB_MESSAGE } }),
          { status: 503, headers: { 'Content-Type': 'application/json', 'Retry-After': '60' } },
        )
      }
      reportError(err, {
        tags: { function: functionName, method: req.method },
        extra: { path: new URL(req.url).pathname },
      })
      throw err
    }
  })
}

export { Sentry }
