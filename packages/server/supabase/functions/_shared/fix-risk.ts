/**
 * FILE: packages/server/supabase/functions/_shared/fix-risk.ts
 * PURPOSE: One answer to "how risky is this fix, and does a person read it?" (owner, 2026-12-17: "a
 *          low-risk fix the reviewer holds goes back to the agent … High-risk fixes always wait for
 *          him"). Used by the attention budget (attention-budget-db.ts), the open-PR limit
 *          (open-fix-prs-db.ts), the review follow-ups (review-followup) and "Decide for me"
 *          (merge-queue/auto-decide.ts), so the four never disagree.
 *
 *          Two sources, the stricter one wins: the files the fix changes (quality-gate.ts
 *          changeRisk, stored for an open PR in `fix_attempts.expectation`) and the AI review's own
 *          `fix_reviews.risk`. The review alone called a checkout change low risk (2026-12-16).
 *          Neither known is 'unknown', and unknown is never low.
 *
 * Pure and import-free: it ships in api, api-ext and api-loop (upload budgets).
 */

export type FixRisk = 'low' | 'medium' | 'high' | 'unknown'
export type PathRisk = 'low' | 'medium' | 'high'

/** The stored path risk of a fix (expectation-contract.ts, from its real file list); null when there is none. */
export function storedPathRisk(expectation: unknown): PathRisk | null {
  const r = (expectation as { risk?: unknown } | null | undefined)?.risk
  return r === 'low' || r === 'medium' || r === 'high' ? r : null
}

/**
 * The fix's risk. `path`: from its files, null when they are not known. `review`: the AI review's
 * 'low' | 'med' | 'high'. Low needs the review to say low; ordinary app code the review calls low
 * risk is low (path 'medium' means "other code", not a warning).
 */
export function fixRiskOf(input: { path: PathRisk | null; review: string | null | undefined }): FixRisk {
  if (input.path === 'high' || input.review === 'high') return 'high'
  if (input.review === 'low') return 'low'
  if (input.review === 'med' || input.review === 'medium') return 'medium'
  return 'unknown'
}

/**
 * Does a fix the AI review stopped wait for a person to read it? High and unknown risk always do. A
 * low-risk one never does: its findings go back to the agent. Between the two, "fix first" is the
 * agent's work and a hold is a person's.
 */
export function personReads(verdict: string | null | undefined, risk: FixRisk): boolean {
  if (verdict !== 'hold' && verdict !== 'fix_first') return false
  if (risk === 'high' || risk === 'unknown') return true
  return risk === 'medium' && verdict === 'hold'
}

/**
 * Is this fix kept open for a person, whatever its review or CI says? "Decide for me" never closes one
 * that is. High and unknown risk only: the owner ruled on high (2026-12-17). A medium-risk hold counts
 * as a person's read while it is open, and "Decide for me", where it is on, still closes it six hours
 * after the review, as before. To keep those open too, add `|| risk === 'medium'` here.
 */
export function keptForPerson(risk: FixRisk): boolean {
  return risk === 'high' || risk === 'unknown'
}
