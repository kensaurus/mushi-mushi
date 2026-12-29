/**
 * Mushi Mushi health, what needs you (2026-11-18, 2026-11-19; the number strip became this list on 2026-12-25):
 * never calm while a job is late, failed or never ran, and no word about calls or jobs nobody could judge.
 */

import { describe, expect, it } from 'vitest'
import { healthHeading, healthProblems, healthVerdict, type HealthInput } from './healthProblems'
import { pickJobBars } from './JobBars'
import type { ScheduledJobRow } from './scheduledJobs'

const calm: HealthInput = { stats: { errorRatePct: 0, fallbackRatePct: 0, totalCalls: 140 }, failing: [], overdue: [], window: '24h' }
const problems = (over: Omit<Partial<HealthInput>, 'stats'> & { stats?: Partial<HealthInput['stats']> }) => healthProblems({ ...calm, ...over, stats: { ...calm.stats, ...over.stats } })
const ids = (over: Parameters<typeof problems>[0]) => problems(over).map((p) => p.id)
const stuck = (over: object = {}) => ({ hasAnyProject: true, strandedReports: 2, retryableFailed: 0, stalePending: 0, recoverable: 2, ...over })

describe('what needs you, worst first, each with its button', () => {
  it('names an overdue job by what it does and offers Run now when the console can run it', () => {
    expect(problems({ overdue: ['intelligence-report'] })).toEqual([
      { id: 'jobs', tone: 'warn', title: '1 scheduled job is overdue', detail: 'Weekly summary', action: { kind: 'run', job: 'intelligence-report', label: 'Run now' } },
    ])
  })

  it('opens the jobs for a job it cannot run, or several jobs', () => {
    expect(problems({ overdue: ['data-retention'] })[0]?.action).toEqual({ kind: 'tab', tab: 'cron', label: 'Open jobs' })
    expect(problems({ overdue: ['judge-batch', 'intelligence-report'] })[0]?.action).toEqual({ kind: 'tab', tab: 'cron', label: 'Open jobs' })
  })

  it('stuck reports, then a failed job, then many failed calls, then an overdue job', () => {
    expect(ids({ stats: { errorRatePct: 9 }, stuck: stuck(), failing: ['judge-batch'] })).toEqual(['stuck', 'jobs', 'calls'])
    const [calls, jobs] = problems({ stats: { errorRatePct: 9 }, overdue: ['intelligence-report'], window: '1h' })
    expect(calls).toMatchObject({ tone: 'danger', title: '9% of AI calls failed in the last 1h', action: { kind: 'tab', tab: 'llm', label: 'See failed calls' } })
    expect(jobs?.tone).toBe('warn')
  })

  it('stuck reports have the recovery on them, and nothing stuck is no row', () => {
    expect(problems({ stuck: stuck() })).toMatchObject([{ tone: 'danger', title: '2 reports stuck before triage', action: { kind: 'recover' } }])
    expect(problems({ stuck: stuck({ strandedReports: 0, stalePending: 1, recoverable: 1 }) })[0]?.tone).toBe('warn')
    expect(problems({ stuck: stuck({ strandedReports: 0, recoverable: 0 }) })).toEqual([])
  })

  // Review r9 NEW 3 (2026-12-11): the banner said "2 failed" while the doctor card, from the same rows, said 3.
  it('with failed and overdue jobs, one row counts every job that is not OK and names each part', () => {
    expect(problems({ stats: { errorRatePct: 9 }, failing: ['judge-batch', 'data-retention'], overdue: ['cron-history-prune'] })[0]).toEqual({
      id: 'jobs',
      tone: 'danger',
      title: '3 scheduled jobs are not OK',
      detail: '2 failed on their last run: Triage grading, Data clean-up. 1 is overdue: cron-history-prune.',
      action: { kind: 'tab', tab: 'cron', label: 'Open jobs' },
    })
  })

  it('names jobs that never ran, and says so plainly when none has', () => {
    expect(problems({ neverRun: ['judge-batch', 'intelligence-report', 'data-retention'], jobCount: 3 })[0]).toMatchObject({ tone: 'warn', title: 'No scheduled job has run yet', detail: 'Triage grading, Weekly summary, Data clean-up' })
    expect(problems({ neverRun: ['intelligence-report'], jobCount: 3 })[0]).toMatchObject({ title: '1 scheduled job has never run', detail: 'Weekly summary' })
  })

  it('counts them in the row of the failed or late jobs: the number is the names under it', () => {
    expect(problems({ overdue: ['a'], neverRun: ['b'] })).toMatchObject([{ id: 'jobs', title: '2 scheduled jobs are not OK', detail: '1 is overdue: a. 1 has never run: b.', action: { kind: 'tab', tab: 'cron' } }])
    expect(problems({ failing: ['a'], overdue: ['b'], neverRun: ['c'] })[0]?.title).toBe('3 scheduled jobs are not OK')
  })

  it('jobs that could not be read are said, not taken for fine', () => {
    expect(problems({ jobsUnread: true })).toMatchObject([{ title: 'The scheduled jobs could not be read', action: { kind: 'reload' } }])
  })

  it('a share of failed calls under its limit is a row only when nothing else is', () => {
    expect(ids({ stats: { errorRatePct: 1.4, fallbackRatePct: 3 } })).toEqual(['calls'])
    expect(ids({ stats: { errorRatePct: 1.4, fallbackRatePct: 3 }, overdue: ['a'] })).toEqual(['jobs'])
    expect(ids({ stats: { fallbackRatePct: 3 } })).toEqual(['backup'])
    expect(ids({ stats: { fallbackRatePct: 30 }, overdue: ['a'] })).toEqual(['jobs', 'backup'])
    // Four of five answers on a small app's day are worth knowing; under 20 calls the share is shown, not judged.
    expect(problems({ stats: { fallbackRatePct: 80, totalCalls: 20 } })).toMatchObject([{ id: 'backup', tone: 'warn' }])
    expect(problems({ stats: { fallbackRatePct: 80, totalCalls: 5 } })).toMatchObject([{ id: 'backup', tone: 'info', noAct: true, detail: 'Only 5 calls in the last 24h: too few to judge.' }])
  })

  // Report 89d48185, Screens check r8 (run b8b5a817): with no calls the page said "0% failed" and called them fine.
  it('no AI calls is nothing to judge, and no fault', () => {
    expect(problems({ stats: { totalCalls: 0 } })).toMatchObject([{ id: 'idle', tone: 'info', title: 'No AI calls in the last 24h', action: { kind: 'setup' } }])
  })

  // Walk of 2026-12-27: "Needs you" stood over 8.5 % backup answers, whose limit is 10 %.
  it('says "Needs you" only over something past its limit', () => {
    expect(healthHeading(problems({ stats: { fallbackRatePct: 3 } }))).toBe('Nothing needs you now')
    expect(healthHeading(problems({ stats: { errorRatePct: 1.4 } }))).toBe('Nothing needs you now')
    expect(healthHeading(problems({ stats: { totalCalls: 0 } }))).toBe('Nothing needs you now')
    expect(healthHeading(problems({ stats: { fallbackRatePct: 30 } }))).toBe('Needs you')
    expect(healthHeading(problems({ stats: { totalCalls: 0 }, overdue: ['a'] }))).toBe('Needs you')
    expect(healthHeading(problems({}))).toBe('All clear')
  })

  it('all is well: no row', () => {
    expect(problems({})).toEqual([])
  })
})

