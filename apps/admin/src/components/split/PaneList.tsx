/**
 * FILE: apps/admin/src/components/split/PaneList.tsx
 * PURPOSE: A list beside a pane: one line per row (its state, its title, its age), split by hairlines,
 *          under a heading that stays while its rows scroll. A click shows the row in the pane; the title
 *          is a link, so it opens in a new tab like any other. For the lists whose rows are not a table.
 */

import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { Link, type To } from 'react-router-dom'
import { consoleDate } from '../../lib/format'
import { AgeBar } from '../bug/AgeBar'
import { IconChevronDown } from '../icons'
import { agoWords, briefAge, shortAge } from '../reports/types'

export function PaneGroup({ title, count, after, strong = false, open = true, onToggle, children, 'data-testid': testId }: {
  title: string
  /** "20+" where the rest was not counted. */
  count: number | string
  after?: ReactNode
  /** The heading in the heading face with its count as a figure, on the ground of the fix queue's plain heading. */
  strong?: boolean
  /** With `onToggle`, the heading folds its rows away. */
  open?: boolean
  onToggle?: () => void
  children: ReactNode
  'data-testid'?: string
}) {
  const words = (
    <>
      {strong ? <span className="ground-word leading-tight">{title}</span> : title}
      <span className={strong ? 'ground-figure text-lg' : 'font-normal tabular-nums text-fg-muted'}>{count}</span>
    </>
  )
  return (
    <section aria-label={title} data-testid={testId}>
      <h3 className={`sticky top-0 z-10 flex h-9 items-center gap-2 border-b px-4 text-sm font-semibold text-fg ${strong ? 'border-edge bg-surface-overlay' : 'border-rule-subtle bg-surface-raised'}`}>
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

export function PaneRow({ id, current, lead, mark, title, fullTitle, note, bug, to, at, end, onPick, 'data-testid': testId, dataState }: {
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
  /** The row is a bug: it looks as in the Bugs list (styles/bug-look.css), its age with the bar. */
  bug?: { severity: string | null }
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
      className={`grid cursor-pointer items-center gap-x-3 border-b border-b-rule-subtle pr-4 ${bug ? 'bug-row min-h-9.75 pl-4' : 'min-h-10 border-l-2 pl-3.5'} ${bug ? 'grid-cols-[12rem_minmax(0,1fr)_3.5rem]' : lead === undefined ? 'grid-cols-[9.5rem_minmax(0,1fr)_auto]' : 'grid-cols-[1rem_9.5rem_minmax(0,1fr)_auto]'} ${bug ? '' : current ? 'border-l-accent bg-accent-muted' : 'border-l-transparent forced-colors:border-l-[Canvas] hover:bg-surface-overlay/60'}`}
      data-severity={bug?.severity ?? undefined}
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
          className={`min-w-0 truncate rounded-xs text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 ${bug ? 'bug-row-title' : 'font-medium'}`}
        >
          {title}
        </Link>
        {note ? <span className="shrink-0 text-sm text-fg-secondary">{note}</span> : null}
      </span>
      {end !== undefined ? <span className="text-sm whitespace-nowrap tabular-nums text-fg-muted">{end}</span> : at ? (
        <time dateTime={at} title={consoleDate(at, { time: true })} aria-label={agoWords(at)} className={`text-sm whitespace-nowrap tabular-nums ${bug ? 'flex flex-col items-end gap-1 leading-4 font-semibold text-fg' : 'text-fg-muted'}`}>
          {bug ? briefAge(at) : shortAge(at)}
          {bug ? <AgeBar at={at} /> : null}
        </time>
      ) : <span />}
    </li>
  )
}
