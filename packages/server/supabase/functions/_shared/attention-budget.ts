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
 *          Attention budget: "minutes a week I can read fixes", set by the owner in the console.
 *          Unset, nothing is throttled and the console asks for it. Set, a fix Mushi Mushi would
 *          start on its own that is likely to need a person starts only while the debt plus that
 *          fix's reading time stays within the budget; otherwise it waits ("Waiting for your time").
 *          A person's own "Fix it", and fixes unlikely to need a person, never wait. Projected debt also
 *          counts the automatic fixes already started and not yet reviewed (in flight), each at the
 *          10-minute floor: a fix started a minute ago needs a person too, before its review lands.
 *
 *          Likely to need a person (D31, amended 2026-12-17 on the owner's decision that a low-risk
 *          fix the reviewer holds goes back to the agent): the call is made per risk tier of the
 *          report (report-risk.ts), not per app.
 *            - high: always likely. High-risk fixes always wait for the owner.
 *            - unknown: always likely. Unknown is never low.
 *            - low: the app's own record. Of its last LIKELY_HISTORY reviewed fixes for low-risk
 *              reports, the share that needed a person (fix-risk.ts: high or unknown risk, or a hold
 *              that was not low risk). At or above LIKELY_PERSON_SHARE it is likely; under
 *              LIKELY_MIN such fixes there is no record yet, so it is likely too.
 */

/** A likely fix's reading time when it is started: ADR 0124's high-risk floor, as Sign-offs uses. */
export const FIX_READ_FLOOR_MINUTES = 10
/** How many of an app's latest reviewed fixes its record is read from. */
export const LIKELY_HISTORY = 30
/** Fewer reviewed fixes than this is no record: the next one counts as likely to need a person. */
export const LIKELY_MIN = 10
/** At or above this share of them needing a person, the next one is likely to. */
export const LIKELY_PERSON_SHARE = 0.5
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
  const likely = needed / recent.length >= LIKELY_PERSON_SHARE
  return { likely, basis: `${needed} of the last ${recent.length} reviewed low-risk fixes needed a person`, needed, of: recent.length }
}

/** A budget as the owner may set it: whole minutes in range, or null to clear. Anything else is refused. */
export function parseBudgetMinutes(v: unknown): { ok: true; minutes: number | null } | { ok: false; message: string } {
  if (v === null) return { ok: true, minutes: null }
  if (typeof v !== 'number' || !Number.isInteger(v)) return { ok: false, message: 'Send whole minutes a week, or null to clear it.' }
  if (v < BUDGET_MIN_MINUTES || v > BUDGET_MAX_MINUTES) return { ok: false, message: `Between ${BUDGET_MIN_MINUTES} minutes and ${BUDGET_MAX_MINUTES / 60} hours a week.` }
  return { ok: true, minutes: v }
}

export type AttentionVerdict =
  | { allowed: true; why: 'no_budget' | 'unlikely' | 'within' }
  | { allowed: false; brake: 'attention_budget'; reason: string }

/** "at least 8½ hours": a sum of lower bounds, to the half hour below (the console's atLeastWords). */
export function minutesWords(minutes: number): string {
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  const halves = Math.floor(minutes / 30) / 2
  const whole = Math.floor(halves)
  const words = halves === whole ? `${whole}` : whole === 0 ? '½' : `${whole}½`
  return `${words} ${halves === 1 ? 'hour' : 'hours'}`
}

/**
 * Start a fix Mushi Mushi would start on its own, or let it wait for the owner's time. `debt` null:
 * it could not be read, so a likely fix waits (fail closed, as the ask cap does); `budget` null:
 * the owner has not set one, so nothing waits.
 */
export function attentionVerdict(input: { budget: number | null; debt: number | null; likely: LikelyCall; fixMinutes?: number; inFlight?: number }): AttentionVerdict {
  if (input.budget == null) return { allowed: true, why: 'no_budget' }
  if (!input.likely.likely) return { allowed: true, why: 'unlikely' }
  if (input.debt == null) {
    return { allowed: false, brake: 'attention_budget', reason: 'Waiting for your time: Mushi Mushi could not add up what waits for you to read, so it starts no fix that is likely to need you now. It tries again on the next run.' }
  }
  const fix = input.fixMinutes ?? FIX_READ_FLOOR_MINUTES
  const started = (input.inFlight ?? 0) * FIX_READ_FLOOR_MINUTES
  if (input.debt + started + fix <= input.budget) return { allowed: true, why: 'within' }
  const flight = input.inFlight ? `, ${input.inFlight} more already started will need you too` : ''
  return {
    allowed: false,
    brake: 'attention_budget',
    reason: `Waiting for your time: at least ${minutesWords(input.debt)} of fixes already wait for you to read${flight}, against your ${minutesWords(input.budget)} a week, and this one is likely to need you too (${input.likely.basis}). It starts once you read some.`,
  }
}
