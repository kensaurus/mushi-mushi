import { describe, expect, it } from 'vitest'
import { describeNewPolicy, describeRetentionChange, holdReviewWords } from './retentionChange'

describe('describeRetentionChange', () => {
  it('warns that a shorter window deletes data', () => {
    const text = describeRetentionChange('reports_retention_days', 365, 1, 'Glot', false)
    expect(text).toContain('Glot will keep reports for 1 days instead of 365.')
    expect(text).toMatch(/permanently deleted/)
  })

  it('names the AI records in plain words, mid-sentence', () => {
    expect(describeRetentionChange('llm_traces_retention_days', 90, 60, 'Glot', false)).toContain('Glot will keep AI call logs for 60 days')
    expect(describeRetentionChange('byok_audit_retention_days', 365, 400, 'Glot', false)).toContain('Glot will keep AI key changes for 400 days')
    expect(describeRetentionChange('audit_retention_days', 730, 400, 'Glot', false)).toContain('Glot will keep audit log for 400 days')
  })

  it('says that the newest 35 days of AI call logs always stay', () => {
    const text = describeRetentionChange('llm_traces_retention_days', 90, 7, 'Glot', false)
    expect(text).toContain('The newest 35 days always stay')
    expect(text).not.toContain('older than 7 days')
  })

  it('says nothing is deleted while the project is on legal hold', () => {
    const text = describeRetentionChange('audit_retention_days', 730, 30, 'Glot', true)
    expect(text).toMatch(/legal hold/)
    expect(text).not.toMatch(/permanently deleted/)
  })
})

describe('describeNewPolicy', () => {
  it('names the audit sweeps a new policy starts', () => {
    const text = describeNewPolicy('Glot', 90)
    expect(text).toContain('90 days')
    expect(text).toContain('730 days')
    expect(text).toContain('365 days')
  })
})

describe('holdReviewWords', () => {
  // "Hold reviewed on 3 Jan" told a member that a review still to come had been done (2026-12-25).
  it('says that a review is still to come, or was missed, and never that it was done', () => {
    expect(holdReviewWords('2027-01-03', '2026-12-25')).toMatch(/^Review on /)
    expect(holdReviewWords('2026-12-25', '2026-12-25')).toMatch(/^Review on /)
    expect(holdReviewWords('2026-12-24', '2026-12-25')).toMatch(/^Review overdue since /)
  })
})
