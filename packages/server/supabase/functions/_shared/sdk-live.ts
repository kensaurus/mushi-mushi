/**
 * FILE: packages/server/supabase/functions/_shared/sdk-live.ts
 * PURPOSE: "Is it live?" for one app: has its SDK been seen on a deployed
 *          site or a store app, only on a dev machine, only from a server, or
 *          not at all. Read from project_api_key_origins (one row per key and
 *          origin kind, written by the ingest heartbeat in auth.ts; kinds in
 *          sdk-origin.ts).
 *
 * Why: on 2026-12-06 none of the 7 outside projects had ever been seen live,
 * and the console never said so. The onboarding card turns this verdict into
 * one sentence and one next step (adoption-research P1.3).
 *
 * Pure: no Deno globals, so vitest imports it.
 */

import { LIVE_ORIGIN_KINDS, type SdkOriginKind } from './sdk-origin.ts'

export interface SdkOriginRow {
  origin_kind: string
  origin_sample: string | null
  last_seen_at: string
}

export type SdkLiveVerdict =
  /** Seen on a deployed site or in a store app. */
  | { state: 'live'; sample: string | null; seenAt: string }
  /** Seen only on a dev machine (localhost, a private address). */
  | { state: 'local_only'; sample: string | null; seenAt: string }
  /** Seen only from a server, a script or an unknown client: not from a page. */
  | { state: 'server_only'; seenAt: string }
  /** No key of this app has checked in. */
  | { state: 'not_seen' }

function newest(rows: SdkOriginRow[]): SdkOriginRow {
  return rows.reduce((a, b) => (Date.parse(b.last_seen_at) > Date.parse(a.last_seen_at) ? b : a))
}

export function sdkLiveVerdict(rows: readonly SdkOriginRow[]): SdkLiveVerdict {
  const valid = rows.filter((r) => Number.isFinite(Date.parse(r.last_seen_at)))
  const live = valid.filter((r) => LIVE_ORIGIN_KINDS.has(r.origin_kind as SdkOriginKind))
  if (live.length) {
    const r = newest(live)
    return { state: 'live', sample: r.origin_sample, seenAt: r.last_seen_at }
  }
  const local = valid.filter((r) => r.origin_kind === 'localhost')
  if (local.length) {
    const r = newest(local)
    return { state: 'local_only', sample: r.origin_sample, seenAt: r.last_seen_at }
  }
  if (valid.length) return { state: 'server_only', seenAt: newest(valid).last_seen_at }
  return { state: 'not_seen' }
}
