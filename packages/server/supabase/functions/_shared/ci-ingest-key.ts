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
// A key only CI has used passes. A failed read of the check-ins refuses (503).
// ============================================================

import type { Context, MiddlewareHandler } from 'npm:hono@4'
import { mcpKeyBrowserExposure } from './auth.ts'

/**
 * Refuse a key that has ever been seen in an app or web page, not only a
 * request a browser sends now. Off would leave a key copied out of an app
 * usable from curl.
 */
const REFUSE_KEYS_SEEN_IN_APPS = true

/** Check-in kinds that mean the key ships inside an app or a web page. */
export const PUBLIC_KEY_ORIGIN_KINDS = ['native', 'live_web', 'localhost'] as const

export type CiIngestKeyRefusal = 'browser_request' | 'key_seen_in_browser' | 'key_seen_in_app'

// deno-lint-ignore no-explicit-any
type OriginsReader = { from(table: 'project_api_key_origins'): any }

/**
 * Why this request's key may not push CI data, or null when it may.
 * 'unavailable' when the key's check-ins could not be read.
 */
export async function ciIngestKeyRefusal(
  c: Context,
  db: OriginsReader,
): Promise<CiIngestKeyRefusal | 'unavailable' | null> {
  const signals = (c.get('apiKeyBrowserSignals') as
    | { last_seen_origin?: string | null; browser_seen_at?: string | null }
    | undefined) ?? {}
  const browser = mcpKeyBrowserExposure(
    { origin: c.req.header('Origin'), referer: c.req.header('Referer'), secFetchSite: c.req.header('Sec-Fetch-Site') },
    REFUSE_KEYS_SEEN_IN_APPS ? signals : {},
  )
  if (browser) return browser
  if (!REFUSE_KEYS_SEEN_IN_APPS) return null

  const keyId = c.get('apiKeyId') as string | undefined
  if (!keyId) return null
  const { count, error } = await db
    .from('project_api_key_origins')
    .select('key_id', { count: 'exact', head: true })
    .eq('key_id', keyId)
    .in('origin_kind', [...PUBLIC_KEY_ORIGIN_KINDS])
  if (error) return 'unavailable'
  return (count ?? 0) > 0 ? 'key_seen_in_app' : null
}

const REFUSAL_MESSAGE: Record<CiIngestKeyRefusal, string> = {
  browser_request: 'CI data cannot be sent from a web page. Send it from your CI job.',
  key_seen_in_browser:
    'This key has been used from a web page, so it is public and cannot push CI data. ' +
    'Mint a key only your CI holds (console → Projects → SDK ingest key) and save it as MUSHI_INGEST_KEY in your CI secrets.',
  key_seen_in_app:
    'This key ships inside your app, so it is public and cannot push CI data. ' +
    'Mint a key only your CI holds (console → Projects → SDK ingest key) and save it as MUSHI_INGEST_KEY in your CI secrets.',
}

/** After apiKeyAuth on a CI write route: refuse a public key (see the file header). */
export function requireCiIngestKey(getDb: () => unknown): MiddlewareHandler {
  return async (c, next) => {
    const refusal = await ciIngestKeyRefusal(c, getDb() as OriginsReader)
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
