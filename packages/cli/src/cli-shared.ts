/**
 * FILE: packages/cli/src/cli-shared.ts
 * PURPOSE: Shared HTTP client + terminal helpers for @mushi-mushi/cli command modules
 *          (apiCall, die, requireConfig, fmtDate/pad).
 */

import { loadConfig } from './config.js'
import type { CliConfig } from './config.js'
import { MUSHI_CLI_VERSION } from './version.js'
import { REFUSED_BY_HOST, refusedByHost, sendJson } from './encoded-body.js'
import { getAbortSignal } from './signals.js'
import { CLOUD_API_ENDPOINT, insecureEndpointReason, normalizeEndpoint } from './endpoint.js'
import { resolveConsoleUrlSync, consoleUrl } from './console-url.js'
import { MushiCliError, printAndExit } from './errors.js'
import { printErrText } from './print.js'

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** Reject malformed IDs before destructive API calls. */
export function requireUuid(value: string, label = 'id'): string {
  if (UUID_RX.test(value)) return value
  throw new MushiCliError(
    'E_INVALID_INPUT',
    `${label} must be a valid UUID`,
    'copy the full id from `npx mushi-mushi reports list` or the console URL',
  )
}

// ─── API client ─────────────────────────────────────────────────────────────

const API_TIMEOUT_MS = 15_000

export interface EndpointHealthProbe {
  ok: boolean
  status: number
  latencyMs: number
  body: Record<string, unknown>
}

/** Canonical GET /health probe — shared by `mushi ping` and `mushi deploy check`. */
export async function probeEndpointHealth(endpoint: string): Promise<EndpointHealthProbe> {
  const t0 = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS)
  try {
    const res = await fetch(`${endpoint}/health`, { signal: controller.signal })
    clearTimeout(timer)
    const body: Record<string, unknown> = res.headers.get('content-type')?.includes('json')
      ? await res.json().catch(() => ({}))
      : {}
    return { ok: res.ok, status: res.status, latencyMs: Date.now() - t0, body }
  } catch (err) {
    clearTimeout(timer)
    throw err
  }
}

/**
 * Typed API response envelope. Every Mushi sync endpoint returns
 * `{ ok: true, data: T }` or `{ ok: false, error: { code, message } }`.
 */
export interface ApiOk<T> { ok: true; data: T; meta?: Record<string, unknown> }
/**
 * `error` always carries `code` and `message`; some routes add details
 * (portfolio's ORG_REQUIRED lists the caller's `organizations`).
 */
export interface ApiError {
  ok: false
  error: { code: string; message: string; [detail: string]: unknown }
  httpStatus?: number
  /** The error body's `data`, when it has one (409 APPROVAL_REQUIRED carries the approval). */
  data?: unknown
}
export type ApiResult<T> = ApiOk<T> | ApiError

/**
 * Some older routes answer `{ ok: false, error: 'text' }` or a zod
 * `flatten()` object instead of `{ code, message }`. Coerce any of them so
 * `die()` never prints `undefined — undefined`.
 */
function normalizeApiError(error: unknown, httpStatus?: number): ApiError['error'] {
  const fallbackCode = httpStatus ? `HTTP_${httpStatus}` : 'API_ERROR'
  if (typeof error === 'string') return { code: fallbackCode, message: error }
  if (error && typeof error === 'object') {
    const e = error as Record<string, unknown>
    if (typeof e['code'] === 'string' && typeof e['message'] === 'string') {
      return e as ApiError['error']
    }
    // zod flatten(): { formErrors: string[], fieldErrors: { field: string[] } }
    const formErrors = Array.isArray(e['formErrors']) ? (e['formErrors'] as unknown[]).map(String) : []
    const fieldErrors = e['fieldErrors'] && typeof e['fieldErrors'] === 'object'
      ? Object.entries(e['fieldErrors'] as Record<string, unknown>).map(
          ([field, msgs]) => `${field}: ${Array.isArray(msgs) ? msgs.join(', ') : String(msgs)}`,
        )
      : []
    const parts = [...formErrors, ...fieldErrors]
    if (parts.length > 0) return { code: 'VALIDATION_ERROR', message: parts.join('; ') }
    return {
      ...e,
      code: typeof e['code'] === 'string' ? e['code'] : fallbackCode,
      message: typeof e['message'] === 'string' ? e['message'] : `Request failed${httpStatus ? ` (${httpStatus})` : ''}`,
    }
  }
  return { code: fallbackCode, message: `Request failed${httpStatus ? ` (${httpStatus})` : ''}` }
}

