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

  // ADR 0133, review P2-12 (2026-12-09): the spread over the bands, never one typical number.
  it('says how the screens did over the bands, how many and when, like the Screens page', () => {
    const data = { run: run(), summary: { typical: 6, screens: 35, bands: { needsWork: 0, ok: 14, good: 21 } } } as unknown as Data
    expect(screensHomeLine(data, now)).toMatch(/^0 need work · 14 OK with problems · 21 good, 35 screens · last check \d{1,2} Dec \d{2}:\d{2}$/)
    expect(screensHomeLine(data, now)).not.toMatch(/Typical|\/10/)
  })

  it('reads the stored band counts of the lite read, and says only the screens for an older check', () => {
    const lite = { run: run({ counts: { typical: 6, scored: 35, bands: { needsWork: 2, ok: 3, good: 30 } } }) } as unknown as Data
    expect(screensHomeLine(lite, now)).toMatch(/^2 need work · 3 OK with problems · 30 good, 35 screens · /)
    const old = { run: run() } as unknown as Data
    expect(screensHomeLine(old, now)).toMatch(/^35 screens · last check /)
  })

  // Walk r8 #46: Home "last check 5 Dec 13:39" beside Screens "Check from 5 Dec 13:31", one check.
  it('dates the check by its start, as Screens does', () => {
    const r = run({ started_at: new Date(2026, 11, 5, 13, 31).toISOString(), finished_at: new Date(2026, 11, 5, 13, 39).toISOString() })
    expect(screensHomeLine({ run: r } as unknown as Data, now)).toMatch(/last check 5 Dec 13:31$/)
  })

  it('draws nothing before a finished check', () => {
    expect(screensHomeLine(null, now)).toBeNull()
    expect(screensHomeLine({ run: null } as unknown as Data, now)).toBeNull()
    expect(screensHomeLine({ run: run({ status: 'running' }) } as unknown as Data, now)).toBeNull()
  })
})
