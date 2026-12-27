/**
 * FILE: apps/admin/src/components/reports/ReportRowView.tsx
 * PURPOSE: One bug on one line (ADR 0147): how bad, what, how it broke, how old. Nothing stands in front
 *          of the title but the checkbox and the severity, so every title starts at the same place.
 *          What used to be chips here (source, evidence, page, reach) and the next step are in the bug
 *          panel beside the list; the row keeps one quiet menu.
 *
 *          The title is a link to the report. Beside the panel a plain mouse click shows the bug there
 *          instead; Enter, a modified click and the middle button still follow the link.
 */

import { memo, useCallback, type KeyboardEvent, type MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { Badge } from '../ui'
import { StatusPill } from '../signal/StatusMark'
import { VitalText } from '../signal/VitalText'
import { useRowFlash } from '../../lib/useRowFlash'
import { reportDetailPath, reportPermalink } from '../../lib/reportUrl'
import { trackerIdLast, consoleDate } from '../../lib/format'
import { statusLabel } from '../../lib/tokens'
import { useActiveProjectId } from '../ProjectSwitcher'
import { BreadcrumbPeek } from './BreadcrumbPeek'
import { rowTitle } from './BugPanel'
import { BreakdownWords } from './ReportRowSummaryMeta'
import { RowSeverity } from './ReportMetricCells'
import { BugWayMark, wayHeldInWords, wayInWords } from '../signal/BugWay'
import { wayOfBug } from '../../lib/bugState'
import { ReportRowMoreMenu } from './ReportRowMoreMenu'
import { reportRunStatus } from './reportRunStatus'
import { REPORTS_CELL, REPORTS_TABLE_COL, WORDS_WHEN_WIDE } from './reportsTableLayout'
import { agoWords, briefAge, hasUnseenReporterReply, shortAge, type ReportRow } from './types'

export interface ReportRowProps {
  row: ReportRow
  isSelected: boolean
  /** The status column, where the active tab does not already say it. */
  showStatus: boolean
  /** The "How it broke" cell, as the table's column. */
  showBroke: boolean
  /** A sibling drawn under its opened group. */
  isVariant?: boolean
  /** On the row that stands for a group: its menu item, "Show 2 similar". */
  similar?: { label: string; onToggle: () => void }
  /** Absent for a viewer. */
  onToggleSelect?: () => void
  onOpen: () => void
  onCopyLink: () => void
  /** Where the title goes; the page adds the list's filters. Default: the bug's own address. */
  href?: string
  onDismiss?: () => void
  /** No side panel on this width: the menu offers the quick view. */
  onPreview?: () => void
}

interface Props extends ReportRowProps {
  index: number
  /** Shown in the side panel. */
  isCurrent: boolean
  /** The keyboard is here, on a width with no panel. */
  isCursor: boolean
  /** Shows the bug in the side panel; absent where there is none, and a click opens the report. */
  onSelect?: () => void
  onFocus: () => void
}

/** The row's one mark beside the severity: what changed since you last looked. */
export function RowNote({ row, isVariant = false, statusShown = false }: { row: ReportRow; isVariant?: boolean; /** The row has a status column, which already says Reopened. */ statusShown?: boolean }) {
  if (hasUnseenReporterReply(row)) return <Badge tone="accent" dot className="shrink-0" title="The reporter replied. Open the report to read it.">New reply</Badge>
  if (row.status === 'reopened' && !statusShown) return <StatusPill status="failed" label="Reopened" />
  if (isVariant) return <span className="shrink-0 whitespace-nowrap text-xs text-fg-muted">same bug</span>
  return null
}

/** Screen readers hear the technical summary too, when it says more than the title. */
export function titleHover(row: ReportRow): string {
  const title = row.title ?? row.summary ?? row.description ?? ''
  const more = row.title && row.summary && row.title !== row.summary ? trackerIdLast(row.summary) : null
  return [title, more].filter(Boolean).join(' — ')
}

const flashTone = (s: ReportRow['status']) => {
  switch (s) {
    case 'fixed':
      return 'var(--color-ok)'
    case 'fixing':
    case 'classified':
    case 'queued':
    case 'grouped':
      return 'var(--color-info)'
    case 'dismissed':
      return 'var(--color-fg-muted)'
    default:
      return 'var(--color-brand)'
  }
}

function ReportRowViewInner({ row, index, isSelected, isCurrent, isCursor, showStatus, showBroke, isVariant = false, similar, onToggleSelect, onSelect, onFocus, onOpen, onCopyLink, href, onDismiss, onPreview }: Props) {
  const activeProjectId = useActiveProjectId()
  // A row whose status changes under you washes once in the new status' tone.
  const flash = useRowFlash({ rowKey: row.id, value: row.status, toneFor: useCallback(flashTone, []) })

  const onTitleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    // detail 0 is a screen reader's or a script's press: it follows the link.
    if (!onSelect || e.detail === 0 || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    onSelect()
  }
  // Enter opens the bug. The click a browser makes from it looks like a mouse's in Firefox (detail 1).
  const onTitleKey = (e: KeyboardEvent<HTMLAnchorElement>) => {
    if (!onSelect || e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    onOpen()
  }
  const way = wayOfBug(row.bug_state, row.status)
  const edge = isCurrent ? 'border-l-2 border-l-accent' : 'border-l-2 border-l-transparent forced-colors:border-l-[Canvas]'
  const ground = isCurrent ? 'bg-accent-muted' : 'hover:bg-surface-overlay/60'

  return (
    <tr
      data-row-index={index}
      data-tour-id={index === 0 ? 'reports-row' : undefined}
      aria-current={isCurrent || undefined}
      style={flash.style}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button, input, a, label')) return
        ;(onSelect ?? onOpen)()
      }}
      // Beside the panel only a click moves the selection; a passing mouse must not change it.
      onMouseEnter={onSelect ? undefined : onFocus}
      onAnimationEnd={flash.onAnimationEnd}
      className={`group relative cursor-pointer ${ground} ${isCursor ? 'outline outline-1 -outline-offset-1 outline-accent/50' : ''} ${flash.className}`}
    >
      <td className={`${REPORTS_CELL} ${edge} pl-2.5`}>
        {/* A 26 px target around the 14 px box, the row's height unchanged (2.5.8). */}
        {onToggleSelect ? (
          <label className="-m-1.5 inline-flex cursor-pointer p-1.5 align-middle">
            <input type="checkbox" checked={isSelected} onChange={onToggleSelect} aria-label={isSelected ? 'Deselect report' : 'Select report'} className="h-3.5 w-3.5 accent-brand" />
          </label>
        ) : null}
      </td>
      <td className={`${REPORTS_CELL} ${WORDS_WHEN_WIDE} overflow-hidden`}>
        <RowSeverity row={row} />
      </td>
      <td className={REPORTS_CELL}>
        <div className="flex min-w-0 items-center gap-3">
          <BreadcrumbPeek breadcrumbs={row.breadcrumbs} tags={row.tags} sentryRelease={row.sentry_release} sentryEnvironment={row.sentry_environment}>
            <Link
              to={href ?? reportDetailPath(row.id, activeProjectId)}
              data-report-link={row.id}
              onClick={onTitleClick}
              onKeyDown={onTitleKey}
              onFocus={onFocus}
              title={titleHover(row)}
              className="min-w-0 truncate rounded-xs text-sm leading-5.5 font-medium text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
              data-testid="report-row-title"
            >
              <VitalText text={rowTitle(row)} />
            </Link>
          </BreadcrumbPeek>
          <RowNote row={row} isVariant={isVariant} statusShown={showStatus} />
        </div>
      </td>
      {showBroke ? (
        <td className={`${REPORTS_CELL} pl-3 ${showStatus ? REPORTS_TABLE_COL.brokeBesideStatus : REPORTS_TABLE_COL.broke}`}>
          <BreakdownWords row={row} />
        </td>
      ) : null}
      {showStatus ? (
        <td className={`${REPORTS_CELL} overflow-hidden`}>
          <StatusPill status={reportRunStatus(row.status)} label={statusLabel(row.status)} strike={false} className="text-sm! font-medium!" />
        </td>
      ) : null}
      <td className={`${REPORTS_CELL} pl-3`}>
        {way ? <BugWayMark {...way} label={[wayInWords(way.step), wayHeldInWords(way)].filter(Boolean).join('. ')} className="align-middle" /> : null}
      </td>
      <td className={`${REPORTS_CELL} text-right`}>
        <time dateTime={row.created_at} title={consoleDate(row.created_at, { time: true })} aria-label={agoWords(row.created_at)} className="text-sm whitespace-nowrap tabular-nums text-fg-muted">
          <span className="@max-2xl:hidden">{shortAge(row.created_at)}</span>
          <span className="hidden @max-2xl:inline">{briefAge(row.created_at)}</span>
        </time>
      </td>
      <td className={`${REPORTS_CELL} pl-0! pr-1 text-right`}>
        {/* Shown on hover, keyboard focus and the row in the panel; always on touch. */}
        <span className={`${isCurrent ? '' : 'row-kebab-reveal'} -my-1 inline-flex align-middle`}>
          <ReportRowMoreMenu newTabHref={reportPermalink(row.id, activeProjectId)} onCopyLink={onCopyLink} onDismiss={onDismiss} onPreview={onPreview} similar={similar} />
        </span>
      </td>
    </tr>
  )
}

export const ReportRowView = memo(ReportRowViewInner)
