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

/** Who starts a device sign-in: our CLI, or Lazycow Studio connecting apps to App videos. */
export type DeviceClient = 'cli' | 'lazycow'

/** The `client` of a /device/start body; anything we do not know is the CLI, as before there was a choice. */
export function parseDeviceClient(raw: unknown): DeviceClient {
  return raw === 'lazycow' ? 'lazycow' : 'cli'
}

/** The only key a Lazycow sign-in can make: the one "Connect Lazycow" makes in the console (lazycowConnect.ts). */
export const LAZYCOW_KEY = { label: 'Lazycow videos', scopes: ['videos:write'] } as const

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
 * keeps its first three parts ("203.0.113.x"), an IPv6 address its first three groups after `::` is
 * expanded ("2001:db8::abcd" → "2001:db8:0:…"), and an IPv4-mapped one ("::ffff:203.0.113.5") masks like
 * IPv4. Null for anything else, or when nothing was stored.
 */
export function maskIpHint(raw: string | null | undefined): string | null {
  const ip = raw?.trim()
  if (!ip) return null
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip)
  const v4 = maskV4(mapped ? mapped[1]! : ip)
  if (v4 || mapped) return v4
  const groups = expandV6(ip)
  return groups ? `${groups.slice(0, 3).map((g) => g.replace(/^0+(?=.)/, '').toLowerCase()).join(':')}:…` : null
}

function maskV4(ip: string): string | null {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!v4 || v4.slice(1).some((p) => Number(p) > 255)) return null
  return `${v4[1]}.${v4[2]}.${v4[3]}.x`
}

/** The eight groups of an IPv6 address, with `::` filled in; null when it is not one. */
function expandV6(ip: string): string[] | null {
  if (!/^[0-9a-f:]+$/i.test(ip) || !ip.includes(':')) return null
  const halves = ip.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  if (fill < 0 || (halves.length === 2 && fill < 1)) return null
  const all = [...head, ...Array<string>(fill).fill('0'), ...tail]
  return all.length === 8 && all.every((g) => /^[0-9a-f]{1,4}$/i.test(g)) ? all : null
}

/** May this caller see where and when a sign-in started? Before approval anyone with the code; after, only the approver. */
export function originVisible(approvedBy: string | null | undefined, caller: string | null | undefined): boolean {
  return !approvedBy || (!!caller && approvedBy === caller)
}