// Outside review §4.11 (ADR 0075 batch 2): "All systems nominal" above three jobs that never ran.
describe('the page in a word', () => {
  const probes = { redCount: 0, amberCount: 0 }
  it('is never "All systems nominal" while a row names a problem', () => {
    expect(healthVerdict(probes, problems({ neverRun: ['data-retention'] }))).toBe('Needs a look')
    expect(healthVerdict(probes, problems({ failing: ['judge-batch'] }))).toBe('Something is failing')
    expect(healthVerdict(probes, problems({}))).toBe('All systems nominal')
    expect(healthVerdict(probes, problems({ stats: { totalCalls: 0 } }))).toBe('All systems nominal')
    expect(healthVerdict({ redCount: 1, amberCount: 0 }, problems({}))).toBe('Critical probes failing')
  })
  it('a share under its limit is information, not a warning (3.1% on a limit of 10%)', () => {
    const under = problems({ stats: { fallbackRatePct: 3.1 } })
    expect(under).toMatchObject([{ id: 'backup', tone: 'info', noAct: true }])
    expect(problems({ stats: { errorRatePct: 2 } })).toMatchObject([{ id: 'calls', tone: 'info', noAct: true }])
    expect(healthVerdict(probes, under)).toBe('All systems nominal')
    expect(healthVerdict(probes, problems({ stats: { fallbackRatePct: 12 } }))).toBe('Needs a look')
  })
})

describe('the job bars of the overview', () => {
  const now = Date.parse('2026-12-20T09:00:00Z')
  const job = (key: string, over: Partial<ScheduledJobRow> = {}): ScheduledJobRow => ({
    key, jobname: key, schedule: '* * * * *', word: 'OK', tone: 'ok', reason: '', lastRunAt: '2026-12-20T08:00:00Z', failed: false, late: false, everyMin: 60, lateAfterMin: 180, ...over,
  })
  const keys = (jobs: ScheduledJobRow[], shown?: number) => pickJobBars(jobs, now, shown).rows.map((r) => r.job.key)

  it('what is not OK first, then the nearest to late; the rest is a number', () => {
    const jobs = [job('fresh', { lastRunAt: '2026-12-20T08:59:00Z' }), job('near', { lateAfterMin: 70 }), job('mid'), job('red', { word: 'Needs you', tone: 'danger' }), job('off', { word: 'Off', tone: 'off' })]
    expect(keys(jobs)).toEqual(['red', 'near', 'mid', 'fresh'])
    expect(keys(jobs, 2)).toEqual(['red', 'near'])
    expect(pickJobBars(jobs, now, 2).more).toBe(2)
  })

  it('a server that sends no intervals: only what is not OK, and no bar', () => {
    const old = { everyMin: undefined, lateAfterMin: undefined }
    const { rows, more } = pickJobBars([job('a', old), job('b', old), job('red', { ...old, word: 'Needs you', tone: 'danger' })], now)
    expect(rows.map((r) => [r.job.key, r.gap])).toEqual([['red', null]])
    expect(more).toBe(2)
  })
})
