/**
 * FILE: apps/admin/src/components/fixes/PhoneFixRow.tsx
 * PURPOSE: One bug in the fix queue on a phone: where it is (picture and word) and its age, its app (in the list
 *          of all apps), its title. The whole row is one target that opens the bug, where the words and the steps
 *          stand (BugStateBar).
 */

import { Link } from 'react-router-dom'
import { TitleWithId } from '../TitleWithId'
import { AgeBar } from '../bug/AgeBar'
import { agoWords, briefAge } from '../reports/types'
import { bugTitle } from '../../lib/plainTitle'
import type { FixQueueRow } from '../../lib/fixQueue'
import { FixRowLine } from './FixRowLine'
import { QueueState } from './QueueState'

export function PhoneFixRow({ row, app, to, onOpen }: { row: Omit<FixQueueRow, 'attempt'>; app?: string; to: string; onOpen: () => void }) {
  const state = row.bug_state
  return (
    <li className="relative border-b border-rule-subtle px-4 py-2.5 active:bg-ground-sage" data-testid="fixes-queue-row" data-state={state.state}>
      <div className="flex items-center gap-2">
        <QueueState row={row} className="min-w-0" />
        {row.at ? (
          <time dateTime={row.at} aria-label={agoWords(row.at)} className="ml-auto flex shrink-0 items-center gap-1.5 text-sm font-semibold whitespace-nowrap tabular-nums text-fg">
            {briefAge(row.at)}<AgeBar at={row.at} />
          </time>
        ) : null}
      </div>
      {app ? <span className="mt-1 block truncate text-sm font-semibold text-fg-secondary" data-testid="fixes-queue-app">{app}</span> : null}
      <Link to={to} onClick={onOpen} className="mt-0.5 line-clamp-2 text-base leading-snug font-semibold text-fg after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-brand/60 focus-visible:after:ring-inset">
        {row.title ? <TitleWithId text={bugTitle(row.title, Number.POSITIVE_INFINITY)} /> : 'Untitled bug'}
      </Link>
      {/* What it waits for; a shipped fix waits for nothing, and its word says it. */}
      {state.state === 'live' || state.state === 'merged' ? null : <div className="mt-0.5 [&>p]:line-clamp-1 [&>p]:whitespace-normal"><FixRowLine state={state} repeats={row.repeats} combined={row.combined} /></div>}
    </li>
  )
}
