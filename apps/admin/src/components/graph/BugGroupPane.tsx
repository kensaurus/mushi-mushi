/**
 * FILE: apps/admin/src/components/graph/BugGroupPane.tsx
 * PURPOSE: One group of reports that read alike: whether something is still open, why they are together,
 *          the one step that helps, its reports, and where in the app it shows.
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { groupName, groupPlaces, groupSeverity, isStillOpen, mainOpenReport, reportName, whyTogether, type BugGroup } from '../../lib/bugGroups'
import { consoleDate } from '../../lib/format'
import { severityLabel } from '../../lib/tokens'
import { severityChipTone } from '../../lib/chipTone'
import { agoWords, shortAge } from '../reports/types'
import { StatusGlyph, TONE_INK } from '../signal/StatusGlyph'
import { Badge, Btn } from '../ui'
import { GroupPlaces } from './GroupPlaces'
import { CameBack, ReportSign, StateWords } from './GroupState'

export function BugGroupPane({ group: g, gone, onMerge }: { group: BugGroup; gone: boolean; onMerge: () => void }) {
  const { name, raw } = groupName(g)
  const open = isStillOpen(g)
  const next = mainOpenReport(g)
  const severity = groupSeverity(g)
  const places = groupPlaces(g.reports)
  return (
    <div className="@container flex min-w-0 flex-col gap-5" data-testid="bug-group-pane" data-group={g.id}>
      <header className="flex min-w-0 flex-col gap-2">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className={`inline-flex items-center gap-1.5 text-sm font-medium ${TONE_INK[open ? 'warn' : 'ok']}`}>
            <StatusGlyph tone={open ? 'warn' : 'ok'} /> {open ? `${g.open + g.fixing} still open` : 'All closed'}
          </span>
          {severity ? <Badge className={severityChipTone(severity)}>{severityLabel(severity)}</Badge> : null}
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">{name}</h3>
        {raw ? <p className="text-xs text-fg-secondary wrap-anywhere"><code>{raw}</code></p> : null}
        <p className="max-w-reading text-sm text-fg-secondary" data-testid="group-why">{whyTogether(g)}</p>
        {gone ? <p role="status" className="text-sm text-fg-secondary">This group is no longer on the list.</p> : next ? (
          <div>
            <Btn kind="open" variant="primary" to={`/reports/${next.id}`} data-primary data-testid="group-open-report">{next.id === g.canonical_report_id ? 'Open main report' : g.open + g.fixing === 1 ? 'See the open report' : 'See the newest open report'}</Btn>
          </div>
        ) : null}
      </header>

      {places.length > 0 ? <Part title="Where it shows" count={places.length}>
        <GroupPlaces key={g.id} places={places} members={g.members} />
      </Part> : null}

      <Part title="Reports" count={g.members}>
        <p className="mb-2 text-sm"><StateWords group={g} /></p>
        <ul aria-label="Reports in this group" className="border-t border-rule-subtle">
          {g.reports.map((r) => {
            const said = reportName(r)
            return (
              <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 border-b border-rule-subtle py-2 text-sm" data-testid="group-report" data-state={r.state}>
                <Link to={`/reports/${r.id}`} title={said.raw ?? undefined} className="line-clamp-2 min-w-0 rounded-xs font-medium text-fg wrap-break-word hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">{said.name || 'Report without a title'}</Link>
                {r.created_at ? <time dateTime={r.created_at} title={consoleDate(r.created_at, { time: true })} aria-label={agoWords(r.created_at)} className="whitespace-nowrap tabular-nums text-fg-muted">{shortAge(r.created_at)}</time> : <span />}
                <span className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-3 text-fg-secondary">
                  <ReportSign state={r.state} status={r.status} />
                  {r.came_back && r.status !== 'reopened' ? <CameBack /> : null}
                  {r.closed_reason === 'duplicate' ? <span>same bug</span> : null}
                  {r.id === g.canonical_report_id ? <span>main report</span> : null}
                  {r.page ?? r.part ? <span className="min-w-0 truncate">{r.page ?? r.part}</span> : null}
                </span>
              </li>
            )
          })}
        </ul>
        {g.members > g.reports.length ? <p className="mt-2 text-sm text-fg-secondary">The first {g.reports.length} of {g.members} are listed.</p> : null}
      </Part>

      {g.can_merge && !gone ? <div><Btn kind="save" glyph="merge" variant="ghost" size="sm" onClick={onMerge}>Merge into another group</Btn></div> : null}
    </div>
  )
}

function Part({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0">
      <h4 className="mb-2 text-sm font-semibold text-fg">{title} <span className="font-normal tabular-nums text-fg-muted">{count}</span></h4>
      {children}
    </section>
  )
}
