/**
 * FILE: apps/admin/src/components/reports/FixFirstQueue.tsx
 * PURPOSE: The open bug to fix first (lib/fixFirst): severity, why it leads, how many people it reached
 *          and how long ago. The next four sit behind "Then N more", and the "most reported area" line
 *          closes it. The list keeps the order the person chose.
 *
 *          Beside the side panel it is a small section under it with no button of its own: the panel
 *          holds the page's one black button. On a narrow page it is one line above the list, with
 *          "Open the worst" as that button.
 *
 * Data: GET /v1/admin/reports?status=open (the newest 200 open reports).
 */

import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Btn, Card, InfoHint, RelativeTime, SeverityPill, Skeleton } from '../ui'
import { IconAlertTriangle } from '../icons'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { usePageData } from '../../lib/usePageData'
import { fixFirstGroups, fixGateReason, machineFindingLabel, peopleHit, type FixFirstGroup } from '../../lib/fixFirst'
import { pluralize, reportHeadline } from '../../lib/format'
import type { ReportRow } from './types'

const OPEN_PATH = '/v1/admin/reports?status=open&sort=created_at&dir=desc&limit=200'

function title(r: ReportRow): string {
  return reportHeadline((r.title ?? r.summary ?? r.description ?? '').trim()) || 'Untitled report'
}

type Group = FixFirstGroup<ReportRow>

// ADR 0139 §5: the order is the breakdown's gate, then people reached; severity is shown for reference.
const WHY = "Bugs people ran into come first: numbers that don't agree, then lost or doubled money or data, then the rest by how many people they reached. Severity is shown beside each and only breaks ties. What a check found comes after them. A first read that is not checked yet does not move a bug up."

/** One bug to fix first: severity, title, reach and age, on one line from sm up. On a
 *  phone the title takes its own line under severity and reach, so it is not squeezed
 *  to two words beside them. */
function FixFirstItem({ group: { lead: r, members, apps }, rank, stacked = false }: { group: Group; rank: number; /** In the narrow aside: the title over its facts. */ stacked?: boolean }) {
  const people = members.reduce((n, m) => n + peopleHit(m), 0)
  // A check or a guess reached nobody: "4 people" on a code-audit finding was false (live walk 2026-12-01).
  const reach = machineFindingLabel(r) ?? `${people} ${pluralize(people, 'person', 'people')}`
  // The same bug in several apps (or filed several times) is one row.
  const spread = apps > 1 ? `${apps} apps` : members.length > 1 ? `${members.length} reports` : null
  const name = title(r)
  // Why it sits above the rest (ADR 0139 §5): a mark and words, never colour alone.
  const gate = fixGateReason(r)
  const gateMark = gate ? (
    <span className="shrink-0 whitespace-nowrap text-2xs font-semibold text-danger" data-testid="reports-fix-first-gate">
      <span aria-hidden="true">◆ </span>
      {gate}
    </span>
  ) : null
  if (stacked) {
    return (
      <span className="flex min-w-0 flex-1 flex-col gap-0.5" data-testid={`reports-fix-first-${r.id}`}>
        <Link to={`/reports/${r.id}`} title={name} className="line-clamp-2 wrap-break-word text-sm font-medium text-fg hover:underline">
          {name}
        </Link>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 text-2xs text-fg-muted">
          <SeverityPill severity={r.severity} className="text-2xs!" />
          {gateMark}
          <span className="tabular-nums">{[reach, spread].filter(Boolean).join(' · ')} · <RelativeTime value={r.created_at} /></span>
        </span>
      </span>
    )
  }
  return (
    <span className="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-x-2.5 gap-y-0.5 sm:flex-nowrap" data-testid={`reports-fix-first-${r.id}`}>
      {rank > 1 ? <span className="w-4 shrink-0 text-right text-2xs tabular-nums text-fg-faint">{rank}</span> : null}
      <SeverityPill severity={r.severity} className="w-20 shrink-0" />
      {gateMark}
      <Link to={`/reports/${r.id}`} title={name} className="min-w-0 flex-1 line-clamp-2 wrap-break-word text-sm font-medium text-fg hover:underline max-sm:order-last max-sm:basis-full sm:line-clamp-1">
        {name}
        {spread && (
          <span className="ml-1.5 whitespace-nowrap font-normal text-fg-muted" data-testid="reports-fix-first-spread">
            · {spread}
          </span>
        )}
      </Link>
      <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-fg-muted">
        {reach} · <RelativeTime value={r.created_at} />
      </span>
    </span>
  )
}

