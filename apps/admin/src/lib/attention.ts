/**
 * FILE: apps/admin/src/lib/attention.ts
 * PURPOSE: Supervision debt and the attention budget in the console (owner's console audit,
 *          2026-12-16). The server works both out once (_shared/attention-budget-db.ts) and sends
 *          them with Promise health (`attention`); the gate that holds automatic fixes reads the same
 *          number, so what Home shows is what the gate acts on.
 *
 *          Debt: the least time the app owner needs to read what waits on a person, across their
 *          apps: held high-risk fixes nobody read since they shipped (Sign-offs) and open pull
 *          requests the AI review held. Budget: the owner's own "minutes a week I can read fixes".
 *          Unset, nothing waits and the console asks for it. Set, it is compared with the week's NEW
 *          reading only (ADR 0142): the debt is a pile with its own number, never set against the week.
 */

import { atLeastWords } from './facts'

export interface AttentionSummary {
  /** The release flag is on for this app: automatic fixes likely to need a person can wait. */
  gateOn: boolean
  budgetMinutes: number | null
  debt: { minutes: number; heldShippedMinutes: number; openHeldMinutes: number; openHeld: number; agedOutMinutes?: number; agedOutCount?: number; apps: number } | null
  /** The last 7 days as the gate reads them; null: no budget, or not read; absent: an older server. */
  week?: { budgetMinutes: number; backlogShare: number; forNewMinutes: number; usedMinutes: number; leftMinutes: number; started: number } | null
  /** Automatic fixes that waited for the owner's time in the last day, on this app; null: not read. */
  waiting: number | null
  record: { likely: boolean; basis: string; needed: number; of: number } | null
  /** The person looking owns the app: the budget is theirs to set. */
  canSet: boolean
}

/** "2 hours a week", "45 minutes a week". */
export function budgetWords(minutes: number): string {
  if (minutes < 60 || minutes % 30 !== 0) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} a week`
  const h = minutes / 60
  return `${Number.isInteger(h) ? h : `${Math.floor(h)}½`} ${h === 1 ? 'hour' : 'hours'} a week`
}

/** "2 hours", "45 minutes": exact, for a time the owner set. */
export function minutesWords(minutes: number): string {
  return budgetWords(minutes).replace(/ a week$/, '')
}

/**
 * What of the pile shipped over 30 days ago and was never read: "7 unread for over 30 days"; null when
 * nothing did, or an older server. Short, because Home's promise row shows it on one line: the longer
 * "7 shipped over 30 days ago and nobody ever read them (at least 35½ hours)" was cut to "7 shipped
 * over 30 days ag…" (console review 2026-12-18, G6). `withTime` adds the reading time, for the
 * places that have the room (the reading-time drawer).
 */
export function agedOutWords(a: AttentionSummary, opts: { withTime?: boolean } = {}): string | null {
  const n = a.debt?.agedOutCount ?? 0
  if (!a.debt || n === 0) return null
  const words = `${n} unread for over 30 days`
  return opts.withTime ? `${words} (${atLeastWords(a.debt.agedOutMinutes ?? 0)})` : words
}

/** How long the pile lasts at the time the owner keeps for it: "at 30 minutes a week, at least 17 weeks". */
export function backlogPaceWords(a: AttentionSummary): string | null {
  if (!a.debt || !a.week || a.debt.minutes === 0) return null
  const kept = a.week.budgetMinutes - a.week.forNewMinutes
  if (kept <= 0) return null
  const weeks = Math.ceil(a.debt.minutes / kept)
  return `at ${minutesWords(kept)} a week, at least ${weeks} ${weeks === 1 ? 'week' : 'weeks'}`
}

/** Where the debt comes from, in words: "held fixes that shipped: at least 8½ hours · 2 open held pull requests: at least 20 minutes". */
export function debtPartsWords(a: AttentionSummary): string | null {
  if (!a.debt) return null
  const parts = [`held fixes that shipped, unread: ${atLeastWords(a.debt.heldShippedMinutes)}`]
  if (a.debt.openHeld > 0) parts.push(`${a.debt.openHeld} open held ${a.debt.openHeld === 1 ? 'pull request' : 'pull requests'}: ${atLeastWords(a.debt.openHeldMinutes)}`)
  return `${parts.join(' · ')}${a.debt.apps > 1 ? `, across your ${a.debt.apps} apps` : ''}`
}

/** "Waiting for your time: 3 fixes" for Home, or null when none waited (or the gate is off). */
export function waitingWords(a: AttentionSummary): string | null {
  if (!a.gateOn || !a.waiting) return null
  return `Waiting for your time: ${a.waiting} ${a.waiting === 1 ? 'fix' : 'fixes'} likely to need you, in the last day`
}