export interface ApiCallOptions {
  /** Per-call timeout. Slow routes (an LLM diagram, a release draft, a Sentry import) pass more than the 15 s default. */
  timeoutMs?: number
  /**
   * The route answers a download (Markdown, CSV) rather than a JSON envelope:
   * a successful non-JSON body comes back as `{ ok: true, data: text }`.
   * Errors still arrive as JSON envelopes and are handled as usual.
   */
  text?: boolean
}

/**
 * Make an authenticated request to a Mushi sync endpoint.
 *
 * - Always resolves (never throws on HTTP errors) — callers inspect `result.ok`.
 * - Handles non-JSON responses gracefully (router 404s, Supabase gateway errors).
 * - Enforces a 15 s timeout so CI pipelines don't hang forever.
 * - Sends `X-Mushi-Api-Key` header; sync endpoints use `apiKeyAuth` which
 *   reads that header and resolves the project from the API key's DB row.
 */
export async function apiCall<T = unknown>(
  path: string,
  config: CliConfig,
  options: RequestInit = {},
  callOptions: ApiCallOptions = {},
): Promise<ApiResult<T>> {
  const timeoutMs = callOptions.timeoutMs ?? API_TIMEOUT_MS
  // Saved endpoints are already normalized, but MUSHI_API_ENDPOINT overlays
  // the config raw, so strip trailing slashes here too (no `.../api//v1/...`).
  const endpoint = config.endpoint ? normalizeEndpoint(config.endpoint) : config.endpoint
  if (!endpoint) {
    return {
      ok: false,
      error: {
        code: 'NO_ENDPOINT',
        message:
          'No API endpoint configured.\n' +
          '  Run: npx mushi-mushi login --api-key <key> --endpoint <url> --project-id <id>\n' +
          '  Or:  export MUSHI_API_ENDPOINT=https://<project-ref>.supabase.co/functions/v1/api',
      },
    }
  }
  // The key goes in the headers below: never over plain http:// to another machine.
  const insecure = insecureEndpointReason(endpoint)
  if (insecure) return { ok: false, error: { code: 'INSECURE_ENDPOINT', message: insecure } }

  // Per-request timeout AND process-wide SIGINT/SIGTERM abort: combine
  // the two signals so whichever fires first wins. AbortSignal.any was
  // standardised in Node 20 — matches the CLI's `engines.node: ">=20"`.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const signals = [controller.signal, getAbortSignal()]
  const compositeSignal = AbortSignal.any
    ? AbortSignal.any(signals)
    : controller.signal

  try {
    const res = await sendJson(`${endpoint}${path}`, {
      ...options,
      signal: compositeSignal,
      headers: {
        'Content-Type': 'application/json',
        // `apiKeyAuth` reads X-Mushi-Api-Key; the Authorization header is a
        // fallback accepted by some older middleware. Both are sent.
        'Authorization': `Bearer ${config.apiKey ?? ''}`,
        'X-Mushi-Api-Key': config.apiKey ?? '',
        'X-Mushi-Project': config.projectId ?? '',
        'X-Mushi-Cli-Version': MUSHI_CLI_VERSION,
        ...(options.headers as Record<string, string> | undefined),
      },
    })

    clearTimeout(timer)
    if (refusedByHost(res)) {
      return { ok: false, httpStatus: res.status, error: { code: 'HOST_REFUSED', message: `The request was ${REFUSED_BY_HOST}` } }
    }

    // Safe JSON parse — gateway 404s and Deno edge runtime cold-start errors
    // return plain text. Wrapping protects callers from an unhandled exception.
    let body: unknown
    const contentType = res.headers.get('content-type') ?? ''
    if (contentType.includes('application/json')) {
      try { body = await res.json() } catch { body = null }
    } else {
      const text = await res.text()
      if (callOptions.text && res.ok) return { ok: true, data: text as T }
      try { body = JSON.parse(text) } catch {
        // Non-JSON body — surface as a structured error.
        body = {
          ok: false,
          error: {
            code: `HTTP_${res.status}`,
            // A gateway answers with a web page; its markup says nothing to a person.
            message: (/^\s*<(?:!doctype|html)/i.test(text) ? '' : text.trim().slice(0, 300)) || `the server answered ${res.status} with ${text.trim() ? 'a web page instead of data' : 'nothing in it'}`,
          },
        }
      }
    }

    // Normalise: if the server returned a bare error object without `ok: false`
    if (
      !res.ok &&
      typeof body === 'object' &&
      body !== null &&
      !('ok' in body)
    ) {
      const b = body as Record<string, unknown>
      // Backend may nest error under { error: { code, message } } — unwrap it
      // so die() can see INSUFFICIENT_SCOPE and emit targeted hints.
      const nested = b['error'] as Record<string, unknown> | undefined
      const errCode = (nested?.['code'] as string) ?? (b['code'] as string) ?? `HTTP_${res.status}`
      const errMsg  = (nested?.['message'] as string) ?? (b['message'] as string) ?? `Request failed (${res.status})`
      return {
        ok: false,
        httpStatus: res.status,
        error: { code: errCode, message: errMsg },
      }
    }

    // `{ ok: false, error: 'text' }` or a zod flatten() object: give it a code and message.
    if (typeof body === 'object' && body !== null && (body as { ok?: unknown }).ok === false) {
      const data = (body as { data?: unknown }).data
      return {
        ok: false,
        httpStatus: res.status,
        error: normalizeApiError((body as { error?: unknown }).error, res.status),
        ...(data !== undefined ? { data } : {}),
      }
    }

    return body as ApiResult<T>
  } catch (err) {
    clearTimeout(timer)
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        ok: false,
        error: {
          code: 'TIMEOUT',
          message: `Request timed out after ${timeoutMs / 1000}s. Check your network or endpoint.`,
        },
      }
    }
    return {
      ok: false,
      error: {
        code: 'NETWORK_ERROR',
        message: `could not reach ${endpoint} (${err instanceof Error ? err.message : String(err)})`,
      },
    }
  }
}

