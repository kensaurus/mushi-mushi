/**
 * FILE: apps/admin/src/components/reports/FixFirstQueue.tsx
 * PURPOSE: The open bug to fix first (lib/fixFirst): severity, why it leads, how many people it reached
 *          and how long ago. The next four sit behind "Then N more", and the "most reported area" line
 *          closes it. The list keeps the order the person chose.
 *
 *          It is one line at the foot of the list, at every width, so it never pushes the first bug down;
 *          the rest opens above it.
 *
 * Data: GET /v1/admin/reports?status=open (the newest 200 open reports).
 */

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { InfoHint, RelativeTime, SeverityPill, Skeleton } from '../ui'
import { usePageData } from '../../lib/usePageData'
import { usePhone } from '../../lib/phone'
import { fixFirstGroups, fixGateReason, machineFindingLabel, peopleHit, type FixFirstGroup } from '../../lib/fixFirst'
import { pluralize, reportHeadline } from '../../lib/format'
import type { ReportRow } from './types'
import { Sign } from '../signal/Sign'

const OPEN_PATH = '/v1/admin/reports?status=open&sort=created_at&dir=desc&limit=200'

function title(r: ReportRow): string {
  return reportHeadline((r.title ?? r.summary ?? r.description ?? '').trim()) || 'Untitled report'
}

type Group = FixFirstGroup<ReportRow>

// ADR 0139 §5: the order is the breakdown's gate, then people reached; severity is shown for reference.
const WHY = "Bugs people ran into come first: numbers that don't agree, then lost or doubled money or data, then the rest by how many people they reached. Severity is shown beside each and only breaks ties. What a check found comes after them. A first read that is not checked yet does not move a bug up."

/** One bug to fix first, on one line: severity, why it leads, the title, its reach and age. */
function FixFirstItem({ group: { lead: r, members, apps }, rank, to }: { group: Group; rank: number; to: string }) {
  const people = members.reduce((n, m) => n + peopleHit(m), 0)
  // A check or a guess reached nobody: "4 people" on a code-audit finding was false (live walk 2026-12-01).
  const reach = machineFindingLabel(r) ?? `${people} ${pluralize(people, 'person', 'people')}`
  // The same bug in several apps (or filed several times) is one row.
  const spread = apps > 1 ? `${apps} apps` : members.length > 1 ? `${members.length} reports` : null
  const name = title(r)
  // Why it sits above the rest (ADR 0139 §5): a mark and words, never colour alone.
  const gate = fixGateReason(r)
  return (
    <span className="flex min-w-0 flex-1 items-center gap-x-2.5" data-testid={`reports-fix-first-${r.id}`}>
      {rank > 1 ? <SeverityPill severity={r.severity} className="w-20 shrink-0" /> : null}
      <Link to={to} title={name} className="min-w-0 truncate text-sm font-medium text-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60" data-testid={rank === 1 ? 'reports-open-worst' : undefined}>
        {name}
        {spread ? <span className="ml-1.5 font-normal text-fg-muted" data-testid="reports-fix-first-spread">· {spread}</span> : null}
      </Link>
      {gate ? (
        <span className="shrink-0 whitespace-nowrap text-2xs font-semibold text-danger @max-lg:hidden" data-testid="reports-fix-first-gate">
          <Sign char="◆" />{' '}
          {gate}
        </span>
      ) : null}
      {rank > 1 ? (
        <span className="ml-auto shrink-0 whitespace-nowrap text-2xs tabular-nums text-fg-muted @max-lg:hidden">
          {reach} · <RelativeTime value={r.created_at} />
        </span>
      ) : null}
    </span>
  )
}

export function FixFirstQueue({ scope, narrative, hrefOf }: { scope: 'project' | 'enumeration'; narrative?: ReactNode; /** A bug's address with the list's filters in it. */ hrefOf: (row: ReportRow) => string }) {
  const phone = usePhone()
  const { data, loading } = usePageData<{ reports: ReportRow[]; total: number }>(OPEN_PATH, { deps: [scope], scope })
  const [nextOpen, setNextOpen] = useState(false)
  const nextId = useId()
  const boxRef = useRef<HTMLElement | null>(null)
  const moreRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (!nextOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // The page asks whether something took this key before it closes the bug.
      e.preventDefault()
      if (boxRef.current?.contains(document.activeElement)) moreRef.current?.focus()
      setNextOpen(false)
    }
    const onPress = (e: Event) => {
      if (!boxRef.current?.contains(e.target as Node)) setNextOpen(false)
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPress, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPress, true)
    }
  }, [nextOpen])
  const line = '@container relative shrink-0 border-t-2 border-fg bg-ground-sage pb-[var(--safe-bottom)]'
  // Its place while it loads, so the list above it does not move.
  if (loading) return <div className={line}><div className="flex h-8 items-center px-3"><Skeleton className="h-3 w-2/3" /></div></div>
  const reports = data?.reports ?? []
  const top = fixFirstGroups(reports)
  // Nothing open to fix first: the area line still says where bugs come from.
  if (top.length === 0) return narrative ? <div className={`${line} px-4 py-1.5 empty:hidden`}>{narrative}</div> : null
  const onTheWay = reports.filter((r) => r.status === 'fixing').length
  const [first, ...rest] = top
  const onTheWayText = onTheWay > 0 ? `${onTheWay} already ${pluralize(onTheWay, 'has', 'have')} a fix on the way` : null
  const hasMore = rest.length > 0 || Boolean(narrative)

  return (
    <section ref={boxRef} aria-label="Fix first" id="reports-fix-first" className={line} data-pane-foot="" data-launcher-clear={phone ? 'bar' : undefined} data-testid="reports-fix-first">
      {hasMore ? (
        // Opens upward, over the end of the list, so the line itself stays where the hand is.
        <div id={nextId} hidden={!nextOpen} className="absolute inset-x-0 bottom-full z-20 max-h-72 overflow-y-auto border-t border-edge bg-surface-raised px-4 py-2 shadow-raised">
          <ol className="divide-y divide-rule-subtle" data-testid="reports-fix-first-next">
            {rest.map((g, i) => (
              <li key={g.lead.id} className="flex min-h-9 items-center">
                <FixFirstItem group={g} rank={i + 2} to={hrefOf(g.lead)} />
              </li>
            ))}
          </ol>
          {onTheWayText ? <p className="py-1 text-2xs text-fg-muted">{onTheWayText}</p> : null}
          {nextOpen ? narrative : null}
        </div>
      ) : null}
      <div className="flex min-h-8 min-w-0 items-center gap-x-3 px-3 phone:min-h-11">
        <h3 className="inline-flex shrink-0 items-center gap-1.5 font-ground text-base font-bold text-fg">
          Fix first
          <InfoHint content={WHY} />
        </h3>
        <FixFirstItem group={first!} rank={1} to={hrefOf(first!.lead)} />
        {hasMore ? (
          <button
            ref={moreRef}
            type="button"
            aria-expanded={nextOpen}
            aria-controls={nextId}
            onClick={() => setNextOpen((v) => !v)}
            className="ml-auto inline-flex min-h-8 shrink-0 items-center gap-1 rounded-sm text-2xs font-medium text-fg-secondary hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-10"
            data-testid="reports-fix-first-more"
          >
            {rest.length > 0 ? `then ${rest.length} more` : 'more'}
            <span aria-hidden="true" className={`inline-block motion-safe:transition-transform ${nextOpen ? 'rotate-90' : '-rotate-90'}`}>▸</span>
          </button>
        ) : null}
      </div>
    </section>
  )
}
