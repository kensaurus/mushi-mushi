import { describe, expect, it } from 'vitest'
import { formatReviewComment, normalizeReview, toPublicReview, type AgentPrReviewRaw, type FixReviewRow } from '../../supabase/functions/_shared/fix-review.ts'

const RAW = { verdict: 'merge', fixes_report: true, risk: 'low', findings: [], scope_creep: false, removes_behavior: [], needs_human_decision: null, summary: 'ok' }
const small = { severity: 'minor', file: 'a.ts', line: 1, issue: 'A small note', suggested_fix: 'Tidy it' }
const CTX = { ciFailed: false, diffTruncated: false, sourceOmitted: false }

function both(over: object, ctx: object = {}) {
  const review = normalizeReview({ ...RAW, ...over } as unknown as AgentPrReviewRaw, { ...CTX, ...ctx } as never)
  const comment = formatReviewComment(review, { model: 'm', headSha: 'abcdef1', diff: { shownFiles: 1, totalFiles: 1, truncated: false }, reportUrl: null })
  const shown = toPublicReview({ ...review, status: 'completed', head_sha: 'abcdef1' } as unknown as FixReviewRow, 'abcdef1')
  expect(comment.split('\n')[0]).toBe(`### Mushi Mushi review: ${shown.heading}`)
  if (shown.verdictReason) expect(comment).toContain(`_${shown.verdictReason}_`)
  return { verdict: review.verdict, heading: shown.heading, reason: shown.verdictReason, comment }
}

describe('the line above a review', () => {
  it('names the removal when only a rule raised the verdict, and counts no small notes as changes', () => {
    const r = both({ findings: [small, small], removes_behavior: ['The old link'] })
    expect(r).toMatchObject({ verdict: 'fix_first', heading: 'Look first: this removes something that was there' })
    expect(r.reason).toBe('Mushi Mushi set the verdict to "fix first": The diff removes existing behaviour.')
    expect(r.comment).toContain('- The old link')
  })

  it('says the report allows it only when it asked for every removal; the verdict stays', () => {
    const removes_behavior = ['The old link', 'The tooltip']
    expect(both({ removes_behavior, removals_asked: ['yes', 'yes'] })).toMatchObject({ verdict: 'fix_first', heading: 'Look first: this removes something that was there; the report allows it' })
    expect(both({ removes_behavior, removals_asked: ['yes', 'unknown'] }).heading).toBe('Look first: this removes something that was there')
  })

  it('counts only what must change', () => {
    const major = { ...small, severity: 'major' }
    expect(both({ findings: [major, small, small] }).heading).toBe('Fix first: 1 thing to change before this merges')
    expect(both({ verdict: 'fix_first', findings: [small] })).toMatchObject({ heading: 'Look first: 1 small note, nothing that must change', reason: null })
    expect(both({ verdict: 'fix_first', findings: [small], removes_behavior: ['The old link'] }).heading).toBe('Look first: this removes something that was there')
  })

  it('names every other rule that raised it', () => {
    expect(both({}, { ciFailed: true }).heading).toBe('Fix first: the checks fail on this pull request')
    expect(both({ risk: 'high' }).heading).toBe('Look first: the review rates the risk high')
    expect(both({}, { diffTruncated: true }).heading).toBe('Look first: part of the change was too large to review')
  })

  it('merge, hold and no verdict read as before', () => {
    expect(both({}).heading).toBe('Looks good to merge')
    expect(both({ findings: [small] }).heading).toBe('Looks good to merge (1 small note)')
    expect(both({ fixes_report: false }).heading).toBe("Hold: don't merge this as it is")
    expect(toPublicReview(null)).toMatchObject({ heading: null, verdictReason: null })
  })
})
