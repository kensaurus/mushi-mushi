/**
 * FILE: apps/admin/src/components/reports/ReportRowCard.tsx
 * PURPOSE: One bug on a phone: its severity as a colour with a shape down the left edge, the title, then one
 *          line with where it is and its age. A tap opens the report; the menu holds the rest. The checkbox and
 *          the menu are 44 px targets.
 */

import { memo } from 'react'
import { Link } from 'react-router-dom'
import { VitalText } from '../signal/VitalText'
import { reportDetailPath, reportPermalink } from '../../lib/reportUrl'
import { useActiveProjectId } from '../ProjectSwitcher'
import { rowTitle } from './BugPanel'
import { AgeBar } from '../bug/AgeBar'
import { BugStateWord } from '../bug/BugState'
import { SeverityCell } from '../bug/SeverityCell'
import { ReportRowMoreMenu } from './ReportRowMoreMenu'
import { RowNote, titleHover, type ReportRowProps } from './ReportRowView'
import { agoWords, briefAge } from './types'

function ReportRowCardInner({ row, isSelected, isVariant = false, similar, onToggleSelect, onOpen, onCopyLink, href, onDismiss, onPreview }: ReportRowProps) {
  const activeProjectId = useActiveProjectId()
  return (
    <li
      className="bug-row flex min-h-20 min-w-0 cursor-pointer items-stretch"
      data-severity={row.severity ?? undefined}
      data-testid={`report-card-${row.id}`}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button, input, a, label')) return
        onOpen()
      }}
    >
      <SeverityCell row={row} checked={isSelected} onToggle={onToggleSelect} className="sev-stack w-11 shrink-0 justify-center [&>[data-word]]:sr-only" />
      <div className="min-w-0 flex-1 py-2 pl-3">
        <Link to={href ?? reportDetailPath(row.id, activeProjectId)} data-report-link={row.id} className="bug-row-title line-clamp-2 text-sm leading-5 text-fg" title={titleHover(row)}>
          <VitalText text={rowTitle(row)} />
        </Link>
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <BugStateWord row={row} />
          <RowNote row={row} isVariant={isVariant} />
          <time dateTime={row.created_at} aria-label={agoWords(row.created_at)} className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold whitespace-nowrap tabular-nums text-fg">
            {briefAge(row.created_at)}
            <AgeBar at={row.created_at} />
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
