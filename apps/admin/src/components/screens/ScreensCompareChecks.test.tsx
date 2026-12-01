import { describe, expect, it } from 'vitest'
import { pairNote } from './ScreensCompareChecks'
import type { UxScorecardRun } from '../../lib/uxScorecard'

const run = (over: Partial<UxScorecardRun>): UxScorecardRun => ({
  local_run_id: 'r',
  status: 'done',
  model: null,
  start_url: null,
  detail: null,
  counts: null,
  started_at: '2026-12-01T09:53:00Z',
  finished_at: null,
  error: null,
  ...over,
})

// Live walk 2026-12-01: two checks of one version read "5 better, 1 worse".
describe('two past checks compared', () => {
  it('says when the moves cannot come from the app, as the server compares', () => {
    expect(pairNote(run({ app_version: '1.2.0' }), run({ app_version: '1.2.0' }))).toMatch(/same app version/)
    expect(pairNote(run({ app_version: '1.2.0' }), run({}))).toMatch(/no app version/)
    expect(pairNote(run({ app_version: '1.2.0' }), run({ app_version: '1.3.0' }))).toBeNull()
  })
})
