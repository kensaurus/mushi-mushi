/**
 * FILE: apps/admin/src/components/screens/ScreensCauses.tsx
 * PURPOSE: "Fix these first" on Screens: the check's causes in the server's
 *          order, five at a time with "Show all N". Each says the screens it
 *          was seen on, and "Seen on 6 screens" opens the list of those six,
 *          each one a link to that screen beside its review (live walk
 *          2026-12-01: it opened one screen; "On many screens 14" listed
 *          five). The Serious and On many screens tiles open this list
 *          filtered, so a tile counts exactly what the list shows.
 */

import { useState } from 'react'
import { Badge, Btn } from '../ui'
import { causeIsSerious, causeScreenList, type UxScorecardCause, type UxScorecardRow } from '../../lib/uxScorecard'

export type CauseFilter = 'all' | 'serious' | 'many'

const FIRST = 5

const HEADING: Record<CauseFilter, string> = {
  all: 'Fix these first',
  serious: 'Serious problems',
  many: 'Problems on many screens',
}

export function ScreensCauses({
  causes,
  rows,
  filter,
  onFilter,
  onOpenScreen,
}: {
  /** Already filtered by the page, in the server's order. */
  causes: readonly UxScorecardCause[]
  rows: ReadonlyArray<Pick<UxScorecardRow, 'key' | 'label' | 'sameAs'>>
  filter: CauseFilter
  onFilter: (f: CauseFilter) => void
  onOpenScreen: (key: string) => void
}) {
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  if (!causes.length && filter === 'all') return null
  const shown = all ? causes : causes.slice(0, FIRST)
  return (
    <section aria-label={HEADING[filter]} className="rounded-md border border-edge-subtle bg-surface p-3" data-testid="screens-causes">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-fg">
          {HEADING[filter]} <span className="text-2xs font-normal text-fg-muted">{causes.length}</span>
        </h2>
        {filter !== 'all' ? (
          <button type="button" className="inline-flex min-h-10 items-center text-xs font-medium text-brand hover:underline" onClick={() => onFilter('all')}>
            Show every problem
          </button>
        ) : null}
      </div>
      {causes.length ? (
        <ol className="flex flex-col gap-1.5">
          {shown.map((c) => {
            const screens = causeScreenList(c, rows)
            const expanded = open === c.patternKey
            const serious = causeIsSerious(c)
            return (
              <li key={c.patternKey} className="flex flex-col gap-1 text-xs">
                <div className="flex flex-wrap items-start gap-2">
                  <Badge tone={serious ? 'danger' : 'neutral'} dot className="min-h-6 shrink-0">{serious ? 'Serious' : 'Other'}</Badge>
                  <span className="min-w-0 flex-1 text-fg">
                    <span className="font-semibold">{c.title}</span>
                    <span className="text-fg-secondary"> · {c.fix}</span>
                  </span>
                  {screens.length === 1 ? (
                    <Btn variant="ghost" size="sm" onClick={() => onOpenScreen(screens[0]!.key)}>
                      Seen on {screens[0]!.label}
                    </Btn>
                  ) : screens.length > 1 ? (
                    <Btn variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : c.patternKey)}>
                      Seen on {screens.length} screens
                    </Btn>
                  ) : null}
                </div>
                {expanded ? (
                  <ul className="ml-1 flex flex-wrap gap-1.5 border-l border-edge-subtle pl-3" aria-label={`Screens with: ${c.title}`} data-testid="screens-cause-screens">
                    {screens.map((s) => (
                      <li key={s.key}>
                        <button type="button" className="inline-flex min-h-8 items-center rounded-sm px-1.5 text-xs text-brand underline-offset-2 pointer-coarse:min-h-10 hover:bg-surface-overlay hover:underline" onClick={() => onOpenScreen(s.key)} title={s.key}>
                          {s.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="text-xs text-fg-muted">None in this check.</p>
      )}
      {causes.length > FIRST ? (
        <button
          type="button"
          // At least 40 px tall: a phone tap target.
          className="mt-1 inline-flex min-h-10 items-center text-xs font-medium text-brand hover:underline" onClick={() => setAll((v) => !v)} data-testid="screens-causes-all">
          {all ? `Show the first ${FIRST}` : `Show all ${causes.length}`}
        </button>
      ) : null}
    </section>
  )
}
