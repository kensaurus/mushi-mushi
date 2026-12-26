/**
 * FILE: apps/admin/src/components/health/JobBars.tsx
 * PURPOSE: The picture of Health → Overview: one bar per scheduled job, the time since its last run against
 *          its own schedule (scheduledJobs.ts jobGap). The jobs that are not OK come first, then the ones
 *          nearest to late; the rest is a number that opens them all.
 *          A server that sends no intervals draws no bars: then only the jobs that are not OK are listed.
 */

import { useNow } from '../../lib/useNow'
import { StatusGlyph } from '../signal/StatusGlyph'
import { TargetMeter } from '../ui'
import { shortAge } from './cronJobState'
import { jobName } from './healthProblems'
import { jobGap, type JobGap, type ScheduledJobRow } from './scheduledJobs'

const SHOWN = 12

/** @internal Exported for tests. Which jobs the overview draws. */
export function pickJobBars(jobs: readonly ScheduledJobRow[], now: number, shown = SHOWN): { rows: Array<{ job: ScheduledJobRow; gap: JobGap | null }>; more: number } {
  const all = jobs.filter((j) => j.word !== 'Off').map((job) => ({ job, gap: jobGap(job, now) }))
  const notOk = all.filter((r) => r.job.word !== 'OK')
  const nearest = all.filter((r) => r.job.word === 'OK' && r.gap).sort((a, b) => b.gap!.value - a.gap!.value)
  const rows = [...notOk, ...nearest].slice(0, shown)
  return { rows, more: all.length - rows.length }
}

export function JobBars({ jobs }: { jobs: readonly ScheduledJobRow[] }) {
  const now = useNow(60_000)
  const { rows, more } = pickJobBars(jobs, now)
  const bars = rows.some((r) => r.gap)
  return (
    <div data-testid="health-job-bars">
      {bars ? <p className="pb-1 text-sm text-fg-secondary">Time since the last run. Tick: when the next was due. Full: late.</p> : null}
      <ul>
        {rows.map(({ job, gap }) => (
          <li key={job.jobname} className="flex h-7 items-center gap-2 text-sm" data-tone={job.tone} title={`${job.word}: ${job.reason}`}>
            <StatusGlyph tone={job.tone} />
            <span className={`min-w-0 flex-1 truncate ${job.word === 'OK' ? 'text-fg-secondary' : 'font-medium text-fg'}`}>{jobName(job.key)}</span>
            {gap ? <span className="w-24 shrink-0"><TargetMeter value={gap.value} target={gap.target} barClass={gap.value >= 1 ? 'bg-warn' : 'bg-part-grey-2'} label={gap.label} /></span> : null}
            <span className={`shrink-0 text-right tabular-nums text-fg-secondary ${gap ? 'w-9' : ''}`}>
              {job.lastRunAt ? `${shortAge((now - Date.parse(job.lastRunAt)) / 60_000)}${gap ? '' : ' ago'}` : 'never ran'}
            </span>
          </li>
        ))}
      </ul>
      {more > 0 ? <p className="pt-1 text-sm text-fg-secondary">{`${more} more ${more === 1 ? 'is' : 'are'} OK.`}</p> : null}
    </div>
  )
}
