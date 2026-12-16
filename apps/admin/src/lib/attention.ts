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
 *          Unset, nothing waits and the console asks for it.
 */

import { atLeastWords } from './facts'

export interface AttentionSummary {
  /** The release flag is on for this app: automatic fixes likely to need a person can wait. */
  gateOn: boolean
  budgetMinutes: number | null
  debt: { minutes: number; heldShippedMinutes: number; openHeldMinutes: number; openHeld: number; apps: number } | null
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
