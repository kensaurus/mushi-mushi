/**
 * FILE: apps/admin/src/lib/flagReason.ts
 * PURPOSE: Why a device was flagged, in plain words. The server writes the reason
 *          (_shared/anti-gaming.ts) as "Velocity anomaly: 11 reports in 24h"; only its
 *          known sentences are put in other words, any other reason is shown as it is.
 */

export interface FlagReason {
  /** "Too many reports" */
  what: string
  /** "11 in 24 hours"; null where the reason has no known shape. */
  detail: string | null
}

export function flagReason(reason: string | null | undefined): FlagReason | null {
  const text = reason?.trim()
  if (!text) return null
  const fast = /^Velocity anomaly: (\d+) reports in (\d+)h$/i.exec(text)
  if (fast) return { what: 'Too many reports', detail: `${fast[1]} in ${fast[2]} hours` }
  const many = /^Multi-account: (\d+) reporter tokens from same device$/i.exec(text)
  if (many) return { what: 'Many accounts', detail: `${many[1]} on one device` }
  return { what: text, detail: null }
}

/** The whole reason on one line: "Too many reports: 11 in 24 hours". */
export function flagReasonLine(reason: string | null | undefined): string | null {
  const said = flagReason(reason)
  return said && (said.detail ? `${said.what}: ${said.detail}` : said.what)
}
