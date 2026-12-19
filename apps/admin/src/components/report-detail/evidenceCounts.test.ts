/**
 * The Evidence rows' counts (console review 2026-12-18, P1): a folded row still says what it holds,
 * and an error is counted the way the panel draws it.
 */
import { describe, expect, it } from 'vitest'
import { countWords, evidenceCounts } from './evidenceCounts'

const EMPTY = { console_logs: null, network_logs: null, performance_metrics: null, repro_timeline: null }

describe('evidenceCounts', () => {
  it('counts nothing on a report with no captures', () => {
    expect(evidenceCounts(EMPTY)).toEqual({
      consoleLines: 0,
      consoleErrors: 0,
      networkRequests: 0,
      networkFailed: 0,
      backendSpans: 0,
      vitals: 0,
      vitalsAboveNormal: 0,
      reproSteps: 0,
    })
  })

  it('counts an error by its level or by the level written in its message', () => {
    const c = evidenceCounts({
      ...EMPTY,
      console_logs: [
        { level: 'log', message: 'saved', timestamp: 1 },
        { level: 'error', message: 'TypeError: total is undefined', timestamp: 2 },
        { level: 'log', message: '15:28:26.069 ERR [api] save failed', timestamp: 3 },
        { level: 'warn', message: 'slow list', timestamp: 4 },
      ],
    })
    expect([c.consoleLines, c.consoleErrors]).toEqual([4, 2])
  })

  it('counts a request as failed on an error status or a transport error, not on an opaque 0', () => {
    const req = { method: 'GET', url: '/api', duration: 10, timestamp: 1 }
    const c = evidenceCounts({
      ...EMPTY,
      network_logs: [
        { ...req, status: 200 },
        { ...req, status: 304 },
        { ...req, status: 404 },
        { ...req, status: 0 },
        { ...req, status: 200, error: 'aborted' },
      ],
    })
    expect([c.networkRequests, c.networkFailed]).toEqual([5, 2])
  })

  it('counts metrics, the ones above normal, and the repro steps', () => {
    const c = evidenceCounts({
      ...EMPTY,
      performance_metrics: { lcp: 4000, cls: 0.2 },
      anomalies: [{ metric_name: 'lcp', baseline_mean: 2000, baseline_std: 300, score: 6, threshold: 3, value: 4000, ts: '2026-12-10T00:00:00Z' }],
      repro_timeline: [{}, {}, {}] as never,
    })
    expect([c.vitals, c.vitalsAboveNormal, c.reproSteps]).toEqual([2, 1, 3])
  })

  it('says one or many', () => {
    expect([countWords(1, 'error'), countWords(3, 'error'), countWords(0, 'step')]).toEqual(['1 error', '3 errors', '0 steps'])
  })
})
