/**
 * FILE: packages/cli/src/endpoint.ts
 * PURPOSE: Single source of truth for the Mushi Mushi API endpoint and the
 *          validation used everywhere we accept one (CLI flag, config set,
 *          login). Keeps the scheme policy and the localhost escape-hatch in
 *          one place. There is no built-in default — callers must supply an
 *          explicit endpoint or handle the absence themselves.
 */

const TEST_REPORT_TIMEOUT_MS = 10_000

export const TEST_REPORT_FETCH_TIMEOUT_MS = TEST_REPORT_TIMEOUT_MS

/**
 * Canonical Mushi Cloud API endpoint — mirrors `@mushi-mushi/core`
 * `DEFAULT_API_ENDPOINT`. Self-hosted users MUST override via
 * `MUSHI_API_ENDPOINT` or `mushi config endpoint`.
 */
export const CLOUD_API_ENDPOINT =
  'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api'

/**
 * Default MUSHI_PUBLIC_ORIGIN: the origin (scheme + host, no path) of the
 * public Mushi site. The marketing site, console, docs and hosted MCP live
 * under `/mushi-mushi/` on it.
 */
const DEFAULT_PUBLIC_ORIGIN = 'https://kensaur.us'

/**
 * MUSHI_PUBLIC_ORIGIN, reduced to an http(s) origin. Unset or invalid → the
 * hosted default, so nothing changes unless an operator sets it.
 */
function resolvePublicOrigin(raw: string | undefined = process.env.MUSHI_PUBLIC_ORIGIN): string {
  const v = raw?.trim()
  if (v) {
    try {
      const u = new URL(v)
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin
    } catch {
      // not a URL — fall back to the default
    }
  }
  return DEFAULT_PUBLIC_ORIGIN
}

/**
 * Mushi Cloud's hosted MCP URL for OAuth sign-in — mirrors `hostedMcp` in
 * `@mushi-mushi/brand` MUSHI_CANONICAL_URLS. Not the sibling
 * `…supabase.co/functions/v1/mcp`: a client starting sign-in without the 401
 * hint (Claude Code's `/mcp` → Authenticate, `claude mcp login`) looks for
 * OAuth metadata at the host root, which on supabase.co is Supabase's gateway,
 * so discovery falls through to `POST /register` → 404 "requested path is
 * invalid". The public origin (MUSHI_PUBLIC_ORIGIN) serves those root paths.
 */
export const CLOUD_MCP_OAUTH_URL = `${resolvePublicOrigin()}/mushi-mushi/hosted-mcp/`

/**
 * First non-blank candidate, trimmed. Use instead of `??` when chaining
 * flag → env → saved config: a blank `MUSHI_API_ENDPOINT=` is not nullish,
 * so `??` would stop there and `resolveCloudEndpoint` would fall through to
 * Mushi Cloud, skipping a saved self-hosted endpoint.
 */
export function firstEndpoint(...candidates: Array<string | undefined>): string | undefined {
  for (const c of candidates) {
    const v = c?.trim()
    if (v) return v
  }
  return undefined
}

/** Whether two addresses are the same server (scheme, host and port). An address that is not a URL is never the same. */
export function sameOrigin(a: string, b: string): boolean {
  try {
    const x = new URL(a)
    return x.origin !== 'null' && x.origin === new URL(b).origin
  } catch {
    return false
  }
}

/** Resolve the API endpoint: explicit flag → env → cloud default. */
export function resolveCloudEndpoint(explicit?: string): string {
  if (explicit?.trim()) return explicit.trim()
  const fromEnv = process.env.MUSHI_API_ENDPOINT?.trim()
  if (fromEnv) return fromEnv
  return CLOUD_API_ENDPOINT
}

/**
 * Require https:// endpoints except for local development (localhost /
 * 127.0.0.1 / ::1 / *.local). Returns a normalized origin + pathname.
 * Throws on invalid URL or insecure scheme.
 */
export function assertEndpoint(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`Invalid endpoint URL: ${url}`)
  }
  const host = parsed.hostname
  const isLocal =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local')
  if (parsed.protocol !== 'https:' && !isLocal) {
    throw new Error(`Endpoint must use https:// (got ${parsed.protocol}//${host}).`)
  }
  // Strip any trailing slash (including on a sub-path like `/functions/v1/api/`)
  // so persisted endpoints never produce `${endpoint}/v1/...` double-slashes.
  return normalizeEndpoint(parsed.origin + parsed.pathname)
}

/**
 * Strip trailing slashes so `${endpoint}/v1/...` never double-slashes.
 *
 * Throws if `url` is undefined or empty — the caller must have already
 * resolved the endpoint from config or env. Error message tells the user
 * exactly what to do.
 *
 * Uses a character-by-character trim (not a regex) so we do not create a
 * ReDoS surface on attacker-controlled endpoints: a string of thousands of
 * trailing slashes would otherwise make even `/\/+$/` more expensive than
 * necessary on older engines, and CodeQL flags `+` on repeatable characters
 * regardless. Linear time, no backtracking.
 */
export function normalizeEndpoint(url: string | undefined): string {
  if (!url) {
    throw new Error(
      'No API endpoint configured. Run `mushi init` or set MUSHI_API_ENDPOINT. ' +
        'Set endpoint to your Supabase edge function URL, e.g. https://xyz.supabase.co/functions/v1/api',
    )
  }
  let end = url.length
  while (end > 0 && url.charCodeAt(end - 1) === 47 /* '/' */) end--
  return url.slice(0, end)
}
