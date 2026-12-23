/**
 * FILE: apps/admin/src/components/reports/ReportRowCard.tsx
 * PURPOSE: One bug on a phone: the title, then one line with its severity, how it broke and its age. A
 *          tap opens the report; the menu holds the rest. The checkbox and the menu are 44 px targets.
 */

import { memo } from 'react'
import { Link } from 'react-router-dom'
import { VitalText } from '../signal/VitalText'
import { StatusPill } from '../signal/StatusMark'
import { reportDetailPath, reportPermalink } from '../../lib/reportUrl'
import { statusLabel } from '../../lib/tokens'
import { useActiveProjectId } from '../ProjectSwitcher'
import { rowTitle } from './BugPanel'
import { BreakdownWords } from './ReportRowSummaryMeta'
import { RowSeverity } from './ReportMetricCells'
import { ReportRowMoreMenu } from './ReportRowMoreMenu'
import { RowNote, titleHover, type ReportRowProps } from './ReportRowView'
import { reportRunStatus } from './reportRunStatus'
import { agoWords, shortAge } from './types'

function ReportRowCardInner({ row, isSelected, showStatus, isVariant = false, similar, onToggleSelect, onOpen, onCopyLink, href, onDismiss, onPreview }: ReportRowProps) {
  const activeProjectId = useActiveProjectId()
  return (
    <li
      className="flex min-w-0 cursor-pointer items-start hover:bg-surface-overlay/60"
      data-testid={`report-card-${row.id}`}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button, input, a, label')) return
        onOpen()
      }}
    >
      {onToggleSelect ? (
        <label className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
          <input type="checkbox" checked={isSelected} onChange={onToggleSelect} aria-label={isSelected ? 'Deselect report' : 'Select report'} className="h-4 w-4 accent-brand" />
        </label>
      ) : <span className="w-4 shrink-0" />}
      <div className="min-w-0 flex-1 py-2.5">
        <Link to={href ?? reportDetailPath(row.id, activeProjectId)} data-report-link={row.id} className="line-clamp-2 text-sm font-medium text-fg" title={titleHover(row)}>
          <VitalText text={rowTitle(row)} />
        </Link>
        <div className="mt-0.5 flex min-w-0 items-center gap-x-3">
          <span className="shrink-0"><RowSeverity row={row} /></span>
          <span className="min-w-0 truncate"><BreakdownWords row={row} /></span>
          {showStatus ? <StatusPill status={reportRunStatus(row.status)} label={statusLabel(row.status)} strike={false} /> : null}
          <RowNote row={row} isVariant={isVariant} />
          <time dateTime={row.created_at} aria-label={agoWords(row.created_at)} className="ml-auto shrink-0 text-sm whitespace-nowrap tabular-nums text-fg-muted">
            {shortAge(row.created_at)}
          </time>
        </div>
      </div>
      <span className="inline-flex size-11 shrink-0 items-center justify-center">
        <ReportRowMoreMenu newTabHref={reportPermalink(row.id, activeProjectId)} onCopyLink={onCopyLink} onDismiss={onDismiss} onPreview={onPreview} similar={similar} />
      </span>
    </li>
  )
}

export const ReportRowCard = memo(ReportRowCardInner)
