/**
 * FILE: packages/server/supabase/functions/_shared/key-exposure.ts
 * PURPOSE: Tell a key that anybody can read out of an app from a private one,
 *          and which fields of a report each of them gets.
 */
import type { Context } from 'npm:hono@4'
import { keyHasAgentScope, mcpKeyBrowserExposure } from './auth.ts'

/**
 * Why a CI push's key is public, so the push may not set the design state or
 * dispatch: a web page sent this request, a web page has sent this key, or the
 * key is an SDK key (report:write only, shipped inside the app).
 */
export type UntrustedKeyReason = 'browser_request' | 'key_seen_in_browser' | 'sdk_key'

/** The reason, or null for a private agent key. Kept here: an upload follows type imports too, and the design scan would come along. */
export type CiKeyExposure = UntrustedKeyReason | null

/**
 * Why the key apiKeyAuth resolved is public, or null for a private agent key:
 * this request's browser headers or the key's sticky browser signals
 * (mcpKeyBrowserExposure), else a key with no agent scope. That is the SDK
 * key (report:write only), which ships inside the app: a native app sends no
 * browser header, and a web key no browser has used yet has no signal.
 */
export function ingestKeyExposure(c: Context): CiKeyExposure {
  const signals = (c.get('apiKeyBrowserSignals') as { last_seen_origin: string | null; browser_seen_at: string | null } | undefined) ?? { last_seen_origin: null, browser_seen_at: null }
  const browser = mcpKeyBrowserExposure({ origin: c.req.header('Origin'), referer: c.req.header('Referer'), secFetchSite: c.req.header('Sec-Fetch-Site') }, signals)
  if (browser) return browser
  const scopes = (c.get('apiKeyScopes') as string[] | undefined) ?? []
  return keyHasAgentScope(scopes) ? null : 'sdk_key'
}

/**
 * The columns a project key may read of a report by its id or trace: `basic`
 * for every key, and what the report is about for a private agent key only.
 */
export function reportColumnsFor(c: Context, basic: readonly string[]): string {
  return [...basic, ...(ingestKeyExposure(c) ? [] : ['category', 'severity', 'summary'])].join(', ')
}
