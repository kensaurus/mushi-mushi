/**
 * FILE: packages/server/supabase/functions/_shared/attention-budget.ts
 * PURPOSE: Supervision debt and the attention budget (owner's console audit, 2026-12-16, its top
 *          structural point). Pure: no database, no Deno.
 *
 *          Supervision debt: the least time the owner needs to read what waits on a person, summed
 *          once per fix across the owner's apps. Two kinds of item, each at its reading-time lower
 *          bound (hold-decisions-db.ts heldReadLeastMinutes, the sum Sign-offs shows):
 *            - held high-risk fixes that shipped and nobody has read since (Sign-offs);
 *            - open fix pull requests the AI review stopped that wait for a person (fix-risk.ts
 *              personReads: a low-risk one goes back to the agent and never counts), with no
 *              person's decision on their head.
 *
 *          Attention budget (ADR 0142, Proposed): "minutes a week I can read fixes", set by the owner in
 *          the console. Unset, nothing is throttled and the console asks for it. Set, it is compared
 *          with the week's NEW reading only: the fixes Mushi Mushi started on its own in the last 7 days
 *          that are likely to need a person, plus the one asking. The debt is a pile, not a rate: it is
 *          shown, and never compared with the week. While there is any, part of the week (half, unless
 *          the owner set another share) is kept for it, so new work never takes the whole hour and the
 *          pile shrinks. A checked high or critical security fix may start although the week is full,
 *          at most SECURITY_EXTRA_MAX of them open at a time across the owner's apps.
 *          A person's own "Fix it", and fixes unlikely to need a person, never wait and never count.
 *
 *          Likely to need a person (D31, amended 2026-12-17 on the owner's decision that a low-risk
 *          fix the reviewer holds goes back to the agent): the call is made per risk tier of the
 *          report (report-risk.ts), not per app.
 *            - high: always likely. High-risk fixes always wait for the owner.
 *            - unknown: always likely. Unknown is never low.
 *            - low: the app's own record. Of its last LIKELY_HISTORY reviewed fixes for low-risk
 *              reports, the share that needed a person (fix-risk.ts: high or unknown risk, or a hold
 *              that was not low risk). It is unlikely only when the whole 95% Wilson interval of that
 *              share is below LIKELY_PERSON_SHARE (wilson.ts): a record close to it is "too close to
 *              call" and counts as likely. Under LIKELY_MIN such fixes there is no record yet, so it is
 *              likely too.
 */

import { wilsonInterval } from './wilson.ts'

/** A likely fix's reading time when it is started: ADR 0124's high-risk floor, as Sign-offs uses. */
export const FIX_READ_FLOOR_MINUTES = 10
/** How many of an app's latest reviewed fixes its record is read from. */
export const LIKELY_HISTORY = 30
/** Fewer reviewed fixes than this is no record: the next one counts as likely to need a person. */
export const LIKELY_MIN = 10
/** Unless the 95% upper bound of the share needing a person is below this, the next one is likely to. */
export const LIKELY_PERSON_SHARE = 0.5
/** The share of the week kept for what already waits, while anything does (owner_attention_budgets.backlog_percent). */
export const BACKLOG_PERCENT_DEFAULT = 50
/** Checked high or critical security fixes open at a time that started although the week was full. */
export const SECURITY_EXTRA_MAX = 2
/** What the owner may set, in minutes a week (a quarter of an hour to a whole week). */
export const BUDGET_MIN_MINUTES = 15
export const BUDGET_MAX_MINUTES = 10_080

/** One of the app's recent reviewed fixes for a low-risk report: whether it needed a person. */
export interface FixRecordRow {
  neededPerson: boolean
}

export interface LikelyCall {
  likely: boolean
  /** "21 of the last 30 reviewed fixes needed a person", or why there is no record. */
  basis: string
  needed: number
  of: number
}

/** A fix for a report that names high-risk files, or none: always likely, whatever the app's record. */
export const HIGH_TIER_CALL: LikelyCall = { likely: true, basis: 'it touches high-risk code, which always waits for you', needed: 0, of: 0 }
export const UNKNOWN_TIER_CALL: LikelyCall = { likely: true, basis: 'Mushi Mushi cannot tell yet which files it touches', needed: 0, of: 0 }

/** Whether the app's next automatic fix of a low-risk report is likely to need a person, from its own record. */
export function likelyNeedsPerson(rows: readonly FixRecordRow[]): LikelyCall {
  const recent = rows.slice(0, LIKELY_HISTORY)
  const needed = recent.filter((r) => r.neededPerson).length
  if (recent.length < LIKELY_MIN) {
    return { likely: true, basis: `only ${recent.length} low-risk ${recent.length === 1 ? 'fix was' : 'fixes were'} reviewed so far, too few to tell`, needed, of: recent.length }
  }
  const hi = wilsonInterval(needed, recent.length)!.hi
  const record = `${needed} of the last ${recent.length} reviewed low-risk fixes needed a person`
  if (hi < LIKELY_PERSON_SHARE) return { likely: false, basis: record, needed, of: recent.length }
  // Under half, but not surely: noise could carry it over.
  return { likely: true, basis: needed / recent.length < LIKELY_PERSON_SHARE ? `${record}; too close to call` : record, needed, of: recent.length }
}