export function FixFirstQueue({ scope, narrative, beside = false }: { scope: 'project' | 'enumeration'; narrative?: ReactNode; /** Under the side panel, not above the list. */ beside?: boolean }) {
  const { data, loading } = usePageData<{ reports: ReportRow[]; total: number }>(OPEN_PATH, { deps: [scope], scope })
  const [nextOpen, setNextOpen] = useState(false)
  const roomy = useMediaQuery('(min-width: 640px)', true)
  const nextId = useId()
  // Its place while it loads, so the list under it does not move.
  if (loading) return <Card><Skeleton className={beside ? 'h-24 w-full' : 'h-8 w-full'} /></Card>
  const reports = data?.reports ?? []
  const top = fixFirstGroups(reports)
  // Nothing open to fix first: the area line still says where bugs come from, as a line, not a card.
  if (top.length === 0) return narrative && !beside ? <div className="px-1">{narrative}</div> : null
  const onTheWay = reports.filter((r) => r.status === 'fixing').length
  const [first, ...rest] = top
  // Under the panel and on a phone the area line opens with the next bugs: the list comes first.
  const inlineNarrative = Boolean(narrative) && ((!beside && roomy) || rest.length === 0)
  const onTheWayText = onTheWay > 0 ? `${onTheWay} already ${pluralize(onTheWay, 'has', 'have')} a fix on the way` : null

  return (
    <Card data-testid="reports-fix-first">
      <section aria-label="Fix first" id="reports-fix-first">
        <div className={beside ? 'flex min-w-0 flex-col gap-1.5' : 'flex flex-wrap items-center gap-x-3 gap-y-1'}>
          <h3 className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold text-fg">
            {beside ? null : <IconAlertTriangle size={14} className="text-fg-muted" />}
            Fix first
            <InfoHint content={WHY} />
          </h3>
          <FixFirstItem group={first!} rank={1} stacked={beside} />
          {beside ? null : (
            <Btn kind="open" size="sm" variant="primary" to={`/reports/${first!.lead.id}`} className="shrink-0" data-testid="reports-open-worst">
              Open the worst
            </Btn>
          )}
        </div>
        {rest.length > 0 || onTheWayText || inlineNarrative ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-4">
            {rest.length > 0 ? (
              <button
                type="button"
                aria-expanded={nextOpen}
                aria-controls={nextId}
                onClick={() => setNextOpen((v) => !v)}
                className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-sm text-xs font-medium text-fg-secondary hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-10"
                data-testid="reports-fix-first-more"
              >
                <span aria-hidden="true" className={`inline-block motion-safe:transition-transform ${nextOpen ? 'rotate-90' : ''}`}>▸</span>
                Then {rest.length} more{onTheWayText ? ` · ${onTheWayText}` : ''}
              </button>
            ) : onTheWayText ? (
              <span className="inline-flex min-h-8 shrink-0 items-center text-xs text-fg-secondary">{onTheWayText}</span>
            ) : null}
            {inlineNarrative ? <div className="min-w-0 flex-1">{narrative}</div> : null}
          </div>
        ) : null}
        {rest.length > 0 ? (
          <div id={nextId} hidden={!nextOpen}>
            <ol className="divide-y divide-edge-subtle pb-1" data-testid="reports-fix-first-next">
              {rest.map((g, i) => (
                <li key={g.lead.id} className="flex py-1.5">
                  <FixFirstItem group={g} rank={i + 2} stacked={beside} />
                </li>
              ))}
            </ol>
            {nextOpen && !inlineNarrative ? narrative : null}
          </div>
        ) : null}
      </section>
    </Card>
  )
}
