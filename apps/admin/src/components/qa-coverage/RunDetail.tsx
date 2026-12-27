/**
 * FILE: apps/admin/src/components/qa-coverage/RunDetail.tsx
 * PURPOSE: One run of a scheduled test, opened in the run history: what started it, how long it took,
 *          what it saw, each thing that did not match (what was expected, what was there), the files
 *          kept as evidence and the replay. What the page looked like comes first.
 */

import { usePageData } from '../../lib/usePageData'
import { providerWords } from '../../lib/qaSkipReason'
import { Badge, ErrorAlert, RelativeTime } from '../ui'
import { LINK_ACCENT } from '../../lib/chipTone'
import type { QaEvidence, QaRun } from './types'

const STARTED_BY: Record<string, string> = { cron: 'the schedule', manual: 'Run now' }

export function RunDetail({ run, projectId, storyId, isDirectFetch }: {
  run: QaRun
  projectId: string
  storyId: string
  /** The test reads the page's text only, so it never has pictures. */
  isDirectFetch?: boolean
}) {
  const { data, loading } = usePageData<{ evidence: QaEvidence[] }>(
    `/v1/admin/projects/${projectId}/qa-stories/${storyId}/runs/${run.id}/evidence`,
    { deps: [run.id] },
  )
  // Only evidence with a file behind it. An older server may still send rows with none.
  const evidence = (data?.evidence ?? []).filter((ev): ev is QaEvidence & { signed_url: string } => Boolean(ev.signed_url))
  const ms = run.latency_ms ?? (run.finished_at ? new Date(run.finished_at).getTime() - new Date(run.started_at).getTime() : null)
  const failures = run.assertion_failures ?? []
  const pictures = evidence.filter((ev) => ev.kind === 'screenshot')
  const files = evidence.filter((ev) => ev.kind !== 'screenshot')

  return (
    <div className="flex min-w-0 flex-col gap-3 pb-4 text-sm" data-testid="qa-run-detail">
      {run.summary && <p className="max-w-reading text-fg wrap-break-word">{run.summary}</p>}
      {/* A run that never started did not fail: its summary says why, and the code after it is for machines. */}
      {run.error_message && !(run.status === 'skipped' && run.summary) && <ErrorAlert title="Run failed" message={run.error_message} />}

      {pictures.map((ev) => (
        <figure key={ev.id} className="min-w-0">
          <a href={ev.signed_url} target="_blank" rel="noopener noreferrer" className="block w-fit max-w-full">
            <img src={ev.signed_url} alt={ev.step_label ?? 'Screenshot'} width={800} height={500} className="h-auto max-h-72 w-auto max-w-full rounded-sm border border-edge-subtle object-contain" loading="lazy" />
          </a>
          <figcaption className="mt-1 flex flex-wrap items-center gap-x-3 text-fg-secondary">
            <span className="min-w-0 wrap-break-word">{ev.step_label ?? 'Screenshot'}</span>
            <span className="ml-auto tabular-nums"><RelativeTime value={ev.captured_at} /></span>
          </figcaption>
        </figure>
      ))}

      {failures.length > 0 && (
        <div>
          <h5 className="font-semibold text-fg">What did not match ({failures.length})</h5>
          <ul className="divide-y divide-rule-subtle">
            {failures.map((f, i) => (
              <li key={i} className="py-2">
                <p className="font-medium text-fg wrap-break-word">{f.step}</p>
                <dl
                  // mushi-mushi-allowlist: label column / value column, so the values start at one x
                  className="mt-0.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-fg-secondary">
                  <dt>Expected</dt>
                  <dd className="wrap-break-word">{f.expected ?? 'anything'}</dd>
                  <dt>Found</dt>
                  <dd className="text-danger wrap-break-word">{f.actual ?? 'nothing'}</dd>
                </dl>
              </li>
            ))}
          </ul>
        </div>
      )}

      {loading ? (
        <p className="text-fg-secondary">Loading evidence…</p>
      ) : files.length > 0 ? (
        <div>
          <h5 className="font-semibold text-fg">{pictures.length > 0 ? 'Other evidence' : 'Evidence'} ({files.length})</h5>
          <ul className="divide-y divide-rule-subtle">
            {files.map((ev) => (
              <li key={ev.id} className="flex flex-col gap-2 py-2">
                <p className="flex flex-wrap items-center gap-x-3 text-fg-secondary">
                  <Badge>{ev.kind}</Badge>
                  {ev.step_label && <span className="min-w-0 wrap-break-word">{ev.step_label}</span>}
                  <span className="ml-auto tabular-nums"><RelativeTime value={ev.captured_at} /></span>
                </p>
                {ev.kind === 'video' ? (
                  <video src={ev.signed_url} controls className="max-h-48 w-full" />
                ) : (
                  <a href={ev.signed_url} target="_blank" rel="noopener noreferrer" className={LINK_ACCENT}>Download {ev.kind}</a>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : pictures.length > 0 || run.status === 'skipped' ? null : (
        <p className="text-fg-secondary">
          {isDirectFetch ? 'This test reads the text of the page, so it takes no screenshots.' : 'No evidence captured for this run.'}
        </p>
      )}

      <p className="flex flex-wrap gap-x-3 text-fg-secondary">
        <span>Started by {STARTED_BY[run.triggered_by ?? 'cron'] ?? run.triggered_by?.replace(/_/g, ' ')}</span>
        {run.provider && <span>{providerWords(run.provider)}</span>}
        {ms != null && <span className="tabular-nums">{(ms / 1000).toFixed(1)} s</span>}
        {run.finished_at && <span>Finished <RelativeTime value={run.finished_at} /></span>}
        {run.provider_session_url && (
          <a href={run.provider_session_url} target="_blank" rel="noopener noreferrer" className={LINK_ACCENT}>
            Watch the replay
          </a>
        )}
      </p>
    </div>
  )
}
