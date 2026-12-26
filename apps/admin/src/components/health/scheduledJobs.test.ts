/**
 * FILE: scheduledJobs.test.ts
 * PURPOSE: The Scheduled jobs list, the overview "N/M" and the status line read one
 *          summary of every job (2026-12-05: "Jobs OK 3/3" while 79 jobs ran).
 */
import { describe, expect, it } from 'vitest'
import { jobGap, summarizeScheduledJobs, type ScheduledJobRow } from './scheduledJobs'

const row = (key: string, word: ScheduledJobRow['word'], tone: ScheduledJobRow['tone'], reason = 'Finished in 2 s'): ScheduledJobRow => ({
  key,
  jobname: `mushi-${key}`,
  schedule: '*/10 * * * *',
  word,
  tone,
  reason,
  lastRunAt: '2026-12-05T06:00:00Z',
  failed: word === 'Needs you' && tone === 'danger',
  late: false,
})

describe('summarizeScheduledJobs', () => {
  it('counts every job, not a hand-picked few', () => {
    const rows = [
      row('fix-verifier', 'Needs you', 'danger', 'Stopped without finishing'),
      row('vuln-watch', 'Needs you', 'warn', 'No answer within the time limit'),
      row('qa-story-runner', 'Running', 'info', 'Started 1 min ago'),
      row('new-job', 'Not checked', 'off', 'No run on record yet'),
      ...Array.from({ length: 75 }, (_, i) => row(`job-${i}`, 'OK', 'ok')),
    ]
    const s = summarizeScheduledJobs(rows)
    expect({ ok: s.ok, total: s.total, failed: s.failed }).toEqual({ ok: 75, total: 79, failed: 1 })
    // A run with no answer failed its last run; it is not "overdue" (R6-CRON, 2026-12-06).
    expect(s.failing).toEqual(['fix-verifier', 'vuln-watch'])
    expect(s.overdue).toEqual([])
    expect(s.neverRun).toEqual(['new-job'])
  })

  it('marks only the jobs that are not OK, with their word and reason, at most eight', () => {
    const s = summarizeScheduledJobs([row('a', 'OK', 'ok'), row('b', 'Needs you', 'danger', 'The last run failed')])
    expect(s.marks).toEqual([{ job: 'b', tone: 'danger', label: 'Needs you: The last run failed' }])
    const many = summarizeScheduledJobs(Array.from({ length: 12 }, (_, i) => row(`j${i}`, 'Needs you', 'warn')))
    expect(many.marks).toHaveLength(8)
  })

  it('only a job past its schedule is overdue', () => {
    const late = { ...row('library-modernizer', 'Needs you', 'warn', 'Last ran 3 weeks ago; it runs every 1 week'), late: true }
    const s = summarizeScheduledJobs([late, row('operator-digest', 'Needs you', 'warn', 'No answer within the time limit')])
    expect(s.overdue).toEqual(['library-modernizer'])
    expect(s.failing).toEqual(['operator-digest'])
    expect(s.failed).toBe(0)
  })

  it('a job that is off until the owner decides is counted nowhere', () => {
    const s = summarizeScheduledJobs([row('a', 'OK', 'ok'), row('prune-end-user-activity', 'Off', 'off', 'Off until the owner decides: it deletes old visits and other activity.')])
    expect(s).toEqual({ ok: 1, total: 1, failed: 0, failing: [], overdue: [], neverRun: [], marks: [] })
  })

  it('all OK: N of N, no marks', () => {
    const s = summarizeScheduledJobs([row('a', 'OK', 'ok'), row('b', 'OK', 'ok')])
    expect(s).toMatchObject({ ok: 2, total: 2, failed: 0, marks: [] })
  })
})

describe('jobGap', () => {
  const NOW = Date.parse('2026-12-05T11:00:00Z')
  const nightly = { ...row('judge-batch', 'OK', 'ok'), everyMin: 1440, lateAfterMin: 4320 }

  it('holds the time since the last run against the job’s own schedule', () => {
    expect(jobGap(nightly, NOW)).toEqual({ value: 300 / 4320, target: 1 / 3, label: 'Last ran 5h ago, runs every 24h, late after 3d' })
    // The same five hours are far too long for a job of every ten minutes.
    expect(jobGap({ ...nightly, everyMin: 10, lateAfterMin: 30 }, NOW)?.value).toBe(1)
    // A clock a little behind the server's never draws a bar below zero.
    expect(jobGap({ ...nightly, lastRunAt: '2026-12-05T11:00:30Z' }, NOW)?.value).toBe(0)
  })

  it('draws nothing it does not know: no run, an unreadable schedule, an older server, a job that is off', () => {
    expect(jobGap({ ...nightly, lastRunAt: null }, NOW)).toBeNull()
    expect(jobGap({ ...nightly, everyMin: null, lateAfterMin: null }, NOW)).toBeNull()
    expect(jobGap(row('older-server', 'OK', 'ok'), NOW)).toBeNull()
    expect(jobGap({ ...nightly, word: 'Off' }, NOW)).toBeNull()
  })
})
