/**
 * FILE: apps/admin/src/components/health/ScheduledJobList.tsx
 * PURPOSE: Health → Scheduled jobs: every job of the scheduler, worst first (the server's order), with its
 *          state, its last run and, when the server says how often it runs, a bar of the time since that run.
 *          The bar ends where the job counts as late; the tick is where its next run was due (scheduledJobs.ts jobGap).
 *          An older server sends no interval: words only.
 */

import { consoleDate } from '../../lib/format'
import { useNow } from '../../lib/useNow'
import { StatusGlyph, TONE_INK } from '../signal/StatusGlyph'
import { Btn, TargetMeter } from '../ui'
import { isRunnable, jobName } from './healthProblems'
import { jobGap, type RunnableJob, type ScheduledJobRow } from './scheduledJobs'

export function ScheduledJobList({ jobs, canRun, running, onRun }: { jobs: readonly ScheduledJobRow[]; canRun: boolean; running: string | null; onRun: (job: RunnableJob) => void }) {
  const now = useNow(60_000)
  const anyRun = canRun && jobs.some((j) => isRunnable(j.key))
  const rows = jobs.map((j) => ({ j, gap: jobGap(j, now) }))
  return (
    <>
      {rows.some((r) => r.gap) ? (
        <p className="pb-1 text-sm text-fg-secondary" data-testid="health-cron-key">
          Bar: time since the last run. Tick: when the next was due. Full: late.
        </p>
      ) : null}
      <ul className="divide-y divide-rule-subtle" data-dav-anchor="health:verify" data-testid="health-cron-jobs">
        {rows.map(({ j, gap }) => {
          const { key } = j
          return (
            <li key={j.jobname} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2" data-testid={`health-cron-${key}`} data-tone={j.tone}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-fg" title={`${j.jobname} · ${j.schedule}`}>{jobName(key)}</span>
                  <span className={`inline-flex items-center gap-1 text-sm font-semibold ${j.word === 'OK' ? 'text-fg-secondary' : TONE_INK[j.tone]}`} data-status-word>
                    <StatusGlyph tone={j.tone} />
                    {j.word}
                  </span>
                </div>
                <p className="break-words text-sm text-fg-secondary">
                  {j.lastRunAt ? `Last run ${consoleDate(j.lastRunAt, { time: true })} · ` : ''}
                  {j.reason}
                </p>
              </div>
              {gap ? (
                // Grey while in time: whether the run went well is the word's to say, not the bar's.
                <div className="w-20 shrink-0 sm:w-40" data-testid="health-cron-gap">
                  <TargetMeter value={gap.value} target={gap.target} barClass={gap.value >= 1 ? 'bg-warn' : 'bg-part-grey-2'} label={gap.label} />
                </div>
              ) : null}
              {/* The button's room is kept in every row, so the bars stand under each other. */}
              {anyRun ? <span className="flex shrink-0 justify-end sm:w-26 empty:max-sm:hidden">{isRunnable(key) && canRun ? (
                <Btn kind="run"
                  size="sm"
                  variant="ghost"
                  onClick={() => onRun(key)}
                  loading={running === key}
                  title="Runs this job now; it spends AI budget."
                >
                  Run now
                </Btn>
              ) : null}</span> : null}
            </li>
          )
        })}
      </ul>
    </>
  )
}
