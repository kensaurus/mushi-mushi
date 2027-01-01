/**
 * FILE: packages/cli/src/endpoint.ts
 * PURPOSE: Single source of truth for the Mushi Mushi API endpoint and the
 *          validation used everywhere we accept one (CLI flag, config set,
 *          login). Keeps the scheme policy and the localhost escape-hatch in
 *          one place. There is no built-in default — callers must supply an
 *          explicit endpoint or handle the absence themselves.
 */

import { printErrText } from './print.js'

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

/** True for an address that is not our hosted server: the app has to be told about it. */
export function isOwnServer(endpoint: string | undefined): endpoint is string {
  return Boolean(endpoint) && URL.canParse(endpoint!) && !sameOrigin(endpoint!, CLOUD_API_ENDPOINT)
}

/**
 * Resolve the API endpoint: explicit flag → env → cloud default. Throws when
 * the endpoint is plain http:// to another machine (insecureEndpointReason):
 * every caller sends a key or a token there.
 */
export function resolveCloudEndpoint(explicit?: string): string {
  const chosen = explicit?.trim() || process.env.MUSHI_API_ENDPOINT?.trim() || CLOUD_API_ENDPOINT
  const why = insecureEndpointReason(chosen)
  if (why) throw new Error(why)
  return chosen
}

/**
 * This machine, by name or address: localhost,
 * 127.0.0.0/8 and ::1. `hostname` is a WHATWG URL hostname, so IPv4 is
 * already in dotted-decimal form and IPv6 keeps its brackets. A LAN name
 * such as *.local is another machine.
 */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  // Only `localhost` itself: a `*.localhost` name can reach DNS where no local resolver maps it.
  if (host === 'localhost') return true
  if (host === '[::1]') return true
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  return !!v4 && v4[1] === '127' && v4.slice(1).every((o) => Number(o) <= 255)
}

/** The switch that allows plain http:// to a machine on the private network (privateNetworkHost). */
const ALLOW_INSECURE_HTTP_ENV = 'MUSHI_ALLOW_INSECURE_HTTP'

/**
 * A machine on the private network, by address or name: RFC 1918 IPv4
 * (10/8, 172.16/12, 192.168/16), a `*.local` mDNS name, or
 * `host.docker.internal` (a container reaching its host). Plain http:// to one
 * of these is allowed only with MUSHI_ALLOW_INSECURE_HTTP=1; to any other
 * host, never.
 */
function privateNetworkHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (host === 'host.docker.internal' || host.endsWith('.local')) return true
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!v4 || !v4.slice(1).every((o) => Number(o) <= 255)) return false
  const [a, b] = [Number(v4[1]), Number(v4[2])]
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

const warnedHosts = new Set<string>()

/**
 * Why a key or token may not be sent to `url`, or null when it may: an
 * https:// URL, or http:// to this machine. Plain http:// to a machine on the
 * private network is allowed only with MUSHI_ALLOW_INSECURE_HTTP=1, with a
 * warning each time a process first uses it; plain http:// to any other host
 * would carry the credential unencrypted and is always refused.
 */
export function insecureEndpointReason(url: string, env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return `Invalid endpoint URL: ${url.slice(0, 200)}`
  }
  if (parsed.protocol === 'https:') return null
  if (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) return null
  const lan = parsed.protocol === 'http:' && privateNetworkHost(parsed.hostname)
  if (lan && env[ALLOW_INSECURE_HTTP_ENV] === '1') {
    if (!warnedHosts.has(parsed.host)) {
      warnedHosts.add(parsed.host)
      printErrText(`Warning: sending the key to ${parsed.host} over plain http:// (${ALLOW_INSECURE_HTTP_ENV}=1); anyone on that network can read it.\n`)
    }
    return null
  }
  return (
    `Endpoint must use https:// (got ${parsed.protocol}//${parsed.host}): a key sent over plain http:// ` +
    'to another machine travels unencrypted. Plain http:// works for this machine (localhost, 127.0.0.1, [::1])' +
    (lan
      ? `, or for this private-network address if you set ${ALLOW_INSECURE_HTTP_ENV}=1 (a devcontainer or a LAN self-host). Better: put the server behind https://.`
      : '. Put the server behind https://.')
  )
}

/**
 * Require https:// endpoints except for this machine (localhost, 127.0.0.0/8,
 * [::1]). Returns a normalized origin + pathname.
 * Throws on invalid URL or insecure scheme.
 */
export function assertEndpoint(url: string): string {
  const why = insecureEndpointReason(url)
  if (why) throw new Error(why)
  const parsed = new URL(url)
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
      'No API endpoint configured. Run `npx mushi-mushi init` or set MUSHI_API_ENDPOINT. ' +
        'Set endpoint to your Supabase edge function URL, e.g. https://xyz.supabase.co/functions/v1/api',
    )
  }
  let end = url.length
  while (end > 0 && url.charCodeAt(end - 1) === 47 /* '/' */) end--
  return url.slice(0, end)
}
