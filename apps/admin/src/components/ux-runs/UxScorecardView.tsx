/**
 * FILE: apps/admin/src/components/ux-runs/UxScorecardView.tsx
 * PURPOSE: The UX scorecard on /ux-runs?view=scorecard (ADR 0067): every page
 *          of the app scored 1–10 on a written rubric, worst first, with its
 *          trend across runs; the root causes that span pages; and the
 *          reports they were filed as. `mushi-ux scorecard --sync` fills it,
 *          and so does `mushi-ux upload` for a phone app's own screenshots
 *          (ADR 0073): those runs carry a platform badge ("Android · Pixel 8").
 *
 * Data: GET /v1/admin/projects/:pid/ux-scorecard[?run=<id>]
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, ListRow, ListRows, Loading, PageColumns, PageEmpty, Sparkline, StatLine, ScoreBadge } from '../ui'
import { pluralizeWithCount } from '../../lib/format'
import { formatRelative } from '../ui/metrics'
import { PageLoadError } from '../PageLoadError'
import { apiFetchMutate } from '../../lib/supabase'
import { useEntitlements } from '../../lib/useEntitlements'
import { usePageData } from '../../lib/usePageData'
import {
  crossCuttingCauses,
  deltaLabel,
  reportForCause,
  runDetailWithoutPlatform,
  runPlatformLabel,
  screensBandsLine,
  UX_DIMENSION_LABEL,
  UX_DIMENSIONS,
  type UxScorecardData,
  type UxScorecardRow,
} from '../../lib/uxScorecard'
import { HelpNote } from '../ui/HelpNote'

const SEVERITY_TONE = { high: 'danger', medium: 'warn', low: 'info' } as const
/** Viewports offered for the next run: desktop first (console apps), a laptop, a phone. */
const VIEWPORTS = ['1440x900', '1280x800', '390x844'] as const

const unscoredNames = (pages: NonNullable<UxScorecardData['unscored']>) => pages.map((u) => `${u.label}${u.note ? ` (${u.note})` : ''}`).join('; ')

/** A native run's platform as a small phone glyph and its words; a web run shows nothing. */
function PlatformBadge({ label }: { label: string }) {
  return (
    <Badge tone="neutral" className="gap-1" title={`Screens captured from the ${label} app, not a browser`}>
      <svg viewBox="0 0 12 12" width={11} height={11} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
        <rect x="3.4" y="0.8" width="5.2" height="10.4" rx="1.2" />
        <path d="M5.3 9.6H6.7" />
      </svg>
      {label}
    </Badge>
  )
}

