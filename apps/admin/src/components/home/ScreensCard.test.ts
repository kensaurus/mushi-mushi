import { describe, expect, it } from 'vitest'
import { screensHomeLine } from './ScreensCard'
import type { UxScorecardData } from '../../lib/uxScorecard'

type Data = Pick<UxScorecardData, 'run' | 'summary'>

const run = (over: Partial<NonNullable<UxScorecardData['run']>> = {}) =>
  ({
    local_run_id: 'r1',
    status: 'done',
    model: null,
    start_url: 'https://example.com',
    detail: null,
    counts: { typical: 6, scored: 35 },
    started_at: '2026-12-01T21:50:00Z',
    finished_at: '2026-12-01T22:07:00Z',
    error: null,
    ...over,
  }) as NonNullable<UxScorecardData['run']>

// Re-check 2026-12-01 (N12): Home said nothing about Screens.
describe('screensHomeLine', () => {
  const now = new Date('2026-12-02T09:00:00Z')

  it('says the typical score, how many screens and when, like the Screens page', () => {
    const data = { run: run(), summary: { typical: 6, screens: 35 } } as unknown as Data
    expect(screensHomeLine(data, now)).toMatch(/^Typical score 6\/10 on 35 screens · last check \d{1,2} Dec \d{2}:\d{2}$/)
  })

  it('draws nothing before a finished check', () => {
    expect(screensHomeLine(null, now)).toBeNull()
    expect(screensHomeLine({ run: null } as unknown as Data, now)).toBeNull()
    expect(screensHomeLine({ run: run({ status: 'running' }) } as unknown as Data, now)).toBeNull()
  })
})
