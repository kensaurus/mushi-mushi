/**
 * North Star R4/G7 (the owner's spec 2026-12-14): "Why Mushi Mushi thinks this" as Claim, Grounds,
 * How sure and What would prove this wrong, each from stored diagnosis data. A row with nothing
 * stored is left out, never filled; no claim, no card; never a model's number (ADR 0133).
 */

import { describe, expect, it } from 'vitest'
import { whyRows, type WhyReport } from './whyCard'
import { evidenceRung } from './evidenceRung'

const DIAGNOSED: WhyReport = {
  source: 'widget',
  description: 'the total is wrong after I save',
  screenshot_url: 'https://x/s.png',
  stage2_analysis: { rootCause: 'The list reads a replica that lags the write.', confidence: 0.97 },
  stage2_model: 'claude-sonnet',
  experience: {
    evidence: ['GET /expenses returned the old list 200 ms after the POST'],
    layer_trace: [
      { layer: 'fe', hypothesis: 'the list is not refetched', predicts: null, test: null, test_result: 'refutes' },
      { layer: 'db', hypothesis: 'reads hit a lagging replica', predicts: 'the primary has the row', test: 'query both right after a save', test_result: 'supports' },
    ],
  },
}

const rows = (r: WhyReport, guards?: Array<{ state: string }>) => whyRows(r, evidenceRung(r, guards))

describe('whyRows', () => {
  it('argues from stored data: claim, grounds, how sure, and the lead hypothesis falsifier', () => {
    const out = rows(DIAGNOSED)
    expect(out.map((r) => r.id)).toEqual(['claim', 'grounds', 'qualifier', 'falsifier'])
    expect(out[0].text).toBe('The list reads a replica that lags the write.')
    expect(out[1].text).toBe('On the report: Words, Picture.\nGET /expenses returned the old list 200 ms after the POST')
    expect(out[2].text).toBe('○ Not reproduced yet (two kinds of evidence agree)')
    // The hypothesis the diagnosis expects to hold leads, not the first one.
    expect(out[3]).toEqual({ id: 'falsifier', label: 'What would prove this wrong', text: 'Wrong if “query both right after a save” does not show “the primary has the row”' })
    expect(JSON.stringify(out)).not.toMatch(/\d+(\.\d+)?\s?%|0\.97/)
  })

  it('moves How sure up the rungs with real proof only', () => {
    expect(rows(DIAGNOSED, [{ state: 'active' }])[2].text).toBe('● A test failed before the fix and passed after it')
    expect(rows({ ...DIAGNOSED, experience: { ...DIAGNOSED.experience, grade: { level: 'E3' } } })[2].text).toBe('◐ Reproduced')
  })

  it('leaves out rows with nothing stored instead of filling them', () => {
    const bare = rows({ source: 'sentry', stage2_analysis: { rootCause: 'A null user id reaches the query.' }, experience: { layer_trace: [{ layer: 'be', hypothesis: 'x', predicts: null, test: null }] } })
    expect(bare.map((r) => r.id)).toEqual(['claim', 'qualifier'])
  })

  it('has no card without a stated root cause', () => {
    expect(rows({ ...DIAGNOSED, stage2_analysis: { summary: 'Total wrong' } })).toEqual([])
    expect(rows({ ...DIAGNOSED, stage2_analysis: null, stage1_classification: { category: 'bug' } })).toEqual([])
  })
})
