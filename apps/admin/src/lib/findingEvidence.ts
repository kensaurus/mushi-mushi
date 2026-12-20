/**
 * FILE: apps/admin/src/lib/findingEvidence.ts
 * PURPOSE: The one mark for a finding (2026-12-17). The most alarming red × on the Apps page,
 *          "Secret function open to anyone" on 5 apps, was a guess from the words in a function.
 *          Red is now kept for what was checked. A finding the server calls `suspected`
 *          (_shared/finding-evidence.ts) gets the quiet grey ○ and the word "Suspected".
 */

import type { RunStatus } from '../components/signal/StatusMark'

type Evidence = 'checked' | 'suspected' | undefined

/** The word beside the grey mark, and what it means (a tooltip, never a sentence on the page). */
export const SUSPECTED_WORD = 'Suspected'
export const SUSPECTED_HINT = 'Suspected: Mushi Mushi worked this out from code or a missing setting. It has not checked the real thing, so it may be fine.'

export function isSuspected(f: { evidence?: Evidence }): boolean {
  return f.evidence === 'suspected'
}

/** A finding counts as serious only when it was checked. */
export function isSeriousFinding(f: { severity?: string | null; evidence?: Evidence }): boolean {
  return !isSuspected(f) && ['critical', 'error', 'high'].includes((f.severity ?? '').toLowerCase())
}

/** The mark and its word for one finding or one row of them. */
export function findingMark(f: { severity: 'info' | 'warn' | 'error'; evidence?: Evidence }): { status: RunStatus; word: string } {
  if (isSuspected(f)) return { status: 'idle', word: SUSPECTED_WORD }
  if (f.severity === 'error') return { status: 'failed', word: 'Serious' }
  return f.severity === 'warn' ? { status: 'waiting', word: 'Look at' } : { status: 'idle', word: 'Note' }
}
