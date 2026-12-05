import { describe, expect, it } from 'vitest'
import { failedNewestRun, failedReason, failedRetryKind, siteRetryViewport } from './ScreensFailedCheck'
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

  // Live walk 2026-12-01: "Try again" only switched tabs.
  it('retries the way the run was made: the site again, the same files, or the folder picker', () => {
    const site = run({ status: 'failed', start_url: 'https://glot.example/', detail: 'Check my site · viewport 1440x900', device: 'Computer size' })
    expect(failedRetryKind(site, false)).toBe('site')
    expect(siteRetryViewport(site)).toBe('desktop')
    expect(siteRetryViewport(run({ device: 'Phone size', detail: 'Check my site · viewport 412x915' }))).toBe('phone')
    expect(failedRetryKind(run({ status: 'failed' }), true)).toBe('files')
    expect(failedRetryKind(run({ status: 'failed' }), false)).toBe('pick')

    // 2026-12-05: a phone capture on the person's computer is captured again, never re-uploaded.
    const phone = run({ status: 'failed', platform: 'android', capture_source: 'adb', detail: 'Phone app capture on k', appCapture: { planned: 25, known: 25 } })
    expect(failedRetryKind(phone, true)).toBe('capture')
    expect(failedRetryKind(phone, false)).toBe('capture')
  })
})
