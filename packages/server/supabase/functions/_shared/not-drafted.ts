/**
 * FILE: packages/server/supabase/functions/_shared/not-drafted.ts
 * PURPOSE: Why Mushi Mushi diagnosed a report and drafted no fix on its own (ADR 0127 §4): its
 *          source's fixes rarely ship, or enough of Mushi Mushi's own fixes already wait for a
 *          person. ask-cap-db.ts stores it once in `custom_metadata.not_drafted`; bug-state.ts says
 *          it on the bug, where the person looks for the fix. Pure.
 */

export type NotDraftedWhy = 'source_floor' | 'ask_cap'

export interface NotDrafted {
  why: NotDraftedWhy
  at: string
}

/** The stored note, or null: none, unreadable, or from before the report was last reopened. */
export function notDraftedOf(value: unknown, reopenedAt?: string | null): NotDrafted | null {
  const v = value as { why?: unknown; at?: unknown } | null | undefined
  if (!v || typeof v !== 'object' || (v.why !== 'source_floor' && v.why !== 'ask_cap') || typeof v.at !== 'string') return null
  const reopened = Date.parse(reopenedAt ?? '')
  return Number.isFinite(reopened) && reopened > Date.parse(v.at) ? null : { why: v.why, at: v.at }
}

/** What the bug says. In the past tense: how many fixes wait changes after it is stored. */
export function notDraftedNote(n: NotDrafted): string {
  return n.why === 'source_floor'
    ? "Mushi Mushi drafted no fix on its own: measured across Mushi Mushi's own apps, few of its fixes for this kind of report shipped."
    : 'Mushi Mushi drafted no fix on its own, because enough of its fixes were already waiting for your OK.'
}
