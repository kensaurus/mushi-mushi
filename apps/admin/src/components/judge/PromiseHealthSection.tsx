/**
 * FILE: apps/admin/src/components/judge/PromiseHealthSection.tsx
 * PURPOSE: The Judge page's "Promise health" (owner's review 2026-12-09, P1-8; ADR 0131): one
 *          row per promise N1–N7 with its status word, then each of its numbers with its value and
 *          whether anything computes it yet. A number nothing computes says "Not computed yet" and
 *          never counts as checked; a computed number with no value in the last 7 days reads Not
 *          checked (statusWords.ts), so an empty week never looks like a good one.
 *
 *          Its own read (GET /v1/admin/projects/:id/promise-health), so the Judge page's other
 *          calls stay as they are.
 */

import { Section } from '../ui'
import { StatusWord } from '../ui/StatusWord'
import { usePageData } from '../../lib/usePageData'
import {
  PROMISE_NAME,
  metricLabel,
  metricScope,
  metricValue,
  statusFor,
  type PromiseHealthData,
  type PromiseHealthMetric,
} from '../../lib/promiseHealth'

export function PromiseHealthSection({ projectId }: { projectId: string | null }) {
  const q = usePageData<PromiseHealthData>(projectId ? `/v1/admin/projects/${projectId}/promise-health` : null)
  if (!projectId || (!q.data && !q.error)) return null
  return <PromiseHealthView data={q.data ?? null} failed={Boolean(q.error) && !q.data} />
}

function MetricLine({ m }: { m: PromiseHealthMetric }) {
  const scope = metricScope(m)
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 text-xs" data-testid="promise-health-metric" data-metric={m.id} data-computed={m.computed ? 'yes' : 'no'}>
      <span className="text-fg-secondary">{metricLabel(m.id)}</span>
      {m.computed ? (
        <>
          <span className={`font-medium tabular-nums ${m.state === 'needs_you' ? 'text-danger' : 'text-fg'}`}>{metricValue(m)}</span>
          {scope ? <span className="text-fg-muted">({scope})</span> : null}
        </>
      ) : (
        <span className="text-fg-muted" data-testid="promise-health-not-computed">Not computed yet</span>
      )}
    </li>
  )
}

/** @internal Exported for tests: the section for a given answer. */
export function PromiseHealthView({ data, failed = false }: { data: PromiseHealthData | null; failed?: boolean }) {
  return (
    <Section title="Promise health">
      <p className="mb-2 text-xs text-fg-muted">
        Each promise, the numbers that check it, and whether each produced a value in the last {data?.freshDays ?? 7} days.
      </p>
      {failed || !data ? (
        <div className="flex items-center gap-2 text-sm" data-testid="promise-health-failed">
          <StatusWord state="not_checked" />
          <span className="text-fg-secondary">Promise health could not be read. Refresh the page to try again.</span>
        </div>
      ) : (
        <ul className="divide-y divide-edge-subtle" data-testid="promise-health">
          {data.promises.map((p) => (
            <li key={p.promise} className="py-2" data-testid="promise-health-row" data-promise={p.promise} data-state={p.state}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <StatusWord state={statusFor(p.state)} />
                <span className="text-sm font-medium text-fg">{p.promise} {PROMISE_NAME[p.promise]}</span>
                <span className="text-xs text-fg-muted">{p.measured} of {p.total} measured lately</span>
              </div>
              <ul className="mt-1 space-y-0.5 pl-1">
                {p.metrics.map((m) => (
                  <MetricLine key={m.id} m={m} />
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
