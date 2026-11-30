import { describe, expect, it } from 'vitest'
import { failedNewestRun, failedReason } from './ScreensFailedCheck'
import type { UxScorecardRun } from '../../lib/uxScorecard'

const run = (over: Partial<UxScorecardRun>): UxScorecardRun => ({
  local_run_id: '20261130-100000-abcd',
  status: 'done',
  model: 'server',
  start_url: null,
  detail: null,
  counts: { pages: 24 },
  started_at: '2026-11-30T10:00:00Z',
  finished_at: null,
  error: null,
  ...over,
})

describe('a failed newest check', () => {
  it('is shown when the newest run failed or saved nothing (live 2026-11-30: 24 sent, 0 saved)', () => {
    const failed = run({ status: 'failed', saved: 0, error: 'The pages could not be saved. Start a new upload.' })
    expect(failedNewestRun([failed, run({ saved: 12 })])).toBe(failed)
    expect(failedNewestRun([run({ saved: 0 })])?.saved).toBe(0)
  })

  it('is not shown for a running or a good newest run', () => {
    expect(failedNewestRun([run({ status: 'running', saved: 0 }), run({ status: 'failed' })])).toBeNull()
    expect(failedNewestRun([run({ saved: 12 }), run({ status: 'failed' })])).toBeNull()
    expect(failedNewestRun([])).toBeNull()
  })

  it("says the run's own reason, without the server's next-step tail", () => {
    expect(failedReason({ status: 'failed', error: 'The pages could not be saved. Start a new upload.' })).toBe('The pages could not be saved.')
    expect(failedReason({ status: 'failed', error: null })).toBe('It stopped before any screen was saved.')
  })
})
