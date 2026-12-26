/**
 * FILE: ScheduledJobList.test.tsx
 * PURPOSE: A job's bar is the time since its last run against its own schedule, and the list still reads
 *          with an older server that sends no interval.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScheduledJobList } from './ScheduledJobList'
import type { ScheduledJobRow } from './scheduledJobs'

const row = (key: string, extra: Partial<ScheduledJobRow> = {}): ScheduledJobRow => ({
  key,
  jobname: `mushi-${key}`,
  schedule: '14 3 * * *',
  word: 'OK',
  tone: 'ok',
  reason: 'Finished in 2 s',
  lastRunAt: '2026-12-05T06:00:00Z',
  failed: false,
  late: false,
  ...extra,
})
const html = (jobs: ScheduledJobRow[], canRun = true) => {
  const el = document.createElement('div')
  el.innerHTML = renderToStaticMarkup(<ScheduledJobList jobs={jobs} canRun={canRun} running={null} onRun={() => {}} />)
  return el
}

describe('ScheduledJobList', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-05T11:00:00Z'))
  })
  afterEach(() => vi.useRealTimers())

  it('draws the time since the last run, in the warning colour only when the bar is full, also after a failed run', () => {
    const el = html([
      row('vuln-watch', { word: 'Needs you', tone: 'danger', failed: true, everyMin: 60, lateAfterMin: 180 }),
      row('judge-batch', { everyMin: 1440, lateAfterMin: 4320 }),
    ])
    const [late, inTime] = [...el.querySelectorAll('[data-testid="health-cron-gap"] [role="img"]')]
    expect(late!.getAttribute('aria-label')).toBe('Last ran 5h ago, runs every 1h, late after 3h')
    expect(late!.querySelector('.bg-warn')).not.toBeNull()
    expect(inTime!.getAttribute('aria-label')).toBe('Last ran 5h ago, runs every 24h, late after 3d')
    expect(inTime!.querySelector('.bg-warn')).toBeNull()
    expect(el.querySelector('[data-testid="health-cron-key"]')).not.toBeNull()
  })

  it('reads in words alone when the server sends no interval', () => {
    const el = html([row('judge-batch')])
    expect(el.querySelector('[data-testid="health-cron-gap"]')).toBeNull()
    expect(el.querySelector('[data-testid="health-cron-key"]')).toBeNull()
    expect(el.textContent).toContain('Finished in 2 s')
  })

  it('offers Run now only for the jobs a person may start', () => {
    const jobs = [row('judge-batch'), row('intelligence-report'), row('vuln-watch')]
    expect(html(jobs).querySelectorAll('button')).toHaveLength(2)
    expect(html(jobs, false).querySelectorAll('button')).toHaveLength(0)
  })
})
