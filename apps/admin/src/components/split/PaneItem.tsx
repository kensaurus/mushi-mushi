/**
 * FILE: apps/admin/src/components/split/PaneItem.tsx
 * PURPOSE: One row of a list beside a pane, on two lines: its name and age, and under them its state and
 *          what goes with it. The whole row shows the thing in the pane. For names too long for one line
 *          (a scheduled test, a user story, a finding); PaneList.tsx has the one-line row.
 */

import type { ReactNode } from 'react'
import { Link, type To } from 'react-router-dom'
import { consoleDate } from '../../lib/format'
import { agoWords, shortAge } from '../reports/types'

export function PaneItem({ id, name, at, current, to, onPick, tick, children, 'data-testid': testId }: {
  id: string
  name: string
  /** When it last changed: its newest run, the day it was written. */
  at?: string | null
  current: boolean
  to: To
  onPick: () => void
  /** A box before the name, for a list whose rows are also acted on together. */
  tick?: { on: boolean; onChange: (on: boolean) => void }
  /** The second line: its state first. */
  children: ReactNode
  'data-testid'?: string
}) {
  return (
    <li
      aria-current={current || undefined}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a, button, input, label') || window.getSelection?.()?.toString()) return
        onPick()
      }}
      // mushi-mushi-allowlist: the box column is one width, so every name starts at the same x
      className={`grid cursor-pointer ${tick ? 'grid-cols-[1rem_minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)_auto]'} gap-x-3 gap-y-0.5 border-b border-l-2 border-b-rule-subtle py-2 pr-4 pl-3.5 ${current ? 'border-l-accent bg-accent-muted' : 'border-l-transparent forced-colors:border-l-[Canvas] hover:bg-surface-overlay/60'}`}
      data-pane-row={id}
      data-testid={testId}
    >
      {tick ? (
        <span className="row-span-2 flex h-6 items-center">
          {/* A 44px tap area around the box. */}
          <label className="-m-3.5 inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
            <input
              type="checkbox"
              aria-label={`Select: ${name}`}
              checked={tick.on}
              onChange={(e) => tick.onChange(e.target.checked)}
              className="size-4 rounded-sm border-edge accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            />
          </label>
        </span>
      ) : null}
      <Link
        to={to}
        replace
        title={name}
        onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
          e.preventDefault()
          onPick()
        }}
        className="line-clamp-2 min-w-0 rounded-xs text-sm leading-6 font-medium text-fg wrap-break-word focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
      >
        {name}
      </Link>
      {at ? (
        <time dateTime={at} title={consoleDate(at, { time: true })} aria-label={agoWords(at)} className="text-sm leading-6 whitespace-nowrap tabular-nums text-fg-muted">
          {shortAge(at)}
        </time>
      ) : <span />}
      <span className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">{children}</span>
    </li>
  )
}