// ─── Output format ───────────────────────────────────────────────────────────

/** @internal Exported for tests only. */
export type OutputFormat = 'text' | 'json'

// Process-wide output format, set once by the global `-o/--output` option in
// index.ts (via a Commander preAction hook, before any command action runs).
// Individual commands still accept their historical `--json` flag; both funnel
// through `outputIsJson()` so either mechanism works.
let globalOutputFormat: OutputFormat = 'text'

/** Set the global output format. Called once from the CLI bootstrap. */
export function setGlobalOutputFormat(fmt: string | undefined): void {
  globalOutputFormat = fmt === 'json' ? 'json' : 'text'
}

/**
 * The global output format (default 'text').
 * @internal Exported for tests only.
 */
export function getGlobalOutputFormat(): OutputFormat {
  return globalOutputFormat
}

/**
 * Resolve whether to emit JSON: true when the global `-o json` OR a command's
 * local `--json` flag is set. Commands pass their own flag so a per-command
 * `--json` keeps working and a global `-o json` covers commands uniformly.
 */
export function outputIsJson(localJsonFlag?: boolean): boolean {
  return globalOutputFormat === 'json' || localJsonFlag === true
}

/**
 * Print a result in the resolved format. In JSON mode prints
 * `JSON.stringify(data)`; otherwise invokes `render(data)` for human output.
 */
export function printResult<T>(
  data: T,
  opts: { json?: boolean; render: (data: T) => void },
): void {
  if (outputIsJson(opts.json)) {
    console.log(JSON.stringify(data, null, 2))
    return
  }
  opts.render(data)
}

// ─── Shared helpers ──────────────────────────────────────────────────────────

