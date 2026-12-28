import { describe, expect, it } from 'vitest'
import { reportRunStatus } from './reportRunStatus'

describe('reportRunStatus', () => {
  // 897 amber "Classified" rows read as 897 warnings (R2 sweep 2026-11-18).
  it('draws a classified report as settled, not waiting', () => {
    for (const s of ['classified', 'triaged', 'grouped']) expect(reportRunStatus(s)).toBe('idle')
  })
  it('keeps new as waiting, fixing as running, fixed as passed, reopened as failed', () => {
    expect(reportRunStatus('new')).toBe('waiting')
    expect(reportRunStatus('fixing')).toBe('running')
    expect(reportRunStatus('fixed')).toBe('passed')
    expect(reportRunStatus('reopened')).toBe('failed')
  })
})
