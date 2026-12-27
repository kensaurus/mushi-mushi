/**
 * FILE: apps/admin/src/lib/facts.ts
 * PURPOSE: One fact, one place (owner's console audit, 2026-12-16; promise N4 "displays agree with
 *          each other"). Every number here has an id, ONE name, ONE compute function (from the one
 *          server field it rests on) and ONE wording function. A page that shows the number calls
 *          these and tags the element with `factAttrs(id, value)`, so a test can render every page
 *          from one fixture and check that each id reads the same everywhere
 *          (facts.crossPage.test.tsx).
 *
 *          The audit found three numbers said two ways:
 *            - reading time: Home said "≥2½ h" (10 minutes × the count), Sign-offs "at least 8½
 *              hours" (each fix's own time). Both now show the server's one sum,
 *              `highUnreadLeastMinutes` (hold-decisions-db.ts heldReadLeastMinutes).
 *            - "Shipped with no decision 68/75" (Fixes) beside "Held fixes shipped unsigned 61/75"
 *              (Home, Promises): two different facts, now named apart, "(all fixes)" and "(held only)".
 *            - "Shipped before a person read it 75/75" beside Sign-offs' "61 not read": a read
 *              before shipping, over every fix, against a read after shipping, over held fixes.
 *
 *          A fact's value is a count, or a count out of a total. Null: not known, and then a page
 *          says so; it never shows a number made up from another one.
 *
 *          Numbers shown on one page only belong in lib/metricRegistry.test.ts's registry until a
 *          second page shows them; then they move here.
 */

import type { HeldCounts } from './heldCounts'
import type { PromiseHealthMetric } from './promiseHealth'
import { minutesWords, type AttentionSummary } from './attention'

export type FactId =
  | 'held.read_least_minutes'
  | 'held.shipped_past_hold_30d'
  | 'held.not_read_since_ship_30d'
  | 'held.shipped_unsigned_30d'
  | 'fixes.shipped_no_decision_30d'
  | 'fixes.shipped_before_read_30d'
  | 'supervision.debt_minutes'
  | 'supervision.week_minutes'

export interface FactValue {
  value: number
  /** The total it is out of, when it has one. */
  of?: number
}

interface FactDef {
  id: FactId
  /** The one name a page shows for it. Unique: two facts never share a name. */
  name: string
  /** What it counts, for the (i) and the screen reader. */
  scope: string
  /** The one wording of its value. */
  words: (v: FactValue) => string
}

/**
 * "Came back", one meaning everywhere it is counted (owner's review r5, 2026-12-17): the SAME problem
 * was seen again after its fix went live. N4's split counts it (server _shared/looked-again.ts).
 * The regression watch counts something else, anything that broke after a merge, CI on the merge
 * included (ADR 0035), and is never called "came back" or "regressed" beside it.
 */
export const CAME_BACK = {
  words: 'came back',
  scope: 'the same problem was seen again after the fix went live',
} as const

/**
 * One set of words per state (console review 2026-12-18, G3): Home's legends, Promises' split and
 * their (i) said "not seen" / "checked, not seen", "too early" / "no chance yet", and "read twice" for
 * the same keys. Each key now reads one way everywhere; legends and mid-sentence uses take
 * `stateWord`, which lowers the first letter.
 *   - verified: a second read against the code agreed (security evidence, ADR 0133).
 *   - not_seen: something looked again after the fix went live and did not see the problem. Not
 *     proof (ADR 0139: confirmed is the only "fixed").
 *   - no_chance: nothing has looked since the fix went live.
 */
export const STATE_WORDS = {
  verified: 'Checked by a second read',
  not_seen: 'Checked, not seen again',
  no_chance: 'Too new to check',
} as const

/** A state's words inside a sentence or a legend: "checked, not seen again". */
export function stateWord(key: keyof typeof STATE_WORDS): string {
  const w = STATE_WORDS[key]
  return w.charAt(0).toLowerCase() + w.slice(1)
}

export const BROKE_AFTER_MERGE = {
  name: 'Broke something after merging',
  scope: 'Shipped fixes the regression watch flagged: CI failed on the merge, an error rose, or the bug returned',
} as const

const outOf = (v: FactValue) => (v.of == null ? `${v.value}` : `${v.value} of ${v.of}`)

/**
 * "at least 8½ hours" for a lower bound in minutes: a sum of lower
 * bounds is said as one, to the half hour below, never rounded up past what was summed (r4 P1-4).
 */
