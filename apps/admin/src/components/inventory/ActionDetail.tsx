/**
 * FILE: apps/admin/src/components/inventory/ActionDetail.tsx
 * PURPOSE: One action of the app's map, wherever it is read (inside its user story, or on All actions):
 *          what must happen, what it calls and stores, the tests and live probes behind its state, its open
 *          findings and how the state changed.
 *
 * Data: GET /v1/admin/inventory/:pid/synthetic/:nodeId/history and …/status-history?node_id=
 */

import { useMemo, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { LINK_ACCENT } from '../../lib/chipTone'
import { findingMark } from '../../lib/findingEvidence'
import { ruleLabel } from '../../lib/gateLabels'
import { usePageData } from '../../lib/usePageData'
import { StatusMark, StatusPill } from '../signal/StatusMark'
import { ErrorAlert, Loading, RelativeTime, Sparkline } from '../ui'
import { CodeBlock } from '../ui/CodeBlock'
import { statusWord, type MapAction } from './mapActions'
import { severityOf, tabSearch, type MapFinding } from './inventoryView'

interface ProbeRun {
  id?: string
  status: string
  latency_ms?: number | null
  error_message?: string | null
  ran_at: string
}

interface Transition {
  id: string
  from_status: string | null
  to_status: string
  trigger: string
  changed_at: string
  evidence?: Record<string, unknown> | null
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1.5">
      <h5 className="font-semibold text-fg">{title}</h5>
      {children}
    </section>
  )
}