/** The viewport the next `mushi-ux scorecard` run of this app uses (project setting). */
function ViewportSetting({ projectId, value, onSaved }: { projectId: string; value: string; onSaved: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { canEditProject } = useEntitlements()
  if (!canEditProject) return <span>Next run at {value}</span>
  const options = (VIEWPORTS as readonly string[]).includes(value) ? VIEWPORTS : [value, ...VIEWPORTS]
  return (
    <label className="flex items-center gap-1.5">
      <span>Next run at</span>
      <select
        className="rounded-sm border border-edge-subtle bg-surface px-1.5 py-0.5 text-xs text-fg"
        value={value}
        disabled={busy}
        onChange={async (e) => {
          setBusy(true)
          setError(null)
          const res = await apiFetchMutate<{ viewport: string }>(`/v1/admin/projects/${projectId}/ux-scorecard`, { method: 'PATCH', body: JSON.stringify({ viewport: e.target.value }) })
          setBusy(false)
          if (res.ok) onSaved()
          else setError(res.error?.message ?? 'Not saved.')
        }}
      >
        {options.map((v) => (
          <option key={v} value={v}>
            {v === '390x844' ? `${v} (phone)` : v}
          </option>
        ))}
      </select>
      {error && <span className="text-danger">{error}</span>}
    </label>
  )
}

export function UxScorecardView({ projectId, runId, onPickRun }: { projectId: string; runId: string | null; onPickRun: (id: string) => void }) {
  const path = `/v1/admin/projects/${projectId}/ux-scorecard${runId ? `?run=${encodeURIComponent(runId)}` : ''}`
  const q = usePageData<UxScorecardData>(path)
  const [open, setOpen] = useState<string | null>(null)

  if (q.error) return <PageLoadError error={q.error} resource="the UX scorecard" endpoint={path} onRetry={q.reload} />
  if (q.loading && !q.data) return <Loading text="Loading the scorecard…" />
  const d = q.data
  if (!d?.run) {
    return (
      <PageEmpty
        title="No scorecard yet"
        sentence={`Score every page of this app on your machine, with your signed-in browser profile: mushi-ux scorecard --url <your app> --profile-dir <cached profile> --sync. Pages are scored at ${d?.viewport ?? '1440x900'}; add --file to file the top root causes as bugs.`}
        secondary={<HelpNote>A phone app: take its screenshots (Maestro, adb or the iOS simulator), then upload them with mushi-ux upload &lt;dir&gt; --platform android (or ios).</HelpNote>}
      />
    )
  }
  const platformLabel = runPlatformLabel(d.run)
  const detail = runDetailWithoutPlatform(d.run)
  const cross = crossCuttingCauses(d.causes)
  const scored = d.rows.filter((r) => !r.sameAs)
  // The spread over the three bands, never one typical number (review P2-12, ADR 0133).
  const bands = d.summary?.bands ?? {
    needsWork: scored.filter((r) => r.overall <= 4).length,
    ok: scored.filter((r) => r.overall > 4 && r.overall < 7).length,
    good: scored.filter((r) => r.overall >= 7).length,
  }
  const worst = bands.needsWork

  const scoredCount = d.summary?.screens ?? d.rows.length
  const filed = d.reports.filter((r) => cross.some((c) => c.patternKey === r.pattern_key)).length

  return (
    <div className="flex flex-col gap-4">
      {d.run.error && <p className="text-xs text-danger">{d.run.error}</p>}

      {/* The run's numbers on one line above the columns (ADR 0081), not four 100 px tiles. The spread
          over the three bands is three entries, never one typical number (review P2-12, ADR 0133). */}
      <StatLine
        label="This scorecard in numbers"
        data-testid="ux-scorecard-numbers"
        spread
        pairs
        items={[
          {
            key: 'scored',
            label: 'Pages scored',
            value: scoredCount,
            detail: `${scoredCount} page${scoredCount === 1 ? '' : 's'} scored${d.summary?.duplicates ? `, ${d.summary.duplicates} duplicates set aside` : ''}${d.summary?.looksLikeHome ? `, ${d.summary.looksLikeHome} like the launch screen` : ''}${d.summary?.notReached ? `, ${d.summary.notReached} didn't reach` : ''}`,
          },
          { key: 'needs-work', label: '1–4 need work', value: worst, dot: worst > 0 ? 'danger' : undefined, detail: 'Misleading or blocked: pages at 4 or below' },
          { key: 'ok', label: '5–6 OK with problems', value: bands.ok, dot: bands.ok > 0 ? 'warn' : undefined },
          { key: 'good', label: '7–10 good', value: bands.good, dot: bands.good > 0 ? 'ok' : undefined },
          { key: 'causes', label: 'Root causes', value: cross.length, detail: 'Each spans pages; fix once' },
          { key: 'filed', label: 'Filed as bugs', value: filed, detail: 'One report per cause' },
        ]}
      />

      {/* Desktop (2026-12-10): causes and pages in the main column; which run this is beside them. */}
      <PageColumns
        // First in reading order, so a phone keeps the order this page had before its columns.
        asideFirst
        asideLabel="This scorecard run"
        aside={
          <section aria-labelledby="ux-run" className="layout-section flex flex-col gap-2 text-xs text-fg-secondary">
            <h2 id="ux-run" className="section-title">
              This run
            </h2>
            <label className="flex flex-col gap-1">
              <span>Run</span>
              <select
                className="w-full rounded-sm border border-edge-subtle bg-surface px-1.5 py-1 text-xs text-fg"
                value={d.run.local_run_id}
                onChange={(e) => onPickRun(e.target.value)}
              >
                {d.runs.map((r) => (
                  <option key={r.local_run_id} value={r.local_run_id}>
                    {formatRelative(r.started_at)} · {pluralizeWithCount(r.counts?.scored ?? 0, 'page')}{r.counts?.bands ? ` · ${screensBandsLine(r.counts.bands)}` : ''}
                    {runPlatformLabel(r) ? ` · ${runPlatformLabel(r)}` : ''}
                  </option>
                ))}
              </select>
            </label>
            {/* Facts as label · value rows (a dt and its dd share a row). */}
            <dl className="flex flex-col gap-1">
              {platformLabel && (
                <div className="flex items-center gap-3">
                  <dt className="w-20 shrink-0">Platform</dt>
                  <dd className="m-0"><PlatformBadge label={platformLabel} /></dd>
                </div>
              )}
              <div className="flex items-center gap-3">
                <dt className="w-20 shrink-0">Scored at</dt>
                <dd className="m-0 text-fg">{detail ?? `viewport ${d.viewport}`}</dd>
              </div>
              {d.run.model && (
                <div className="flex min-w-0 items-center gap-3">
                  <dt className="w-20 shrink-0">Scored by</dt>
                  <dd className="m-0 min-w-0 truncate text-fg" title={d.run.model}>{d.run.model}</dd>
                </div>
              )}
              {d.rubricVersion && (
                <div className="flex items-center gap-3">
                  <dt className="w-20 shrink-0">Rubric</dt>
                  <dd className="m-0 text-fg" title="Trends compare runs of the same rubric version only">{d.rubricVersion}</dd>
                </div>
              )}
              {d.run.status !== 'done' && (
                <div className="flex items-center gap-3">
                  <dt className="w-20 shrink-0">State</dt>
                  <dd className="m-0"><Badge tone={d.run.status === 'failed' ? 'danger' : 'info'}>{d.run.status === 'failed' ? 'Failed' : 'Running'}</Badge></dd>
                </div>
              )}
            </dl>
            <ViewportSetting projectId={projectId} value={d.viewport} onSaved={q.reload} />
            {(d.unscored?.length ?? 0) > 0 && (
              // Few are named; 75 names were a wall of text, so more stand behind their number.
              d.unscored!.length <= 5 ? (
                <p className="text-xs text-fg-muted">Not scored: {unscoredNames(d.unscored!)}</p>
              ) : (
                <HelpNote label={`${d.unscored!.length} pages not scored`} className="text-xs">{unscoredNames(d.unscored!)}</HelpNote>
              )
            )}
          </section>
        }
      >
      {cross.length > 0 && (
        <section aria-labelledby="ux-causes" className="flex flex-col gap-1">
          <h2 id="ux-causes" className="section-title">
            Root causes across pages
          </h2>
          {/* One line per cause: severity, the cause and its problem, what it touches, its bug. The fix and
              the pages open on click (ADR 0081: a row, not a card per cause). */}
          <ListRows aria-label="Root causes across pages" data-testid="ux-causes">
            {cross.map((c) => {
              const report = reportForCause(c, d.reports)
              return (
                <ListRow
                  key={c.patternKey}
                  toggleLabel={`More on ${c.title}`}
                  mark={<Badge tone={SEVERITY_TONE[c.severity]}>{c.severity}</Badge>}
                  title={<span title={c.title}>{c.title}</span>}
                  sub={<span title={c.problem}>{c.problem}</span>}
                  meta={
                    <>
                      <Badge tone="info">{UX_DIMENSION_LABEL[c.dimension]}</Badge>
                      {c.kind === 'contradiction' && <Badge tone="warn">Two views disagree</Badge>}
                      <span className="tabular-nums">{c.pages.length} page{c.pages.length === 1 ? '' : 's'}</span>
                    </>
                  }
                  actions={
                    report ? (
                      <Link className="text-xs text-link underline underline-offset-2" to={`/reports/${report.id}`}>
                        Bug · {report.status}
                      </Link>
                    ) : null
                  }
                  detail={
                    <div className="flex flex-col gap-1 text-xs">
                      <p className="text-fg-secondary">{c.problem}</p>
                      <p className="text-fg">
                        <span className="font-medium">Fix:</span> {c.fix}
                      </p>
                      <p className="text-xs text-fg-muted">
                        {c.pages.length} page{c.pages.length === 1 ? '' : 's'}: {c.pages.map((pg) => pg.label).join(', ')}
                      </p>
                    </div>
                  }
                />
              )
            })}
          </ListRows>
        </section>
      )}

      <section aria-labelledby="ux-pages" className="flex flex-col gap-2">
        <h2 id="ux-pages" className="section-title">
          Pages, worst first
        </h2>
        <div className="overflow-x-auto border-y border-rule-subtle">
          <table className="data-table data-table-flush">
            <thead>
              <tr>
                <th scope="col">Score</th>
                <th scope="col">Page</th>
                <th scope="col">Trend</th>
                <th scope="col">Weakest</th>
                <th scope="col">Top problem</th>
              </tr>
            </thead>
            <tbody>
              {d.rows.map((r) => (
                <PageRow key={r.key} row={r} open={open === r.key} onToggle={() => setOpen(open === r.key ? null : r.key)} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
      </PageColumns>
    </div>
  )
}

function PageRow({ row, open, onToggle }: { row: UxScorecardRow; open: boolean; onToggle: () => void }) {
  const weakest = [...UX_DIMENSIONS].sort((a, b) => row.scores[a] - row.scores[b]).slice(0, 2)
  const delta = deltaLabel(row.delta)
  const top = row.issues[0]
  return (
    <>
      <tr>
        <td>
          <ScoreBadge score={row.overall} showMax={false} />
          {delta && <span className={`ml-1 text-xs ${row.delta! > 0 ? 'text-ok' : 'text-danger'}`}>{delta}</span>}
        </td>
        <td>
          <button type="button" onClick={onToggle} aria-expanded={open} className="text-left">
            <span className="block font-medium text-fg">{row.label}</span>
            <span className="block text-xs text-fg-muted">{row.key}</span>
          </button>
        </td>
        <td>
          {row.history.length ? <Sparkline values={[...row.history, row.overall]} ariaLabel={`Scores across runs: ${[...row.history, row.overall].join(', ')}`} width={64} height={16} /> : <span className="text-xs text-fg-muted">first run</span>}
        </td>
        <td className="text-fg-secondary">{weakest.map((dim) => `${UX_DIMENSION_LABEL[dim]} ${row.scores[dim]}`).join(' · ')}</td>
        <td className="text-fg-secondary">{top ? top.title : 'Nothing a user would trip on'}</td>
      </tr>
      {open && (
        <tr className="bg-surface-raised/40">
          <td colSpan={5}>
            <p className="text-xs text-fg-muted">{UX_DIMENSIONS.map((dim) => `${UX_DIMENSION_LABEL[dim]} ${row.scores[dim]}`).join(' · ')}</p>
            <ol className="mt-2 flex flex-col gap-2">
              {row.issues.map((i, n) => (
                <li key={n} className="text-xs">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={SEVERITY_TONE[i.severity]}>{i.severity}</Badge>
                    <span className="font-medium text-fg">{i.title}</span>
                  </span>
                  <span className="mt-0.5 block text-fg-secondary">{i.problem}</span>
                  <span className="mt-0.5 block text-xs text-fg-muted">
                    Evidence: “{i.evidence}”{i.evidenceSeen ? '' : ' (seen on the screenshot, not in the page text)'}
                  </span>
                  <span className="mt-0.5 block text-fg">
                    <span className="font-medium">Fix:</span> {i.fix}
                  </span>
                </li>
              ))}
            </ol>
          </td>
        </tr>
      )}
    </>
  )
}