/** A budget as the owner may set it: whole minutes in range, or null to clear. Anything else is refused. */
export function parseBudgetMinutes(v: unknown): { ok: true; minutes: number | null } | { ok: false; message: string } {
  if (v === null) return { ok: true, minutes: null }
  if (typeof v !== 'number' || !Number.isInteger(v)) return { ok: false, message: 'Send whole minutes a week, or null to clear it.' }
  if (v < BUDGET_MIN_MINUTES || v > BUDGET_MAX_MINUTES) return { ok: false, message: `Between ${BUDGET_MIN_MINUTES} minutes and ${BUDGET_MAX_MINUTES / 60} hours a week.` }
  return { ok: true, minutes: v }
}

/** A backlog share as the owner may set it: a share from 0 to 1, stored as whole percent. */
export function parseBacklogShare(v: unknown): { ok: true; percent: number } | { ok: false; message: string } {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return { ok: false, message: 'Send the share of the week kept for waiting fixes, from 0 to 1.' }
  return { ok: true, percent: Math.round(v * 100) }
}

/** The minutes of the week new fixes may use. `backlog`: something waits to be read, or it could not be read (then the share is kept). */
export function newWorkMinutes(budget: number, backlogPercent: number, backlog: boolean): number {
  return backlog ? Math.floor((budget * (100 - backlogPercent)) / 100) : budget
}

export type AttentionVerdict =
  | { allowed: true; why: 'no_budget' | 'unlikely' | 'within' | 'security_extra' }
  | { allowed: false; brake: 'attention_budget'; reason: string }

/** "at least 8½ hours": a sum of lower bounds, to the half hour below (the console's atLeastWords). */
export function minutesWords(minutes: number): string {
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  const halves = Math.floor(minutes / 30) / 2
  const whole = Math.floor(halves)
  const words = halves === whole ? `${whole}` : whole === 0 ? '½' : `${whole}½`
  return `${words} ${halves === 1 ? 'hour' : 'hours'}`
}

/** The week as the gate sees it. */
export interface WeekRoom {
  budget: number
  /** Minutes new fixes may use (newWorkMinutes). */
  forNew: number
  /** Minutes the fixes started in the last 7 days take to read. */
  used: number
  /** Checked security fixes open now that started although the week was full. */
  securityExtraOpen: number
}

/**
 * Start a fix Mushi Mushi would start on its own, or let it wait for the owner's time. `budget` null: the
 * owner has not set one, so nothing waits. `room` null: the week could not be read, so a likely fix
 * waits (fail closed, as the ask cap does). `ahead`: more urgent fixes already waiting, which take the
 * free places first.
 */
export function attentionVerdict(input: { budget: number | null; room: WeekRoom | null; likely: LikelyCall; checkedSecurity?: boolean; ahead?: number }): AttentionVerdict {
  if (input.budget == null) return { allowed: true, why: 'no_budget' }
  if (!input.likely.likely) return { allowed: true, why: 'unlikely' }
  if (!input.room) {
    return { allowed: false, brake: 'attention_budget', reason: 'Waiting for your time: Mushi Mushi could not add up what it started for you to read this week, so it starts no fix that is likely to need you now. It tries again on the next run.' }
  }
  const { forNew, used, securityExtraOpen } = input.room
  const places = Math.max(0, Math.floor((forNew - used) / FIX_READ_FLOOR_MINUTES))
  if (places > (input.ahead ?? 0)) return { allowed: true, why: 'within' }
  if (input.checkedSecurity && securityExtraOpen < SECURITY_EXTRA_MAX) return { allowed: true, why: 'security_extra' }
  if (places > 0) {
    return { allowed: false, brake: 'attention_budget', reason: `Waiting for your time: ${input.ahead} more urgent ${input.ahead === 1 ? 'fix goes' : 'fixes go'} first this week, and this one is likely to need you too (${input.likely.basis}).` }
  }
  return { allowed: false, brake: 'attention_budget', reason: fullReason(input.room, input.likely) }
}

function fullReason(room: WeekRoom, likely: LikelyCall): string {
  const kept = room.budget - room.forNew
  const share = kept > 0 ? ` (the other ${minutesWords(kept)} are kept for fixes that already wait for you)` : ''
  if (room.forNew < FIX_READ_FLOOR_MINUTES) {
    return `Waiting for your time: ${minutesWords(room.forNew)} a week are left for new fixes${share}, less than the ${FIX_READ_FLOOR_MINUTES} minutes one takes to read, and this one is likely to need you (${likely.basis}). Read some, or give it more time.`
  }
  return `Waiting for your time: the fixes started in the last 7 days already take at least ${minutesWords(room.used)} to read, and ${minutesWords(room.forNew)} a week are for new ones${share}. This one is likely to need you too (${likely.basis}). It starts when an earlier one is 7 days old.`
}
