/**
 * FILE: packages/server/supabase/functions/_shared/mcp-oauth-egress.ts
 * PURPOSE: Rate-limit keys for the MCP OAuth endpoints, and the caller IP the
 *          mcp function forwards to the api (ADR 0097).
 *
 * claude.ai, Claude Desktop and Claude mobile run client registration and the
 * token exchange from Anthropic's servers, so every Claude user arrives from
 * one published range. A plain per-IP limit would let one busy hour of Claude
 * users fill a single bucket and lock everyone else out. Inside that range:
 *   - each call is counted against a range-wide ceiling, and
 *   - /token also against the user behind the code or refresh token, at the
 *     normal per-IP budget,
 * so one Claude user cannot use up everyone's token budget, and a caller
 * outside the range gains nothing (it keeps the per-IP budget). /register
 * has only the ceiling inside the range: every Claude user registers the
 * same client name and redirect URI, so nothing tells them apart (clients
 * that use a client ID metadata document skip /register). /authorize comes
 * from the user's own browser and stays per-IP.
 *
 * The caller IP: the mcp function proxies /oauth/register and /oauth/token to
 * the api. On that hop the api's cf-connecting-ip is the mcp function's own
 * outbound address, so the proxy forwards the caller's IP with an HMAC under
 * the service-role key both functions hold. The api trusts the forwarded IP
 * only when the HMAC verifies; anything else falls back to extractClientIp.
 *
 * Kept free of imports: the api and mcp functions both import it.
 */

/**
 * Anthropic's outbound range for connector traffic
 * (https://claude.com/docs/connectors/building/authentication, read 2026-12-02).
 */
export const SHARED_EGRESS_CIDRS: readonly string[] = ['160.79.104.0/21']

/** The range-wide ceiling, as a multiple of the per-IP budget. */
export const SHARED_EGRESS_CEILING_MULTIPLIER = 50

export const FORWARDED_IP_HEADER = 'X-Mushi-Client-Ip'
export const FORWARDED_IP_SIG_HEADER = 'X-Mushi-Client-Ip-Sig'

function ipv4ToInt(ip: string): number | null {
  const parts = ip.trim().split('.')
  if (parts.length !== 4) return null
  let n = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const v = Number(part)
    if (v > 255) return null
    n = n * 256 + v
  }
  return n
}

/** True when `ip` (IPv4, or IPv4-mapped IPv6) is inside `cidr` (IPv4). */
export function ipv4InCidr(ip: string, cidr: string): boolean {
  const [base, bitsRaw] = cidr.split('/')
  const bits = Number(bitsRaw)
  const mapped = ip.toLowerCase().startsWith('::ffff:') ? ip.slice(7) : ip
  const addr = ipv4ToInt(mapped)
  const net = ipv4ToInt(base)
  if (addr === null || net === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false
  const size = 2 ** (32 - bits)
  return Math.floor(addr / size) === Math.floor(net / size)
}

export function isSharedAiEgress(ip: string): boolean {
  return SHARED_EGRESS_CIDRS.some((cidr) => ipv4InCidr(ip, cidr))
}

/** One rate-limit claim: `key` is hashed with `scope` into the bucket id. */
export interface OAuthRateClaim {
  key: string
  scope: string
  maxPerWindow: number
}

/**
 * Claims to make before the request is looked up: the caller's own per-IP
 * bucket, or inside the shared range the range-wide ceiling.
 */
export function oauthRateClaims(ip: string, scope: string, perIpMax: number): OAuthRateClaim[] {
  if (!isSharedAiEgress(ip)) return [{ key: ip, scope, maxPerWindow: perIpMax }]
  return [{ key: 'shared-egress', scope: `${scope}:egress_ceiling`, maxPerWindow: perIpMax * SHARED_EGRESS_CEILING_MULTIPLIER }]
}

/**
 * The per-subject claim inside the shared range, for a subject found only
 * after a lookup (the user behind an authorization code or refresh token).
 * Null outside the range: the per-IP claim already covered the call.
 */
export function oauthSubjectClaimFor(ip: string, scope: string, perIpMax: number, subject: string): OAuthRateClaim | null {
  if (!isSharedAiEgress(ip)) return null
  return { key: `subject:${subject}`, scope: `${scope}:egress_subject`, maxPerWindow: perIpMax }
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Signature the mcp proxy sends with the caller IP it saw. */
export function signForwardedIp(ip: string, secret: string): Promise<string> {
  return hmacHex(secret, `mcp-oauth-client-ip:${ip}`)
}

/** The forwarded caller IP when its signature verifies under `secret`, else null. */
export async function verifiedForwardedIp(
  ip: string | null | undefined,
  sig: string | null | undefined,
  secret: string | null | undefined,
): Promise<string | null> {
  if (!ip || !sig || !secret || ip.length > 64 || !/^[0-9a-fA-F:.]+$/.test(ip)) return null
  const expected = await signForwardedIp(ip, secret)
  if (expected.length !== sig.length) return null
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i)
  return diff === 0 ? ip : null
}
