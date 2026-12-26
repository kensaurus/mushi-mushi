/**
 * FILE: apps/admin/src/components/split/PaneList.tsx
 * PURPOSE: A list beside a pane: one line per row (its state, its title, its age), split by hairlines,
 *          under a heading that stays while its rows scroll. A click shows the row in the pane; the title
 *          is a link, so it opens in a new tab like any other. For the lists whose rows are not a table.
 */

import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { Link, type To } from 'react-router-dom'
import { consoleDate } from '../../lib/format'
import { IconChevronDown } from '../icons'
import { agoWords, shortAge } from '../reports/types'

export function PaneGroup({ title, count, after, open = true, onToggle, children, 'data-testid': testId }: {
  title: string
  /** "20+" where the rest was not counted. */
  count: number | string
  after?: ReactNode
  /** With `onToggle`, the heading folds its rows away. */
  open?: boolean
  onToggle?: () => void
  children: ReactNode
  'data-testid'?: string
}) {
  const words = (
    <>
      {title}
      <span className="font-normal tabular-nums text-fg-muted">{count}</span>
    </>
  )
  return (
    <section aria-label={title} data-testid={testId}>
      <h3 className="sticky top-0 z-10 flex h-9 items-center gap-2 border-b border-rule-subtle bg-surface-raised px-4 text-sm font-semibold text-fg">
        {onToggle ? (
          <button type="button" aria-expanded={open} onClick={onToggle} className="tap -ml-1 inline-flex min-h-8 items-center gap-2 rounded-xs px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">
            <IconChevronDown size={12} className={`text-fg-muted motion-safe:transition-transform ${open ? '' : '-rotate-90'}`} />
            {words}
          </button>
        ) : words}
        {after}
      </h3>
      {open ? children : null}
    </section>
  )
}

export function PaneRow({ id, current, lead, mark, title, fullTitle, note, way, to, at, end, onPick, 'data-testid': testId, dataState }: {
  id: string
  current: boolean
  /** Before the state: a box to tick. Every row of the list passes it, empty or not, so titles line up. */
  lead?: ReactNode
  /** The state, drawn and named. */
  mark: ReactNode
  title: ReactNode
  fullTitle?: string
  /** A few words that stay beside a cut title: a second state, a count. */
  note?: ReactNode
  /** How far it is on its way, drawn small before the age (signal/BugWay BugWayMark). Every row of the list passes it. */
  way?: ReactNode
  /** Where the row itself lives: this list with the row in the pane. */
  to: To
  /** Its age, at the right edge; `end` puts something else there. */
  at?: string | null
  end?: ReactNode
  onPick: () => void
  'data-testid'?: string
  dataState?: string
}) {
  const plain = (e: MouseEvent | KeyboardEvent) => !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
  return (
    <li
      aria-current={current || undefined}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a, button, input, label') || window.getSelection?.()?.toString()) return
        onPick()
      }}
      // mushi-mushi-allowlist: the state column fits "Resolved in Sentry", so every title starts at the same x
      className={`grid min-h-10 cursor-pointer items-center gap-x-3 border-b border-l-2 border-b-rule-subtle pr-4 pl-3.5 ${way !== undefined ? 'grid-cols-[9.5rem_minmax(0,1fr)_3rem_4rem]' : lead === undefined ? 'grid-cols-[9.5rem_minmax(0,1fr)_auto]' : 'grid-cols-[1rem_9.5rem_minmax(0,1fr)_auto]'} ${current ? 'border-l-accent bg-accent-muted' : 'border-l-transparent forced-colors:border-l-[Canvas] hover:bg-surface-overlay/60'}`}
      data-pane-row={id}
      data-testid={testId}
      data-state={dataState}
    >
      {lead === undefined ? null : <span className="flex items-center">{lead}</span>}
      <span className="min-w-0 truncate">{mark}</span>
      <span className="flex min-w-0 items-center gap-x-2">
        <Link
          to={to}
          replace
          title={fullTitle}
          onClick={(e) => {
            if (e.button !== 0 || !plain(e)) return
            e.preventDefault()
            onPick()
          }}
          className="min-w-0 truncate rounded-xs text-sm font-medium text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
        >
          {title}
        </Link>
        {note ? <span className="shrink-0 text-sm text-fg-secondary">{note}</span> : null}
      </span>
      {way === undefined ? null : <span className="flex items-center">{way}</span>}
      {end !== undefined ? <span className="text-sm whitespace-nowrap tabular-nums text-fg-muted">{end}</span> : at ? (
        <time dateTime={at} title={consoleDate(at, { time: true })} aria-label={agoWords(at)} className={`text-sm whitespace-nowrap tabular-nums text-fg-muted ${way === undefined ? '' : 'text-right'}`}>
          {shortAge(at)}
        </time>
      ) : <span />}
    </li>
  )
}
