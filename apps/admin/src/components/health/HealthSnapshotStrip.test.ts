/**
 * /health summary tone (2026-11-18): never green while a background job is overdue.
 * An empty AI-call window is not a measured 0% error rate (report 89d48185).
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EMPTY_HEALTH_STATS, type HealthStats } from './HealthStatsTypes'
import { HealthSnapshotStrip, healthLead, healthTone, healthVerdict } from './HealthSnapshotStrip'

const stats = (over: Partial<HealthStats>): HealthStats => ({ ...EMPTY_HEALTH_STATS, totalCalls: 14, cronJobCount: 3, cronHealthyCount: 3, ...over })

describe('healthTone', () => {
  it('is ok only when every job ran on time and no call failed', () => {
    expect(healthTone(stats({}))).toBe('ok')
  })

  it('is not ok while a job is overdue: warn or stale in the stats, or by the overdue count the page shows', () => {
    expect(healthTone(stats({ cronHealthyCount: 2, cronWarnCount: 1 }))).toBe('warn')
    expect(healthTone(stats({ cronHealthyCount: 2, cronStaleCount: 1 }))).toBe('warn')
    // The stats can lag the per-job staleness the overdue card reads: the same count drives both.
    expect(healthTone(stats({ cronHealthyCount: 2 }), 1)).toBe('warn')
  })

  it('does not turn an empty page amber just because no job has run yet', () => {
    expect(healthTone(EMPTY_HEALTH_STATS)).toBe('ok')
  })

  it('is danger when a job failed or calls fail over 5%', () => {
    expect(healthTone(stats({ cronHealthyCount: 2, cronErrorCount: 1 }))).toBe('danger')
    expect(healthTone(stats({ errorRatePct: 6 }))).toBe('danger')
  })

  // Round 3: with the page's job rows, the strip reads their count (cronJobState), not the stats'.
  it('reads the page rows when given: a failed row is danger, an overdue row is warn, all on time is ok', () => {
    const lagging = stats({ cronHealthyCount: 2, cronStaleCount: 1 })
    expect(healthTone(lagging, 0, { ok: 3, total: 3, failed: 0 })).toBe('ok')
    expect(healthTone(lagging, 1, { ok: 2, total: 3, failed: 0 })).toBe('warn')
    expect(healthTone(stats({}), 0, { ok: 2, total: 3, failed: 1 })).toBe('danger')
  })
})

describe('healthLead (2026-11-19: what is wrong, then one button)', () => {
  const calm = { errorRatePct: 0, fallbackRatePct: 0, totalCalls: 14 }

  it('names an overdue job by what it does and offers Run now when the console can run it', () => {
    expect(healthLead({ stats: calm, failing: [], overdue: ['intelligence-report'], window: '24h' })).toEqual({
      sentence: '1 scheduled job is overdue: Weekly summary.',
      tone: 'warn',
      action: { kind: 'run', job: 'intelligence-report', label: 'Run now' },
    })
  })

  it('opens the jobs tab for a job it cannot run, or several jobs', () => {
    expect(healthLead({ stats: calm, failing: [], overdue: ['data-retention'], window: '24h' }).action).toEqual({ kind: 'tab', tab: 'cron', label: 'Open jobs' })
    expect(healthLead({ stats: calm, failing: [], overdue: ['judge-batch', 'intelligence-report'], window: '24h' }).action).toEqual({ kind: 'tab', tab: 'cron', label: 'Open jobs' })
  })

  it('puts a failed job first, then a high failed-call share, then an overdue job', () => {
    const lead = healthLead({ stats: { ...calm, errorRatePct: 9 }, failing: ['judge-batch'], overdue: [], window: '24h' })
    expect(lead.sentence).toBe('1 scheduled job failed on its last run: Triage grading.')
    expect(lead.tone).toBe('danger')
    const calls = healthLead({ stats: { ...calm, errorRatePct: 9 }, failing: [], overdue: ['intelligence-report'], window: '1h' })
    expect(calls.sentence).toBe('9% of AI calls failed in the last 1h, usually a provider outage or an expired key.')
    expect(calls.action).toEqual({ kind: 'tab', tab: 'llm', label: 'See failed calls' })
  })

  // Review r9 NEW 3 (2026-12-11): the banner said "2 scheduled jobs failed on their last run" while the
  // doctor card said "3 scheduled jobs need you", the third (cron-history-prune) late. Both read the same
  // rows (summarizeScheduledJobs: failing + overdue = every "Needs you" row); the line now counts both.
  it('with failed and overdue jobs, counts every job that needs you and names each part', () => {
    const lead = healthLead({ stats: { ...calm, errorRatePct: 9 }, failing: ['judge-batch', 'data-retention'], overdue: ['cron-history-prune'], window: '24h' })
    expect(lead.sentence).toBe('3 scheduled jobs need you: 2 failed on their last run (Triage grading, Data clean-up), 1 is overdue (cron-history-prune).')
    expect(lead.tone).toBe('danger')
    expect(lead.action).toEqual({ kind: 'tab', tab: 'cron', label: 'Open jobs' })
  })

  it('has no sentence and no button when all is well', () => {
    expect(healthLead({ stats: calm, failing: [], overdue: [], window: '24h' })).toEqual({ sentence: null, tone: 'ok', action: null })
  })
})

// Outside review §4.11 (ADR 0075 batch 2): "All systems nominal" above three jobs that never ran.
describe('never-run jobs and the verdict', () => {
  const calm = { errorRatePct: 0, fallbackRatePct: 0, totalCalls: 14 }

  it('names jobs that never ran, and says so plainly when none has', () => {
    const none = healthLead({ stats: calm, failing: [], overdue: [], neverRun: ['judge-batch', 'intelligence-report', 'data-retention'], jobCount: 3, window: '24h' })
    expect(none.sentence).toBe('No scheduled job has run yet: Triage grading, Weekly summary, Data clean-up.')
    expect(none.tone).toBe('warn')
    expect(healthLead({ stats: calm, failing: [], overdue: [], neverRun: ['intelligence-report'], jobCount: 3, window: '24h' }).sentence).toBe(
      '1 scheduled job has never run: Weekly summary.',
    )
  })

  it('is never "All systems nominal" while the line names a problem', () => {
    const probes = { redCount: 0, amberCount: 0 }
    const lead = healthLead({ stats: calm, failing: [], overdue: [], neverRun: ['data-retention', 'judge-batch', 'intelligence-report'], jobCount: 3, window: '24h' })
    expect(healthVerdict(probes, lead)).toBe('Needs a look')
    expect(healthVerdict(probes, healthLead({ stats: calm, failing: ['judge-batch'], overdue: [], window: '24h' }))).toBe('Something is failing')
    expect(healthVerdict(probes, healthLead({ stats: calm, failing: [], overdue: [], window: '24h' }))).toBe('All systems nominal')
    expect(healthVerdict({ redCount: 1, amberCount: 0 }, lead)).toBe('Critical probes failing')
  })
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function renderStrip(el: ReactElement) {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: ['/health'] }, el))
  })
}

function metricValue(label: string): Element | undefined {
  const item = [...container.querySelectorAll('dt')].find((dt) => dt.textContent?.includes(label))?.parentElement
  return item?.querySelector('a') ?? undefined
}

describe('error rate with no AI calls', () => {
  it('does not show 0% when the window has no calls', async () => {
    await renderStrip(
      createElement(HealthSnapshotStrip, {
        stats: { ...EMPTY_HEALTH_STATS, hasAnyProject: true, topPriority: 'idle', totalCalls: 0, errorRatePct: 0 },
        statsFetchedAt: null,
        statLabels: { calls: 'AI calls', errors: 'Error rate' },
        jobs: { ok: 3, total: 3, failed: 0 },
      }),
    )
    expect(metricValue('AI calls')?.textContent).toBe('0')
    const rate = metricValue('Error rate')
    expect(rate?.textContent).toBe('—')
    expect(rate?.className).not.toContain('text-ok')
    // Screens check r8 (run b8b5a817, /health): the line called the AI calls fine with none to judge.
    expect(container.textContent).not.toContain('own AI calls and jobs are fine')
    expect(container.textContent).toContain('Mushi Mushi made no AI calls in this window, so there is nothing to judge yet. Its own jobs are fine.')
  })

  it('still shows 0% when calls ran and none failed', async () => {
    await renderStrip(
      createElement(HealthSnapshotStrip, {
        stats: { ...EMPTY_HEALTH_STATS, hasAnyProject: true, topPriority: 'healthy', totalCalls: 10, errorRatePct: 0 },
        statsFetchedAt: null,
        statLabels: { calls: 'AI calls', errors: 'Error rate' },
        jobs: { ok: 3, total: 3, failed: 0 },
      }),
    )
    const rate = metricValue('Error rate')
    expect(rate?.textContent).toBe('0%')
    expect(rate?.className).toContain('text-ok')
    expect(container.textContent).toContain('Mushi Mushi’s own AI calls and jobs are fine.')
  })
})

describe('no scheduled job on record', () => {
  it('shows a dash, not a green 0/0, and does not call the jobs fine', async () => {
    await renderStrip(
      createElement(HealthSnapshotStrip, {
        stats: { ...EMPTY_HEALTH_STATS, hasAnyProject: true, topPriority: 'healthy', totalCalls: 10 },
        statsFetchedAt: null,
        statLabels: { cron: 'Jobs OK' },
        jobs: { ok: 0, total: 0, failed: 0 },
      }),
    )
    const value = metricValue('Jobs OK')
    expect(value?.textContent).toBe('—')
    expect(value?.className).not.toContain('text-ok')
    expect(container.textContent).not.toContain('jobs are fine')
  })
})
