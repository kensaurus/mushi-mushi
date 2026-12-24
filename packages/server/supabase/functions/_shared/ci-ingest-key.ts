// ============================================================
// ci-ingest-key.ts
//
// The CI write routes (POST /v1/ingest/metrics, GET and POST /v1/sourcemaps,
// POST /v1/ingest/radar, /v1/ingest/recipe, /v1/ingest/recipe/events) take a
// project key, and the console's CI key is a plain report:write key: the same
// kind an app ships to its users. So a key is refused here when it is public:
//   - this request comes from a browser (Origin, Referer, Sec-Fetch-Site);
//   - the key has been seen from a browser (browser_seen_at, last_seen_origin);
//   - the key has checked in from an app or a web page
//     (project_api_key_origins: native, live_web, localhost), which covers keys
//     inside native apps, where no browser header is ever sent.
// A key only CI has used passes. A failed read refuses (503).
//
// Exemption: a key a CI job still relies on may pass the last two checks until
// project_api_keys.ci_browser_exempt_until (set with an audit row, for a few
// days, while its owner swaps in a key only CI holds). It never covers a
// request a browser sends.
// ============================================================

import type { Context, MiddlewareHandler } from 'npm:hono@4'
import { mcpKeyBrowserExposure } from './auth.ts'
import { log } from './logger.ts'

const clog = log.child('ci-ingest-key')

/** Check-in kinds that mean the key ships inside an app or a web page. */
const PUBLIC_KEY_ORIGIN_KINDS = ['native', 'live_web', 'localhost'] as const

type CiIngestKeyRefusal = 'browser_request' | 'key_seen_in_browser' | 'key_seen_in_app'

// deno-lint-ignore no-explicit-any
type KeyReader = { from(table: 'project_api_key_origins' | 'project_api_keys'): any }

/**
 * Why this request's key may not push CI data, or null when it may.
 * 'unavailable' when the key's check-ins or exemption could not be read.
 */
async function ciIngestKeyRefusal(
  c: Context,
  db: KeyReader,
  now: Date,
): Promise<CiIngestKeyRefusal | 'unavailable' | null> {
  const fromBrowser = mcpKeyBrowserExposure(
    { origin: c.req.header('Origin'), referer: c.req.header('Referer'), secFetchSite: c.req.header('Sec-Fetch-Site') },
    {},
  )
  if (fromBrowser) return fromBrowser

  const signals = (c.get('apiKeyBrowserSignals') as
    | { last_seen_origin?: string | null; browser_seen_at?: string | null }
    | undefined) ?? {}
  let seen: CiIngestKeyRefusal | null = mcpKeyBrowserExposure({}, signals)
  const keyId = c.get('apiKeyId') as string | undefined
  if (!seen && keyId) {
    const { count, error } = await db
      .from('project_api_key_origins')
      .select('key_id', { count: 'exact', head: true })
      .eq('key_id', keyId)
      .in('origin_kind', [...PUBLIC_KEY_ORIGIN_KINDS])
    if (error) return 'unavailable'
    if ((count ?? 0) > 0) seen = 'key_seen_in_app'
  }
  if (!seen) return null
  if (!keyId) return seen

  const { data, error } = await db
    .from('project_api_keys')
    .select('ci_browser_exempt_until')
    .eq('id', keyId)
    .maybeSingle()
  if (error) return 'unavailable'
  const until = (data as { ci_browser_exempt_until?: string | null } | null)?.ci_browser_exempt_until
  if (until && Date.parse(until) > now.getTime()) {
    clog.warn('ci_key_exemption_used', { keyId, until, seen })
    return null
  }
  return seen
}

const REFUSAL_MESSAGE: Record<CiIngestKeyRefusal, string> = {
  browser_request: 'CI data cannot be sent from a web page. Send it from your CI job.',
  key_seen_in_browser:
    'This key has been used from a web page, so it is public and cannot push CI data. ' +
    'Mint a key only your CI holds (console → Manage apps → New key, type SDK ingest) and save it as MUSHI_INGEST_KEY in your CI secrets.',
  key_seen_in_app:
    'This key ships inside your app, so it is public and cannot push CI data. ' +
    'Mint a key only your CI holds (console → Manage apps → New key, type SDK ingest) and save it as MUSHI_INGEST_KEY in your CI secrets.',
}

/** After apiKeyAuth on a CI write route: refuse a public key (see the file header). */
export function requireCiIngestKey(getDb: () => unknown, now: () => Date = () => new Date()): MiddlewareHandler {
  return async (c, next) => {
    const refusal = await ciIngestKeyRefusal(c, getDb() as KeyReader, now())
    if (refusal === 'unavailable') {
      c.header('Retry-After', '30')
      return c.json({ ok: false, error: { code: 'KEY_CHECK_UNAVAILABLE', message: 'The key could not be checked right now. Retry shortly.' } }, 503)
    }
    if (refusal) {
      return c.json({ ok: false, error: { code: 'CI_KEY_REQUIRED', message: REFUSAL_MESSAGE[refusal] } }, 403)
    }
    await next()
  }
}
