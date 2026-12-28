/**
 * FILE: apps/admin/src/components/fixes/AllAppsRows.tsx
 * PURPOSE: One part of the list over all apps on a phone (lib/allAppsNeedYou): its heading, its bugs with
 *          their app's name, and where the rest is. A tap on a bug that needs you starts the run through all
 *          of them, from app to app.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { runOf, type AllAppsNeedYou, type AllAppsRow } from '../../lib/allAppsNeedYou'
import { showAllLabel } from '../../lib/fixQueue'
import { startRun } from '../../lib/needsYouRun'
import { reportDetailPath } from '../../lib/reportUrl'
import { Btn } from '../ui'
import { FixGroup, type FixGroupTone } from './FixGroup'
import { PhoneFixRow } from './PhoneFixRow'

const MORE = 'inline-flex min-h-11 w-full items-center px-4 text-sm font-medium text-link underline underline-offset-2'

export function AllAppsRows({ tone = 'plain', title, words, rows, count, orMore = false, first, moreAt, inRun = false, empty, testId }: {
  tone?: FixGroupTone
  title: string
  /** After the number, in the heading. */
  words: string
  rows: readonly AllAppsRow[]
  count: number
  /** There are more than `count`, and nobody counted them. */
  orMore?: boolean
  /** Rows shown before the rest is asked for. */
  first?: number
  /** Where the rest stands; without it the list opens in place. */
  moreAt?: string
  /** These wait for a decision: they come one after the other. */
  inRun?: boolean
  empty?: string
  testId: string
}) {
  const [open, setOpen] = useState(false)
  if (count === 0 && !empty) return null
  // What needs you stands by urgency, the rest by day.
  const rest = inRun && rows.length < count ? `Show the first ${rows.length} of ${count}` : showAllLabel(rows.length, count)
  const shown = first !== undefined && !open ? rows.slice(0, first) : rows
  return (
    <FixGroup tone={tone} title={title} count={count === 0 ? null : orMore ? `${count}+` : count} words={count === 0 ? empty! : words} data-testid={testId}>
      <ul aria-label={title}>
        {shown.map((row) => (
          <PhoneFixRow
            key={row.report_id}
            row={row}
            app={row.project_name ?? 'An app without a name'}
            to={reportDetailPath(row.report_id, row.project_id, { from: 'fixes' })}
            // Every one that waits, not only the rows on this screen.
            onOpen={() => startRun(inRun ? runOf(rows) : [])}
          />
        ))}
      </ul>
      {shown.length < rows.length ? (
        moreAt ? <Link to={moreAt} className={MORE}>{rest}</Link>
          : <button type="button" onClick={() => setOpen(true)} className={MORE}>{rest}</button>
      ) : rows.length < count ? (
        <p className="px-4 py-3 text-sm text-fg-secondary">Showing {rows.length} of {count}.{inRun ? ' The rest comes up as you decide.' : ''}</p>
      ) : null}
    </FixGroup>
  )
}

/** The bugs of apps where this person may only look. */
export const LOOK_ONLY = 'For an owner or member to decide'
export const LOOK_ONLY_WORDS = 'for an owner or member to decide'

/** Never a plain "nothing" over a list that could not be read whole. */
export const nothingWaits = (data: AllAppsNeedYou) => (data.incomplete ? 'No bug in the part that could be read.' : 'No bug needs you right now.')

/** The list is there, but not every app could be read. */
export function AllAppsIncomplete({ data, onRetry }: { data: AllAppsNeedYou; onRetry: () => void }) {
  return data.incomplete ? (
    <div role="status" className="notice flex items-center gap-3 text-sm" data-tone="warn" data-testid="all-apps-incomplete">
      <p className="min-w-0 flex-1 text-pretty text-fg">Not everything could be read, so bugs can be missing here.</p>
      <Btn kind="open" glyph="none" size="sm" variant="ghost" className="min-h-11" onClick={onRetry}>Try again</Btn>
    </div>
  ) : null
}
