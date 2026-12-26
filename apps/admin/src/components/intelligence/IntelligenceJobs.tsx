/**
 * FILE: apps/admin/src/components/intelligence/IntelligenceJobs.tsx
 * PURPOSE: LLM digest generation jobs — active card, failure nag, recent list.
 */

import { Card, Btn, Badge, RelativeTime, EmptyState } from '../ui'
import { JOB_STATUS_TONE, type IntelligenceJob } from './types'

interface ActiveJobProps {
  job: IntelligenceJob
  /** Absent for a viewer. */
  onCancel?: () => void
}

function elapsedSeconds(job: IntelligenceJob): number | null {
  const start = job.started_at ?? job.created_at
  if (!start) return null
  const end = job.finished_at ? new Date(job.finished_at).getTime() : Date.now()
  return Math.max(0, Math.round((end - new Date(start).getTime()) / 1000))
}

export function ActiveJobCard({ job, onCancel }: ActiveJobProps) {
  const elapsed = elapsedSeconds(job)
  return (
    <Card elevated className="border border-brand/30 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-fg">Generation in progress</span>
            <Badge className={JOB_STATUS_TONE[job.status]}>{job.status}</Badge>
            <span className="text-3xs text-fg-faint" title={job.id}>
              {job.id.slice(0, 8)}…
            </span>
          </div>
          <p className="text-xs text-fg-muted">
            {job.trigger === 'manual' ? 'Manual run' : 'Scheduled cron'}
            {' · '}Started <RelativeTime value={job.started_at ?? job.created_at} />
            {elapsed != null && (
              <span className="tabular-nums text-fg-faint"> · {elapsed}s elapsed</span>
            )}
          </p>
          <p className="mt-1 text-xs text-fg-faint">
            Typical runtime 20–60s. The page refreshes automatically while this job is queued or running.
          </p>
          <div className="mt-3 h-1 overflow-hidden rounded-full bg-edge-subtle">
            <div className="h-full w-1/3 animate-pulse rounded-full bg-brand motion-safe:transition-[transform,opacity]" />
          </div>
        </div>
        {onCancel ? <Btn kind="destructive" glyph="stop" variant="danger" size="sm" onClick={onCancel} className="shrink-0">
          Cancel job
        </Btn> : null}
      </div>
    </Card>
  )
}

interface FailureNoteProps {
  jobs: IntelligenceJob[]
  /**
   * The server's one sentence for a failed run (GET /v1/admin/intelligence/stats,
   * topPriority 'job_failed', jobFailureSentence). Null when the failure is not current:
   * a digest landed after it, so an old error is never the page's news (review §4.11).
   */
  sentence: string | null
  onRetry?: () => void
  retrying?: boolean
}

export function LastFailureNote({ jobs, sentence, onRetry, retrying }: FailureNoteProps) {
  const latest = jobs[0]
  if (!sentence || !latest || latest.status !== 'failed') return null
  return (
    <Card className="border border-danger/30 bg-danger/5 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="mb-1 text-xs font-semibold text-danger">Last weekly summary failed</div>
          <p className="text-xs text-fg-muted leading-relaxed">{sentence}</p>
          <p className="mt-1 text-3xs text-fg-faint">
            <RelativeTime value={latest.finished_at ?? latest.created_at} />
          </p>
          {latest.error ? (
            <details className="mt-1 text-3xs text-fg-faint">
              <summary className="cursor-pointer">Show the error</summary>
              <code className="mt-1 block break-words font-mono">{latest.error}</code>
            </details>
          ) : null}
        </div>
        {onRetry && (
          <Btn kind="run" glyph="refresh" size="sm" variant="primary" onClick={onRetry} loading={retrying} className="shrink-0">
            Retry generation
          </Btn>
        )}
      </div>
    </Card>
  )
}

interface RecentJobsProps {
  jobs: IntelligenceJob[]
  projectName: string | null
  loading?: boolean
}

export function RecentJobsList({ jobs, projectName, loading }: RecentJobsProps) {
  if (loading) return null

  if (jobs.length === 0) {
    return (
      <EmptyState
        title="No generation jobs yet"
        description={
          projectName
            ? `No digest jobs recorded for ${projectName}. Click Generate this week to enqueue the first run.`
            : 'Generate a weekly digest to see job history here.'
        }
        hints={[
          'Jobs appear when you click Generate or when Monday cron runs',
          'Queued → running → completed usually takes under a minute',
          'Failed jobs show the LLM error message for debugging',
        ]}
      />
    )
  }

  return (
    <Card className="overflow-hidden p-0">
      <div className="border-b border-edge-subtle px-3 py-2">
        <h3 className="text-xs font-semibold text-fg-secondary">
          Recent generation jobs
        </h3>
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-edge-subtle bg-surface-raised/50 text-2xs text-fg-muted">
            <th className="px-3 py-2 text-left font-medium">Status</th>
            <th className="px-3 py-2 text-left font-medium">Trigger</th>
            <th className="px-3 py-2 text-left font-medium">Started</th>
            <th className="hidden px-3 py-2 text-left font-medium sm:table-cell">Duration</th>
            <th className="px-3 py-2 text-left font-medium">Error</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((j) => (
            <tr key={j.id} className="border-b border-edge-subtle last:border-0">
              <td className="px-3 py-2">
                <Badge className={JOB_STATUS_TONE[j.status]}>{j.status}</Badge>
              </td>
              <td className="px-3 py-2 text-2xs text-fg-muted">{j.trigger}</td>
              <td className="px-3 py-2 text-2xs text-fg-muted">
                <RelativeTime value={j.started_at ?? j.created_at} />
              </td>
              <td className="hidden px-3 py-2 text-2xs tabular-nums text-fg-faint sm:table-cell">
                {j.finished_at && j.started_at
                  ? `${Math.round((new Date(j.finished_at).getTime() - new Date(j.started_at).getTime()) / 1000)}s`
                  : j.status === 'running' || j.status === 'queued'
                    ? '…'
                    : '—'}
              </td>
              {/* The raw error behind a click, not red text in the row (review §4.11). */}
              <td className="max-w-56 px-3 py-2 text-2xs text-fg-muted">
                {j.error ? (
                  <details>
                    <summary className="cursor-pointer">Show</summary>
                    <code className="mt-1 block break-words font-mono text-3xs">{j.error}</code>
                  </details>
                ) : (
                  '—'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  )
}