export function atLeastWords(minutes: number): string {
  if (minutes < 60) return `at least ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  const halves = Math.floor(minutes / 30) / 2
  const whole = Math.floor(halves)
  const words = halves === whole ? `${whole}` : whole === 0 ? '½' : `${whole}½`
  return `at least ${words} ${halves === 1 ? 'hour' : 'hours'}`
}

export const FACTS: Readonly<Record<FactId, FactDef>> = {
  'held.read_least_minutes': {
    id: 'held.read_least_minutes',
    name: 'Time to read the unread high-risk held fixes',
    scope: "Each unread high-risk held fix's own reading time at its lower bound, added up (a fix with no file list counts 10 minutes).",
    words: (v) => atLeastWords(v.value),
  },
  'held.shipped_past_hold_30d': {
    id: 'held.shipped_past_hold_30d',
    name: 'Held fixes that went live without an OK',
    scope: 'Fixes the AI review held that shipped inside a batch in the last 30 days, and older ones nobody read.',
    words: (v) => `${v.value} held ${v.value === 1 ? 'fix' : 'fixes'} went live without an OK`,
  },
  'held.not_read_since_ship_30d': {
    id: 'held.not_read_since_ship_30d',
    name: 'Held fixes not read since shipping',
    scope: 'Of the held fixes that went live without an OK, however long ago, the ones no person has read since they shipped.',
    words: (v) => `${v.value} not read since shipping`,
  },
  'held.shipped_unsigned_30d': {
    id: 'held.shipped_unsigned_30d',
    name: 'Went live without an OK, unsigned (held only)',
    scope: "Held fixes that shipped with no person's decision before they shipped, out of every fix shipped in the window.",
    // "61 held, out of 75 fixes shipped": the total names its own scope (every fix), so it never reads
    // as 75 held fixes beside Sign-offs' 61.
    words: (v) => (v.of == null ? `${v.value} held` : `${v.value} held, out of ${v.of} fixes shipped`),
  },
  'fixes.shipped_no_decision_30d': {
    id: 'fixes.shipped_no_decision_30d',
    name: 'Shipped with no decision (all fixes)',
    scope: 'Every fix shipped in 30 days, held or not, with no merge or fold decision recorded (a batch ship, or a PR merged outside).',
    words: outOf,
  },
  'supervision.debt_minutes': {
    id: 'supervision.debt_minutes',
    name: 'Waiting for you to read',
    scope: "The least time it takes to read what waits on you, across your apps: held high-risk fixes nobody read since they shipped (Changes to read), and open pull requests the AI review held. Each at its reading time's lower bound.",
    words: (v) => atLeastWords(v.value),
  },
  'supervision.week_minutes': {
    id: 'supervision.week_minutes',
    name: "This week's new reading",
    scope: 'The fixes Mushi Mushi started on its own in the last 7 days that are likely to need you, at the least time they take to read, out of the part of your week for new fixes. What already waits is not in it.',
    words: ({ value, of = 0 }) =>
      value === 0
        ? `none of the ${minutesWords(of)} for new fixes used`
        : value > of
          ? `${atLeastWords(value)}, over the ${minutesWords(of)} for new fixes`
          : `${atLeastWords(value)} of the ${minutesWords(of)} for new fixes`,
  },
  'fixes.shipped_before_read_30d': {
    id: 'fixes.shipped_before_read_30d',
    name: 'Shipped before anyone read the diff (all fixes)',
    scope: 'Every fix shipped in 30 days, held or not, that shipped before a person read its diff. Changes to read counts a read after shipping.',
    words: outOf,
  },
}

/** The fact's value in its one wording. */
export function factWords(id: FactId, v: FactValue): string {
  return FACTS[id].words(v)
}

/**
 * The attributes a page puts on the element that shows a fact: the cross-page test reads them. The
 * value is "61" or "61/75"; an unknown value is "unknown".
 */
export function factAttrs(id: FactId, v: FactValue | null): { 'data-fact': FactId; 'data-fact-value': string } {
  return { 'data-fact': id, 'data-fact-value': v == null ? 'unknown' : v.of == null ? `${v.value}` : `${v.value}/${v.of}` }
}

// ── Compute: one function per fact, from the one field it rests on ────────────────────────────

/** held.read_least_minutes: the server's sum. An older server does not send it: unknown, never count × 10. */
export function heldReadLeast(c: Pick<HeldCounts, 'highUnreadLeastMinutes'>): FactValue | null {
  return typeof c.highUnreadLeastMinutes === 'number' ? { value: c.highUnreadLeastMinutes } : null
}

/** held.shipped_past_hold_30d */
export function heldShippedPastHold(c: Pick<HeldCounts, 'shipped'>): FactValue {
  return { value: c.shipped }
}

/** held.not_read_since_ship_30d */
export function heldNotReadSinceShip(c: Pick<HeldCounts, 'unreviewed'>): FactValue {
  return { value: c.unreviewed }
}

/** held.shipped_unsigned_30d: N6's `held_shipped_without_person`, out of every fix shipped. */
export function heldShippedUnsigned(m: Pick<PromiseHealthMetric, 'value' | 'of'>): FactValue | null {
  return m.value == null ? null : { value: m.value, ...(m.of == null ? {} : { of: m.of }) }
}

/** The promise metric each fact is, when it is one: Home, Promises and Judge word it through the fact. */
export const METRIC_FACT: Readonly<Record<string, FactId>> = {
  held_shipped_without_person: 'held.shipped_unsigned_30d',
}

/** fixes.shipped_no_decision_30d (Fixes › Supervision). */
export function shippedNoDecision(s: { noDecision?: number; shipped: number }): FactValue | null {
  return s.noDecision === undefined ? null : { value: s.noDecision, of: s.shipped }
}

/** fixes.shipped_before_read_30d (Fixes › Supervision). */
export function shippedBeforeRead(s: { shippedUnread: number | null; shipped: number }): FactValue | null {
  return s.shippedUnread === null ? null : { value: s.shippedUnread, of: s.shipped }
}

/** supervision.debt_minutes: the server's one sum (attention-budget-db.ts ownerDebt); null when not read. */
export function supervisionDebt(a: Pick<AttentionSummary, 'debt'> | null | undefined): FactValue | null {
  return a?.debt ? { value: a.debt.minutes } : null
}

/** supervision.week_minutes: the week as the gate reads it; null while no time is set, or when not read. */
export function weekReading(a: Pick<AttentionSummary, 'week'> | null | undefined): FactValue | null {
  return a?.week ? { value: a.week.usedMinutes, of: a.week.forNewMinutes } : null
}
