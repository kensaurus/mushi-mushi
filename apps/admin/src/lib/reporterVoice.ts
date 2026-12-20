/**
 * FILE: apps/admin/src/lib/reporterVoice.ts
 * PURPOSE: Home's "whose voice" bar (owner's North Star UI spec, 2026-12-14, §3.6 item 2, §1.4,
 *          G3): the last 30 days' reports by who wrote them, from the stored `reporter_kind`
 *          (Your users = end_user only, the rule Home's "Where flow breaks" and the promise
 *          numbers use, experienceView.ts HEAT_SCOPES), with one line when your users wrote under
 *          USERS_SHARE_NOTE_BELOW of them.
 *
 *          Each count is the Bugs list's own total for that filter (GET /v1/admin/reports with
 *          `reporter_kind`, `days`, `status=active`, `limit=1`), so a part of the bar opens
 *          exactly the reports it counts. Reports with no kind stored are counted apart, never
 *          dropped (the unfiltered total minus the five). Paid testers have their own part
 *          (owner's console audit, 2026-12-16): they are not your users.
 *
 *          The group names are plural headings for a chart, from reporterLabel.ts (REPORTER_GROUP),
 *          the one place the console names who filed a report (T5).
 */

import { REPORTER_GROUP } from './reporterLabel'

const VOICE_KINDS = ['end_user', 'operator', 'tester', 'agent', 'machine'] as const
export type VoiceKind = (typeof VOICE_KINDS)[number]

/** The window the bar counts, in days. */
export const VOICE_WINDOW_DAYS = 30
/** @internal Below this share of reports from your users, the bar adds its one-line note (spec §3.6). */
export const USERS_SHARE_NOTE_BELOW = 0.1

/** Felt: a person met it; Observed: an agent or a check saw it (the Felt column's words). */
const VOICE_HOW: Record<VoiceKind, 'Felt' | 'Observed'> = {
  end_user: 'Felt',
  operator: 'Felt',
  tester: 'Felt',
  agent: 'Observed',
  machine: 'Observed',
}

/** The Bugs list this part of the bar counts, the read and the link alike. */
export function voiceListQuery(kind: VoiceKind | null): string {
  const p = new URLSearchParams({ status: 'active', days: String(VOICE_WINDOW_DAYS) })
  if (kind) p.set('reporter_kind', kind)
  return p.toString()
}

interface VoicePart {
  kind: VoiceKind
  label: string
  how: 'Felt' | 'Observed'
  count: number
  /** Of every report counted (0..1). */
  share: number
  href: string
}

export interface VoiceModel {
  total: number
  parts: VoicePart[]
  /** Reports with no writer stored: in the total, in no part. */
  unknown: number
  /** The one-line note when your users wrote under USERS_SHARE_NOTE_BELOW; null otherwise. */
  note: string | null
}

/**
 * Whose rows the promise numbers count, in one sentence (review r4 P0-3, corrected): only the numbers
 * counted from reports count your users; fixes, decisions and visits count all activity in the app.
 */
export const PROMISE_POPULATION_SENTENCE = 'Numbers counted from reports count your users only; the rest count all activity in this app.'

/**
 * The bar from the six totals (`all` is the unfiltered list). Null while any is missing: a part
 * that could not be read is never drawn as 0.
 */
export function voiceModel(counts: Readonly<Record<VoiceKind, number | null>> & { all: number | null }): VoiceModel | null {
  if (counts.all == null || VOICE_KINDS.some((k) => counts[k] == null)) return null
  const known = VOICE_KINDS.reduce((s, k) => s + (counts[k] ?? 0), 0)
  // The unfiltered total is read at its own moment: never let a report that arrived between the
  // reads make the parts add up to more than the whole.
  const total = Math.max(counts.all, known)
  const parts = VOICE_KINDS.map((kind) => {
    const count = counts[kind] ?? 0
    return { kind, label: REPORTER_GROUP[kind], how: VOICE_HOW[kind], count, share: total > 0 ? count / total : 0, href: `/reports?${voiceListQuery(kind)}` }
  })
    // Paid testers are a Labs feature most apps never use: their part shows only when they wrote some.
    .filter((p) => p.kind !== 'tester' || p.count > 0)
  const users = parts[0]!
  const note =
    total > 0 && users.share < USERS_SHARE_NOTE_BELOW
      ? `Only ${users.count.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} reports came from your users. ${PROMISE_POPULATION_SENTENCE}`
      : null
  return { total, parts, unknown: total - known, note }
}
