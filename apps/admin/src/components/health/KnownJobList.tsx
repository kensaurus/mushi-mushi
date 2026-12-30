/**
 * FILE: apps/admin/src/components/health/KnownJobList.tsx
 * PURPOSE: The three jobs Health knows by name, for when the server could not read the scheduler's own list
 *          (ScheduledJobList.tsx shows that one).
 */

import { consoleDate } from '../../lib/format'
import { StatusGlyph, TONE_INK } from '../signal/StatusGlyph'
import { Btn } from '../ui'
import { cronJobState } from './cronJobState'
import { jobName } from './healthProblems'
import { KNOWN_JOBS, type RunnableJob } from './scheduledJobs'

export interface CronJobHealth {
  lastRun: string | null
  lastStatus: string | null
  successRate: number | null
  avgDurationMs: number
  runs: number
  stalenessMinutes?: number | null
  staleness?: 'ok' | 'warn' | 'stale' | 'never'
}

export function KnownJobList({ byJob, canRun, running, onRun }: { byJob: Record<string, CronJobHealth> | undefined; canRun: boolean; running: string | null; onRun: (job: RunnableJob) => void }) {
  return (
    <ul className="divide-y divide-rule-subtle" data-dav-anchor="health:verify" data-testid="health-cron-jobs">
      {KNOWN_JOBS.map((job) => {
        const j = byJob?.[job]
        const s = cronJobState(j)
        return (
          <li key={job} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2" data-testid={`health-cron-${job}`} data-tone={s.tone}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-fg" title={job}>{jobName(job)}</span>
                <span className={`inline-flex items-center gap-1 text-sm font-semibold ${s.tone === 'ok' ? 'text-fg-secondary' : TONE_INK[s.tone]}`}>
                  <StatusGlyph tone={s.tone} />
                  {s.label}
                </span>
              </div>
              <p className="text-sm text-fg-secondary" title={j?.lastRun ? `Last run ${consoleDate(j.lastRun, { time: true })}` : undefined}>
                {s.detail}
              </p>
            </div>
            {job !== 'data-retention' && canRun && (
              <Btn kind="run"
                size="sm"
                variant="ghost"
                onClick={() => onRun(job)}
                loading={running === job}
                title="Runs this job now; it spends AI budget."
              >
                Run now
              </Btn>
            )}
          </li>
        )
      })}
    </ul>
  )
}
