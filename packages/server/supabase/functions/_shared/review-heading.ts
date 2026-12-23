/**
 * FILE: _shared/review-heading.ts
 * PURPOSE: The one line above an AI review, and why the verdict is what it is. The pull request
 *          comment, the console's review card, MCP and the CLI all show these words.
 *
 *          "N things to change" counts only what must change (major or blocker). When a rule raised
 *          the verdict and nothing must change, the line names the rule: "Look first: this removes
 *          something that was there" (2026-12-23: it said "2 things to change" over two small notes).
 */

import { PERSON_DECIDES, scopeIsOnlyObjection } from './scope-decision.ts'

export interface HeadedReview {
  verdict: 'merge' | 'fix_first' | 'hold'
  findings: ReadonlyArray<{ severity: string }>
  removes_behavior: readonly string[]
  rules_applied: readonly string[]
  needs_human_decision: string | null
  experience?: { removals_asked?: readonly string[] } | null
}

export const VERDICT_LABEL: Record<HeadedReview['verdict'], string> = {
  merge: 'merge',
  fix_first: 'fix first',
  hold: 'hold',
}

/** The verdict rules, as stored in `rules_applied`, that ask a person to look and name no change to make. */
export const RULE_REMOVES = 'The diff removes existing behaviour.'
export const RULE_CI = 'CI is failing on the PR.'
export const RULE_RISK = 'The review rates the risk high.'
export const RULE_TRUNCATED = 'Part of the diff was too large to review.'
export const RULE_SCOPE = 'The diff changes more than the report asked for.'

const LOOK: Record<string, string> = {
  [RULE_CI]: 'Fix first: the checks fail on this pull request',
  [RULE_RISK]: 'Look first: the review rates the risk high',
  [RULE_TRUNCATED]: 'Look first: part of the change was too large to review',
  [RULE_SCOPE]: 'Look first: this changes more than the report asked for',
}

function removesLine(review: HeadedReview): string {
  const asked = review.experience?.removals_asked ?? []
  const allowed = asked.length === review.removes_behavior.length && asked.every((a) => a === 'yes')
  return `Look first: this removes something that was there${allowed ? '; the report allows it' : ''}`
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

export function reviewHeading(review: HeadedReview): string {
  if (scopeIsOnlyObjection(review)) return 'A person decides'
  if (review.verdict === 'hold') return "Hold: don't merge this as it is"
  const notes = review.findings.length
  if (review.verdict === 'merge') return notes ? `Looks good to merge (${count(notes, 'small note')})` : 'Looks good to merge'
  const must = review.findings.filter((f) => f.severity !== 'minor').length
  if (must) return `Fix first: ${count(must, 'thing')} to change before this merges`
  const rule = review.rules_applied[0]
  if (rule && rule !== RULE_REMOVES) return LOOK[rule] ?? `Look first: ${rule.replace(/\.$/, '').replace(/^The /, 'the ')}`
  // The reviewer may have said "fix first" itself: a removal is then still what to look at.
  if (review.removes_behavior.length) return removesLine(review)
  return notes ? `Look first: ${count(notes, 'small note')}, nothing that must change` : 'Look first: read the review before this merges'
}

/** Why Mushi Mushi raised the verdict above what the reviewer said; null when it did not. */
export function verdictReason(review: Pick<HeadedReview, 'verdict' | 'rules_applied' | 'needs_human_decision'>): string | null {
  if (!review.rules_applied.length) return null
  return `Mushi Mushi set the verdict to "${scopeIsOnlyObjection(review) ? PERSON_DECIDES : VERDICT_LABEL[review.verdict]}": ${review.rules_applied.join(' ')}`
}
