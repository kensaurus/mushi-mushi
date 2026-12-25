/**
 * FILE: packages/server/supabase/functions/_shared/screen-pairwise.ts
 * PURPOSE: The side-by-side check of a screen that seems to have got worse
 *          (ADR 0122 decision 7, operators' feature pairwise_screen_hold). A judge
 *          scoring one screen at a time swings by up to 3 points on the same
 *          picture; asked "which of these two is better", with the order
 *          swapped between rounds, it is steadier and its position bias
 *          cancels out. A page past the hold line holds only when the old
 *          screen wins at least 2 of 3 rounds; otherwise it is "Not
 *          conclusive", which is never a pass.
 *
 *          Pure: screen-pairwise-db.ts asks the judge and stores the votes on
 *          the head page row (ux_surfaces.pairwise); screen-pair.ts reads them.
 */

export type PairVote = 'base' | 'head' | 'tie'

/** What a head page row keeps: the votes in round order, or why none could be asked. */
export interface PairwiseRecord {
  votes: PairVote[]
  /** The model that judged, or null when nothing was asked. */
  model: string | null
  at: string
  /** Set when the comparison could not be asked (no screenshot, no key, a bad answer). */
  failed?: string
}

export const PAIRWISE_ROUNDS = 3

/** A check waits this long after its capture for the side-by-side looks; then it says Not checked. */
export const PAIRWISE_WAIT_MS = 3 * 3600_000

/** The pages a stored screens check still waits on for their side-by-side look (its evidence.needsPairwise). */
export function pagesAwaitingLook(checks: ReadonlyArray<{ id: string; evidence?: unknown }> | null | undefined): string[] {
  const e = (checks ?? []).find((c) => c.id === 'screens')?.evidence as { needsPairwise?: unknown } | undefined
  return Array.isArray(e?.needsPairwise) ? e.needsPairwise.filter((p): p is string => typeof p === 'string') : []
}

/** Round 0 and 2 show the base first, round 1 the head first. */
export function baseFirst(round: number): boolean {
  return round % 2 === 0
}

export function pairwisePrompt(path: string, app: string): { system: string; user: string } {
  return {
    system: [
      'You compare two screenshots of the same page of one app, taken before and after a code change.',
      'Judge only what a person using the app would notice: is the page complete, clear and working?',
      'Missing content, broken layout, overlapping or cut-off text, unreadable contrast and lost controls make a screen worse.',
      'A different but equally good design is "same". Do not prefer a screen for being first or second.',
      'Answer with JSON only: {"better":"A"|"B"|"same","why":"one short sentence"}.',
    ].join(' '),
    user: `Page ${path.slice(0, 200)} of ${app.slice(0, 120)}. Screenshot A is first, screenshot B second. Which is better for a person using the app?`,
  }
}

/** The pick in a judge's answer, or null when it gave none. */
export function parsePairwiseAnswer(text: string): 'A' | 'B' | 'same' | null {
  const m = /\{[\s\S]*\}/.exec(text)
  if (!m) return null
  try {
    const better = String((JSON.parse(m[0]) as { better?: unknown }).better ?? '').trim().toLowerCase()
    if (better === 'a') return 'A'
    if (better === 'b') return 'B'
    if (better === 'same' || better === 'tie' || better === 'equal') return 'same'
    return null
  } catch {
    return null
  }
}

/** The vote of one round, from its pick and which side was shown first. */
export function voteOf(round: number, pick: 'A' | 'B' | 'same'): PairVote {
  if (pick === 'same') return 'tie'
  const first: PairVote = baseFirst(round) ? 'base' : 'head'
  const second: PairVote = first === 'base' ? 'head' : 'base'
  return pick === 'A' ? first : second
}

/**
 * pending   no record yet: the page waits for its side-by-side look
 * failed    it could not be asked: Not checked
 * base      the old screen won at least 2 of 3: the drop holds
 * not_base  it did not: Not conclusive
 */
export function pairwiseOutcome(record: PairwiseRecord | null | undefined): 'pending' | 'failed' | 'base' | 'not_base' {
  if (!record) return 'pending'
  if (record.failed || record.votes.length < PAIRWISE_ROUNDS) return 'failed'
  return record.votes.filter((v) => v === 'base').length * 2 > record.votes.length ? 'base' : 'not_base'
}

/** A stored record, or null when the value is not one. */
export function parsePairwiseRecord(value: unknown): PairwiseRecord | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (!Array.isArray(v.votes) || typeof v.at !== 'string') return null
  const votes = v.votes.filter((x): x is PairVote => x === 'base' || x === 'head' || x === 'tie')
  return { votes, model: typeof v.model === 'string' ? v.model : null, at: v.at, ...(typeof v.failed === 'string' ? { failed: v.failed } : {}) }
}