/**
 * What to do about an API error, in one line; null when its own message says
 * it or nothing helps. A bare "fetch failed" or "Invalid or revoked API key"
 * left a person who had just installed this with nowhere to go.
 */
export function nextStep(result: ApiError, projectId?: string): string | null {
  const { code, message } = result.error
  const login = `npx mushi-mushi login${code === 'INSUFFICIENT_SCOPE' && !/needs (?:one of )?"mcp:read"/.test(message) ? ' --upgrade-scope' : ''}${projectId ? ` --project-id ${projectId}` : ''}`
  const fromEnv = Boolean(process.env.MUSHI_API_KEY?.trim())
  if (code === 'INSUFFICIENT_SCOPE') {
    // Merging has its own switch on the key; the server's message says where. A new sign-in does not turn it on.
    if (message.includes('fixes:merge')) return null
    return fromEnv
      ? `this key comes from MUSHI_API_KEY in this terminal and wins over a saved one. Remove it there, then run: ${login}`
      : `run: ${login}   (you approve it in the browser; it saves a key that may do this)`
  }
  if (result.httpStatus === 401) {
    return fromEnv
      ? `the key comes from MUSHI_API_KEY in this terminal. Correct it, or remove it and run: ${login}`
      : `sign in again: ${login}`
  }
  if (result.httpStatus === 429) return 'wait a minute, then run the same command again'
  if (code === 'NETWORK_ERROR' || code === 'TIMEOUT') return 'check your connection, then: npx mushi-mushi ping   (it says which server is used and whether it answers)'
  if ((result.httpStatus ?? 0) >= 500) return 'the server had a problem; nothing is wrong on your side. Try again in a minute'
  return null
}

/** Print an API error, then what to do about it, and exit with the given code. */
export function die(result: ApiError, exitCode = 1): never {
  const { code, message } = result.error
  const status = result.httpStatus ? ` [${result.httpStatus}]` : ''
  printErrText(`error${status}: ${code} — ${message}\n`)
  const next = nextStep(result, savedProjectId())
  if (next) printErrText(`  → fix: ${next}\n`)
  process.exit(exitCode)
}

function savedProjectId(): string | undefined {
  try {
    return loadConfig().projectId
  } catch {
    return undefined
  }
}

/**
 * Load config and assert that api key + endpoint are present.
 * Exits with code 2 (config error) if either is missing.
 * Falls back to the Mushi Cloud endpoint when no endpoint is configured.
 */
export function requireConfig(opts: { needsProject?: boolean } = {}): Required<Pick<CliConfig, 'apiKey' | 'endpoint'>> & CliConfig {
  const config = loadConfig()
  if (!config.apiKey) {
    printAndExit(new MushiCliError(
      'E_AUTH_MISSING',
      'API key not configured.',
      'sign in with your browser: npx mushi-mushi login   (in CI: set MUSHI_API_KEY)',
    ))
  }
  if (!config.endpoint) {
    config.endpoint = process.env.MUSHI_API_ENDPOINT?.trim() || CLOUD_API_ENDPOINT
  }
  // Every caller sends the key to this endpoint: never over plain http:// to another machine.
  const insecure = insecureEndpointReason(config.endpoint)
  if (insecure) {
    printAndExit(new MushiCliError(
      'E_INVALID_INPUT',
      insecure,
      'Run: npx mushi-mushi config endpoint https://<your-server>/functions/v1/api  Or set MUSHI_API_ENDPOINT to an https:// URL.',
    ))
  }
  if (opts.needsProject && !config.projectId) {
    printAndExit(new MushiCliError(
      'E_PROJECT_MISSING',
      'Project ID not configured.',
      `Run: npx mushi-mushi login --project-id <uuid>  Or find your project ID at ${consoleUrl(resolveConsoleUrlSync(), '/projects')}`,
    ))
  }
  return config as Required<Pick<CliConfig, 'apiKey' | 'endpoint'>> & CliConfig
}

/** Format a UTC date string to a compact local date+time string. */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
}

/** Right-pad a string to a fixed width (for aligned table output). */
export function pad(s: string, width: number): string {
  return s.length >= width ? s : s + ' '.repeat(width - s.length)
}
