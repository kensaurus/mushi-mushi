/**
 * Pure helpers for RFC 8628 CLI device-auth — extracted for unit tests and
 * shared between route handlers.
 */

export const TOKEN_REDELIVERY_GRACE_MS = 60_000

/** Validate optional client_id from /device/start body. */
export function parseClientId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return /^[A-Za-z0-9_-]{8,64}$/.test(trimmed) ? trimmed : null
}

export type TokenDeliveryDecision =
  | { action: 'deliver'; firstClaim: boolean }
  | { action: 'invalid_grant'; reason: 'no_token' | 'grace_elapsed' }

/**
 * Decide whether an approved row may still deliver its raw CLI token to the
 * polling device_code. Mirrors the /device/token handler's on-read logic.
 */
export function evaluateTokenDelivery(
  row: { cli_token_raw: string | null; cli_token_claimed_at: string | null },
  nowMs: number,
): TokenDeliveryDecision {
  if (!row.cli_token_raw) {
    return { action: 'invalid_grant', reason: 'no_token' }
  }
  if (row.cli_token_claimed_at) {
    const claimedAtMs = new Date(row.cli_token_claimed_at).getTime()
    if (nowMs - claimedAtMs > TOKEN_REDELIVERY_GRACE_MS) {
      return { action: 'invalid_grant', reason: 'grace_elapsed' }
    }
    return { action: 'deliver', firstClaim: false }
  }
  return { action: 'deliver', firstClaim: true }
}

/**
 * Where a sign-in request came from, as the approval page may show it (RFC 8628 §5.4: show the request's
 * origin so a person notices a code someone else sent them). Never the full address: an IPv4 address
 * keeps its first three parts ("203.0.113.x"), an IPv6 address its first three groups ("2001:db8:85a3:…").
 * Null for anything else, or when nothing was stored.
 */
export function maskIpHint(raw: string | null | undefined): string | null {
  const ip = raw?.trim()
  if (!ip) return null
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ip)
  if (v4) return [v4[1], v4[2], v4[3]].every((p) => Number(p) <= 255) ? `${v4[1]}.${v4[2]}.${v4[3]}.x` : null
  if (/^[0-9a-f:]+$/i.test(ip) && ip.includes(':')) {
    const groups = ip.split(':').filter(Boolean)
    return groups.length >= 3 ? `${groups.slice(0, 3).join(':')}:…` : null
  }
  return null
}
