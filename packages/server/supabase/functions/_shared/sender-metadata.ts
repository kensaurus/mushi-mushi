/**
 * FILE: packages/server/supabase/functions/_shared/sender-metadata.ts
 * PURPOSE: What a report's sender may say in `metadata`. Anyone can send a
 *          report with an app's public key, and ingest stores the metadata in
 *          reports.custom_metadata, where the server also keeps its own notes
 *          (a replay's file path, a hold, a fold, a proof). Those keys are the
 *          server's: a sender's value for one is dropped here.
 *
 * Import-free: helpers.ts calls it at ingest, vitest imports it directly.
 */

/** Never taken from a sender, whatever the value. */
const SERVER_ONLY = new Set([
  'replayPath',
  // Session events go through report.replayEvents, which checks sdk_capture_replay.
  'replayEvents',
  'replayEventCount',
  // Set from the validated sentryContext only.
  'sentry',
  'sentryEventCount',
  'sentryUserCount',
  'security_check',
  'auto_paused',
  'not_drafted',
  'waiting_on_owner',
  'accepted_risk',
  'folded_into',
  'fix_rejected',
  'close_notice',
  'ai_scan',
  'cap_restored',
])

/** The server stores an object here; a host may use the same word for a plain value (a screen resolution). */
const SERVER_OBJECTS = new Set(['resolution', 'expired', 'collapse', 'cap', 'regressed'])

/**
 * Values of `source` that only the server writes, on rows it adds itself: they stay out of the counts of real reports
 * (first-report.ts). The report is stored without the word and counts like any other.
 */
const SERVER_SOURCES = new Set(['upkeep', 'mushi_sample'])
const isServerSource = (v: unknown): boolean => typeof v === 'string' && SERVER_SOURCES.has(v.replace(/[^\w-]/g, ''))

/** The sender's metadata without the keys only the server writes. */
export function cleanSenderMetadata(meta: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(meta ?? {})) {
    if (SERVER_ONLY.has(key) || (key === 'source' && isServerSource(value))) continue
    if (SERVER_OBJECTS.has(key) && value !== null && typeof value === 'object') continue
    out[key] = value
  }
  return out
}

/** Who the report is about, as the host sent it: the console shows it on purpose (identity at ingest). */
const IDENTITY = new Set(['user', 'userId', 'userEmail', 'userName', 'userProvider'])

/** The whole value is one ID, a UUID or a PostHog replay link: kept, the phone pattern would break it. Same as ID_ONLY in packages/core. */
const ID_ONLY =
  /^(https:\/\/\w+\.posthog\.com\/project\/phc_\w+\/replay\/)?[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}(\?t=\d+)?$/i

/** Strings anywhere inside `v`, scrubbed. Past 8 levels (no real payload) a value is dropped, never stored unscrubbed. */
function scrubDeep(v: unknown, scrub: (text: string) => string, depth: number): unknown {
  if (typeof v === 'string') return ID_ONLY.test(v) ? v : scrub(v)
  if (!v || typeof v !== 'object') return v
  if (depth > 7) return undefined
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, scrub, depth + 1))
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x, scrub, depth + 1)]))
}

/**
 * The sender's metadata with its text scrubbed like the description, so storage stays clean whatever
 * SDK version sent it. Identity keys are kept as sent. `scrub` is the PII scrubber (kept as a
 * parameter so this file stays import-free).
 */
export function scrubSenderMetadata(meta: Record<string, unknown>, scrub: (text: string) => string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, IDENTITY.has(k) ? v : scrubDeep(v, scrub, 1)]))
}

/**
 * A Sentry issue link a sender gave, when it really is one: https, no sign-in
 * part, and on sentry.io or the app's own Sentry (the host of its DSN).
 */
export function senderSentryUrl(raw: unknown, ownDsn?: string | null): string | null {
  if (typeof raw !== 'string') return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    if (url.host === 'sentry.io' || url.host.endsWith('.sentry.io')) return raw
    return ownDsn && new URL(ownDsn).host === url.host ? raw : null
  } catch {
    return null
  }
}
