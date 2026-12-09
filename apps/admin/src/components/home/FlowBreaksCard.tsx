/**
 * FILE: apps/admin/src/components/home/FlowBreaksCard.tsx
 * PURPOSE: Home's "Where flow breaks" (ADR 0131): which areas of the app break people's flow,
 *          and how (the six breakdown families), as one heat grid, worst area first. Each cell
 *          opens the Bugs list with exactly the reports it counts. Your users' reports by
 *          default; "Everyone" adds the team's, agents' and machine reports.
 *
 *          Its own read (GET /v1/admin/projects/:id/experience/heat), like ScreensCard, so Home's
 *          one call stays as it is. Codes never show: columns are family names, hover text the
 *          plain label of the cell's most common breakdown.
 *
 *          Above the grid, one line says how many of the last week's reports have a breakdown at
 *          all (diagnosed, first read only, none), so an empty grid never reads as "nothing broke"
 *          (P0-1 of the 2026-12-09 review). A zero says whether it was measured.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Section, SegmentedControl } from '../ui'
import { HeatGrid, type HeatColumn, type HeatRow } from '../signal/HeatGrid'
import { usePageData } from '../../lib/usePageData'
import { EB_FAMILY_LABEL, ebLabel } from '../../lib/experienceBreakdown'
import {
  BREAKDOWN_FAMILIES,
  coverageSentence,
  familyHint,
  flowBreaksModel,
  type ExperienceHeatData,
  type HeatScope,
} from '../../lib/experienceView'

const DAYS = 30

const SCOPES = [
  { id: 'users', label: 'Your users' },
  { id: 'everyone', label: 'Everyone' },
] as const satisfies ReadonlyArray<{ id: HeatScope; label: string }>

export function FlowBreaksCard({ projectId }: { projectId: string }) {
  const q = usePageData<ExperienceHeatData>(`/v1/admin/projects/${projectId}/experience/heat?days=${DAYS}`)
  // No answer yet is not "no breakdowns": draw nothing until the server has answered or failed.
  if (!q.data && !q.error) return null
  return <FlowBreaksView data={q.data ?? null} failed={Boolean(q.error) && !q.data} />
}

/** @internal Exported for tests: the card for a given answer. */
export function FlowBreaksView({ data, failed = false }: { data: ExperienceHeatData | null; failed?: boolean }) {
  const [scope, setScope] = useState<HeatScope>('users')
  const days = data?.days ?? DAYS
  const model = data ? flowBreaksModel(data, scope) : null
  const anyAtAll = (data?.total ?? 0) > 0
  const cover = data ? coverageSentence(data.coverage) : null

  const columns: HeatColumn[] = BREAKDOWN_FAMILIES.map((f) => ({
    id: f,
    label: EB_FAMILY_LABEL[f],
    scale: 'heat',
    // One scale for the whole grid: darker means more, wherever the cell is.
    max: model?.max ?? 0,
    hint: familyHint(f),
  }))
  const rows: HeatRow[] = (model?.rows ?? []).map((r) => ({
    id: r.area,
    label: r.area,
    sub: `${r.total} ${r.total === 1 ? 'report' : 'reports'}`,
    cells: Object.fromEntries(
      BREAKDOWN_FAMILIES.map((f) => {
        const cell = r.cells[f]
        if (!cell) return [f, { value: 0, display: '' }]
        const words = `${r.area}: ${cell.n} ${cell.n === 1 ? 'report' : 'reports'}, mostly "${ebLabel(cell.top)}"`
        return [
          f,
          {
            value: cell.n,
            title: words,
            display: (
              <Link to={cell.href} className="flex h-full w-full items-center justify-center hover:underline" aria-label={`${words}. Open them in Bugs`} data-testid="flow-breaks-cell">
                {cell.n}
              </Link>
            ),
          },
        ]
      }),
    ),
  }))

  return (
    <Section
      title="Where flow breaks"
      id="home-flow-breaks"
      action={
        anyAtAll ? (
          <SegmentedControl<HeatScope> size="sm" value={scope} options={SCOPES} onChange={setScope} ariaLabel="Whose reports to count" />
        ) : undefined
      }
    >
      <div data-testid="flow-breaks">
        {failed ? (
          <p className="text-xs text-fg-secondary">Could not read the breakdowns just now. Home tries again on its next refresh.</p>
        ) : !anyAtAll ? (
          <p className="text-xs text-fg-secondary" data-testid="flow-breaks-empty" data-measured={cover?.measured ? 'yes' : 'no'}>
            {cover?.text}{' '}
            <Link to="/reports" className="text-link underline-offset-2 hover:underline">
              Open Bugs
            </Link>
          </p>
        ) : rows.length === 0 && (model?.noArea ?? 0) === 0 ? (
          <p className="text-xs text-fg-secondary" data-testid="flow-breaks-empty-scope">
            None from your users in the last {days} days. Choose Everyone to see the team's, agents' and machine reports.
          </p>
        ) : (
          <>
            {cover && (
              <p className="mb-1 text-2xs text-fg-secondary" data-testid="flow-breaks-coverage" data-measured={cover.measured ? 'yes' : 'no'}>
                {cover.text}
              </p>
            )}
            {rows.length > 0 && <HeatGrid caption={`Last ${days} days, by area`} columns={columns} rows={rows} rowHeader="Area" testId="flow-breaks-grid" />}
            {(model?.noArea ?? 0) > 0 && (
              <p className="mt-1 text-2xs text-fg-secondary" data-testid="flow-breaks-no-area">
                {model!.noArea} more {model!.noArea === 1 ? 'has' : 'have'} no area yet.
              </p>
            )}
            {data?.truncated && <p className="mt-1 text-2xs text-fg-muted">Counted the first 10,000 reports; the real numbers are higher.</p>}
          </>
        )}
      </div>
    </Section>
  )
}
