/**
 * FILE: packages/server/supabase/functions/_shared/mcp-oauth-egress.ts
 * PURPOSE: Rate-limit budgets for the MCP OAuth endpoints when the caller is
 *          a hosted AI client's shared egress (ADR 0097).
 *
 * claude.ai, Claude Desktop and Claude mobile run the OAuth flow (client
 * registration, token exchange) from Anthropic's servers, so every Claude
 * user arrives from one published range. Under the plain per-IP budget, one
 * busy hour of Claude users would use up a single bucket and every later
 * connection would fail. Requests from that range get their own bucket with a
 * larger budget; everyone else keeps the per-IP budget unchanged.
 *
 * The IP comes from extractClientIp (cf-connecting-ip, or the rightmost
 * X-Forwarded-For hop), which a caller cannot set, so a caller cannot move
 * itself into the larger bucket. Kept free of imports: the api function
 * imports it.
 */

/**
 * Anthropic's outbound range for connector traffic
 * (https://claude.com/docs/connectors/building/authentication, read 2026-12-02).
 */
export const SHARED_EGRESS_CIDRS: readonly string[] = ['160.79.104.0/21']

/** How many times the per-IP budget a shared egress range gets. */
export const SHARED_EGRESS_MULTIPLIER = 25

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

/** The bucket and budget for one OAuth endpoint call from `ip`. */
export function oauthRateBudget(ip: string, scope: string, maxPerWindow: number): { scope: string; maxPerWindow: number } {
  if (!isSharedAiEgress(ip)) return { scope, maxPerWindow }
  return { scope: `${scope}:shared_egress`, maxPerWindow: maxPerWindow * SHARED_EGRESS_MULTIPLIER }
}
