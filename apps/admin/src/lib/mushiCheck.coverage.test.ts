/**
 * The screens gap per app (ADR 0116 Block promotion condition, lead 2026-12-06; server field in
 * pipeline-rethink's 38e27a942): it says how many pull requests that changed a screen were
 * compared, and why the rest were not. Absent or zero: nothing, never "0 of 0".
 */
import { describe, expect, it } from 'vitest'
import { screensCoverageLine } from './mushiCheck'

describe('screensCoverageLine', () => {
  it('says compared of touched, then each reason a screen was not compared', () => {
    expect(screensCoverageLine({ touched: 20, compared: 12, unconfigured: 6, notCompared: 2 })).toEqual({
      text: 'Screens compared on 12 of 20 pull requests that changed a screen; 6 not compared because no serve command is set; 2 not compared for other reasons.',
      unconfigured: true,
    })
  })

  it('leaves out a reason with no pull requests, and says one in the singular', () => {
    expect(screensCoverageLine({ touched: 1, compared: 1, unconfigured: 0, notCompared: 0 })).toEqual({
      text: 'Screens compared on 1 of 1 pull request that changed a screen.',
      unconfigured: false,
    })
  })

  it('says nothing for an older server or when no pull request changed a screen', () => {
    expect(screensCoverageLine(undefined)).toBeNull()
    expect(screensCoverageLine({ touched: 0, compared: 0, unconfigured: 0, notCompared: 0 })).toBeNull()
  })
})

describe('a check whose screens were not compared', () => {
  it('is never an OK, even when every other item passed', async () => {
    const { mushiCheckState } = await import('./mushiCheck')
    const detail = 'Screens not compared: no serve command set for this app.'
    const s = mushiCheckState(
      { status: 'done', outcome: 'pass', reasons: [], override: null, stale: false, checks: [{ id: 'screens', status: 'not_checked', advisory: true, detail } as never] },
      'block',
    )
    expect(s).toEqual({ word: 'Not checked', tone: 'neutral', line: detail })
  })
})
