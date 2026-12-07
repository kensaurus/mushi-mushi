/**
 * FILE: packages/server/supabase/functions/_shared/scope-decision.ts
 * PURPOSE: When the AI review's only objection is that a fix changes more than its report asked
 *          for, a person decides (lead, 2026-12-07; ADR 0030 amendment). The verdict stays
 *          "fix_first", so nothing merges by itself, and the review's needs_human_decision carries a
 *          note that names the files. "fix_first" with a decision never happens otherwise (a
 *          decision raises a verdict to hold), so the pair is the signal.
 *
 *          Every place that acts on a verdict reads it through scopeIsOnlyObjection: both follow-up
 *          gates (no paid run), "Decide for me" (no close, no redo), the merge queue, the labels and
 *          the pull request comment. Pure, no imports: the api bundles load it.
 *
 *          Why: of 991 reviews in 30 days on the owner's apps, scope creep alone stopped 4 merges.
 *          Two warnings were wrong, one partly right, and one right only to the letter (the same
 *          security hole in another file). "Decide for me" closed three of those pull requests.
 */

/** Every note this module writes starts with this: no other needs_human_decision does. */
const NOTE_START = 'It also changes '
const NAMED = 3
const PATH_MAX = 200

/** The decision note: the files the review named that this pull request really changes. */
export function scopeNote(named: readonly string[] | null | undefined, changed: readonly string[] | null | undefined): string {
  const inPr = new Set((changed ?? []).map((f) => f.trim()))
  const files = [...new Set((named ?? []).map((f) => (typeof f === 'string' ? f.trim() : '')).filter((f) => f && f.length <= PATH_MAX && inPr.has(f)))]
  if (files.length === 0) {
    return `${NOTE_START}files the report did not ask for, but the review could not name a file in this pull request. Merge it, or ask for changes.`
  }
  const shown = files.slice(0, NAMED)
  const more = files.length - shown.length
  const list = more > 0 ? `${shown.join(', ')} and ${more} more` : shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
  return `${NOTE_START}${list}, which the report did not ask for. Merge it, or ask for changes.`
}

/** A review row, a public review or a normalized review: the two fields that make the signal. */
export interface ScopeSignal {
  verdict?: string | null
  needs_human_decision?: string | null
  needsHumanDecision?: string | null
}

/** True when the review's only objection is files beyond the report: a person decides. */
export function scopeIsOnlyObjection(review: ScopeSignal | null | undefined): boolean {
  if (!review || review.verdict !== 'fix_first') return false
  const note = review.needs_human_decision ?? review.needsHumanDecision ?? ''
  return typeof note === 'string' && note.startsWith(NOTE_START)
}

/** What a person reads, wherever the verdict is named. */
export const PERSON_DECIDES = 'a person decides'
export const PERSON_DECIDES_WHY = 'The review\'s only objection is files beyond what the report asked for, so a person decides: merge it, or ask for changes.'
