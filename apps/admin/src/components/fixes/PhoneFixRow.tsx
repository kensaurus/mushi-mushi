/**
 * FILE: apps/admin/src/components/fixes/PhoneFixRow.tsx
 * PURPOSE: One bug in the fix queue on a phone: its app (in the list of all apps), its state and age, its
 *          title, what happened. The whole row is one target that opens the bug, where the steps stand at the
 *          foot (BugStateBar).
 */

import { Link } from 'react-router-dom'
import { TitleWithId } from '../TitleWithId'
import { IconChevronRight } from '../icons'
import { agoWords, shortAge } from '../reports/types'
import { bugTitle } from '../../lib/plainTitle'
import { queueRowLabel, type FixQueueRow } from '../../lib/fixQueue'
import { BugStateBadge } from './BugStateBadge'
import { FixRowLine } from './FixRowLine'
import { FixWayMark } from './FixWay'

export function PhoneFixRow({ row, app, to, onOpen }: { row: Omit<FixQueueRow, 'attempt'>; app?: string; to: string; onOpen: () => void }) {
  const state = row.bug_state
  return (
    <li className="relative border-b border-rule-subtle px-4 py-3 active:bg-surface-overlay" data-testid="fixes-queue-row" data-state={state.state}>
      <div className="flex items-center gap-2">
        {app ? <span className="min-w-0 truncate text-sm font-semibold text-fg" data-testid="fixes-queue-app">{app}</span> : null}
        <BugStateBadge state={state.state} label={queueRowLabel(state)} className="shrink-0 whitespace-nowrap font-semibold" />
        <span className="ml-auto flex shrink-0"><FixWayMark row={row} /></span>
        {row.at ? <time dateTime={row.at} aria-label={agoWords(row.at)} className="shrink-0 whitespace-nowrap text-sm tabular-nums text-fg-muted">{shortAge(row.at)}</time> : null}
        <IconChevronRight size={14} className="shrink-0 text-fg-muted" />
      </div>
      <Link to={to} onClick={onOpen} className="mt-1 line-clamp-2 text-base font-medium text-fg after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-brand/60 focus-visible:after:ring-inset">
        {row.title ? <TitleWithId text={bugTitle(row.title, Number.POSITIVE_INFINITY)} /> : 'Untitled bug'}
      </Link>
      <div className="mt-0.5 [&>p]:line-clamp-2 [&>p]:whitespace-normal"><FixRowLine state={state} repeats={row.repeats} combined={row.combined} /></div>
    </li>
  )
}