export function ActionDetail({ action: a, projectId, findings }: { action: MapAction; projectId: string; /** The open findings on this action. */ findings: readonly MapFinding[] }) {
  const [params] = useSearchParams()
  const { word, means } = statusWord(a.status)
  const claim = a.claimed && a.claimed !== a.status ? statusWord(a.claimed).word : null
  return (
    <div className="flex min-w-0 flex-col gap-4 text-sm" data-testid="inventory-action">
      <div className="flex max-w-reading flex-col gap-1 text-fg-secondary">
        {a.status === null ? (
          <p>No user story leads to this action, so its checked state is not shown here.</p>
        ) : (
          <p>{means}</p>
        )}
        {claim ? <p data-testid="inventory-claim">Your map file says: {claim}.{a.status === null ? '' : ` The checks say: ${word}.`}</p> : null}
        {a.left ? <p>The map file saved last does not have this action any more.</p> : null}
      </div>

      {a.expected.length > 0 ? (
        <Part title="What must happen">
          <ul className="flex list-disc flex-col gap-0.5 pl-4 text-fg">
            {a.expected.map((line) => <li key={line} className="wrap-break-word">{line}</li>)}
          </ul>
        </Part>
      ) : null}

      {findings.length > 0 ? (
        <Part title={`Open findings (${findings.length})`}>
          <ul className="divide-y divide-rule-subtle">
            {findings.map((f) => {
              const mark = findingMark({ severity: severityOf(f.severity), evidence: f.evidence })
              return (
                <li key={f.id}>
                  <Link to={{ search: tabSearch(params, 'gates', { finding: f.id }) }} className="flex min-h-10 items-start gap-2 py-2 text-fg hover:bg-surface-overlay/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-11">
                    <span className="flex h-5 items-center"><StatusMark status={mark.status} label={mark.word} /></span>
                    <span className="min-w-0 flex-1 wrap-break-word">{f.message}</span>
                    <span aria-hidden="true" className="text-fg-muted">›</span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </Part>
      ) : null}

      {a.calls.length + a.writes.length + a.reads.length > 0 ? (
        <dl
          // mushi-mushi-allowlist: label column / value column, so the values start at one x
          className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5">
          {a.calls.length > 0 ? <Fact name="Calls">{a.calls.map((c) => <code key={`${c.method} ${c.path}`} className="wrap-anywhere">{c.method} {c.path}</code>)}</Fact> : null}
          {a.writes.length > 0 ? <Fact name="Writes">{a.writes.map((w) => <span key={`${w.table} ${w.operation}`}><code>{w.table}</code> <span className="text-fg-secondary">({w.operation})</span></span>)}</Fact> : null}
          {a.reads.length > 0 ? <Fact name="Reads">{a.reads.map((r) => <code key={r}>{r}</code>)}</Fact> : null}
        </dl>
      ) : null}

      <Part title="Tests">
        {a.tests.length === 0 ? (
          <p className="max-w-reading text-fg-secondary">
            {a.left ? 'The map file named no test for it.' : <>None named, so it can never count as proven. Add one under <code>verified_by</code> in the map file.</>}
          </p>
        ) : (
          <ul className="divide-y divide-rule-subtle">
            {a.tests.map((t) => (
              <li key={`${t.file} ${t.name}`} className="py-1.5">
                <span className="text-fg wrap-break-word">{t.name}</span>
                <span className="block text-xs text-fg-secondary"><code className="wrap-anywhere">{t.file}</code>{t.framework ? ` · ${t.framework}` : ''}</span>
              </li>
            ))}
          </ul>
        )}
        {a.lastVerified ? <p className="text-fg-secondary">Last verified <RelativeTime value={a.lastVerified} /></p> : null}
      </Part>

      {a.nodeId ? <Measured nodeId={a.nodeId} projectId={projectId} settings={tabSearch(params, 'yaml')} /> : null}
      <CodeBlock title="View stored data" language="json" code={JSON.stringify({ ...(a.nodeId ? { node_id: a.nodeId } : {}), name: a.key, ...a.raw }, null, 2)} />
    </div>
  )
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-fg-secondary">{name}</dt>
      <dd className="flex min-w-0 flex-col gap-0.5 text-fg">{children}</dd>
    </>
  )
}

/** What Mushi Mushi stored about it over time: the live probes, and each change of its state. */
function Measured({ nodeId, projectId, settings }: { nodeId: string; projectId: string; settings: string }) {
  const id = encodeURIComponent(nodeId)
  const base = `/v1/admin/inventory/${projectId}`
  const probes = usePageData<{ runs: ProbeRun[] }>(`${base}/synthetic/${id}/history`, { deps: [nodeId] })
  const changes = usePageData<{ transitions: Transition[] }>(`${base}/status-history?node_id=${id}`, { deps: [nodeId] })
  const runs = probes.data?.runs
  const transitions = changes.data?.transitions
  return (
    <>
      <Part title="Live probes">
        {!runs ? (
          probes.error ? <ErrorAlert message={probes.error} onRetry={probes.reload} /> : <Loading text="Loading live probes…" />
        ) : runs.length === 0 ? (
          <p className="text-fg-secondary">
            No probe has run on it yet. <Link to={{ search: settings }} className={LINK_ACCENT}>Probe settings</Link>
          </p>
        ) : (
          <Probes runs={runs} />
        )}
      </Part>
      {changes.error && !transitions ? <ErrorAlert message={changes.error} onRetry={changes.reload} /> : null}
      {transitions && transitions.length > 0 ? (
        <Part title="How its state changed">
          <ul className="max-h-72 divide-y divide-rule-subtle overflow-y-auto">
            {transitions.slice(0, 50).map((t) => (
              <li key={t.id} className="flex flex-wrap items-baseline gap-x-3 py-1.5">
                <span className="min-w-0 flex-1 text-fg">
                  {t.from_status ? `${statusWord(t.from_status).word} → ` : ''}<strong className="font-semibold">{statusWord(t.to_status).word}</strong>
                  <span className="block text-xs text-fg-secondary">{whyWords(t)}</span>
                </span>
                <span className="whitespace-nowrap tabular-nums text-fg-muted"><RelativeTime value={t.changed_at} /></span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
    </>
  )
}

function Probes({ runs }: { runs: readonly ProbeRun[] }) {
  const last = runs[0]!
  const passed = runs.filter((r) => r.status === 'passed').length
  const speeds = useMemo(() => [...runs].reverse().flatMap((r) => (r.status === 'passed' && r.latency_ms ? [r.latency_ms] : [])), [runs])
  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusPill status={last.status === 'passed' ? 'passed' : last.status === 'skipped' ? 'cancelled' : 'failed'} label={`Last one ${last.status}`} strike={false} />
        <span className="text-fg-secondary"><RelativeTime value={last.ran_at} /></span>
        <span className="tabular-nums text-fg-secondary">{passed} of the last {runs.length} passed</span>
        {speeds.length > 1 ? <span className="inline-flex items-center gap-2 text-fg-secondary"><Sparkline values={speeds} width={96} height={20} /> {speeds.at(-1)} ms</span> : null}
      </p>
      {last.error_message ? <p className="max-w-reading text-fg wrap-break-word">{last.error_message}</p> : null}
    </div>
  )
}

/** What the state was worked out from. */
function whyWords(t: Transition): string {
  const e = t.evidence ?? {}
  const tests = typeof e.test_count === 'number' ? e.test_count : null
  const rules = Array.isArray(e.findings) ? e.findings.map((r) => ruleLabel(String(r))) : []
  const parts = [
    typeof e.latest_synthetic === 'string' ? `live probe ${e.latest_synthetic}` : null,
    tests === null ? null : tests === 0 ? 'no test' : `${tests} ${tests === 1 ? 'test' : 'tests'}`,
    ...rules,
    t.trigger === 'reconciler' || t.trigger === 'cron' ? null : t.trigger.replace(/_/g, ' '),
  ].filter(Boolean)
  return parts.length > 0 ? `From: ${parts.join(', ')}` : ''
}
