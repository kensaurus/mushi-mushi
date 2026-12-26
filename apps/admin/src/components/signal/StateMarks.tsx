/**
 * FILE: apps/admin/src/components/signal/StateMarks.tsx
 * PURPOSE: One mark per check (or part, or action) in a row, so a page says at a glance how many are fine,
 *          how many need somebody and how many nobody has looked at. A check that did not run is an empty
 *          ring, never a tick. Under the row each shape stands with its count and its word, so neither colour
 *          nor shape has to be learned.
 */

import { StatusGlyph, type SignalTone } from './StatusGlyph'
import { StatusMark, type RunStatus } from './StatusMark'

/** The page's own signs: a tone (a severity, a finding) or a state (a check that ran, waits, never ran). */
type Sign = { tone: SignalTone; status?: undefined } | { status: RunStatus; tone?: undefined }

export type StateMark = Sign & {
  id: string
  /** The check's name. */
  label: string
  /** Its state in the page's own words: "OK", "Needs you", "Not checked". */
  word: string
  /** Opens this check on the page. Without it the marks are only a picture. */
  onOpen?: () => void
}

type StateCount = Sign & { word: string; count: number }

const WORST_FIRST: Record<SignalTone | RunStatus, number> = { danger: 0, failed: 0, warn: 1, slow: 1, waiting: 1, info: 2, running: 2, off: 3, idle: 3, paused: 3, cancelled: 3, ok: 4, passed: 4 }
const signOf = (s: Sign): SignalTone | RunStatus => s.status ?? s.tone

function Mark({ of }: { of: Sign }) {
  return of.status ? <StatusMark status={of.status} /> : <StatusGlyph tone={of.tone} />
}

/**
 * How many are in each state, worst first; a sign two words share stays two entries.
 * @internal Exported for tests.
 */
export function countStates(marks: readonly (Sign & { word: string })[]): StateCount[] {
  const by = new Map<string, StateCount>()
  for (const m of marks) {
    const key = `${signOf(m)}|${m.word}`
    const cur = by.get(key)
    if (cur) cur.count += 1
    else by.set(key, { ...(m.status ? { status: m.status } : { tone: m.tone }), word: m.word, count: 1 })
  }
  return [...by.values()].sort((a, b) => WORST_FIRST[signOf(a)] - WORST_FIRST[signOf(b)] || b.count - a.count)
}

export function StateMarks({ marks, label, counts: withCounts = true, className = '' }: { marks: readonly StateMark[]; /** What the marks are: "Checks before you ship". */ label: string; /** Off where the same words stand in the list right below. */ counts?: boolean; className?: string }) {
  if (marks.length === 0) return null
  const counts = countStates(marks)
  const summary = counts.map((c) => `${c.count} ${c.word}`).join(', ')
  const canOpen = marks.some((m) => m.onOpen)
  return (
    <figure className={`min-w-0 ${className}`} data-testid="state-marks">
      <div className="flex min-w-0 flex-wrap gap-1" {...(canOpen ? { role: 'group', 'aria-label': `${label}: ${summary}` } : { role: 'img', 'aria-label': `${label}: ${summary}` })}>
        {marks.map((m) => {
          const words = `${m.label}: ${m.word}`
          const glyph = <Mark of={m} />
          return m.onOpen ? (
            <button key={m.id} type="button" onClick={m.onOpen} aria-label={words} title={words} className="grid size-6 place-items-center rounded-xs hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" data-tone={signOf(m)}>
              {glyph}
            </button>
          ) : (
            <span key={m.id} title={words} {...(canOpen ? { role: 'img', 'aria-label': words } : {})} className="grid size-6 place-items-center" data-tone={signOf(m)}>
              {glyph}
            </span>
          )
        })}
      </div>
      {withCounts ? <figcaption aria-hidden="true" className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-sm text-fg-secondary">
        {counts.map((c) => (
          <span key={`${signOf(c)}|${c.word}`} className="inline-flex items-center gap-1 whitespace-nowrap">
            <Mark of={c} />
            <span className="font-semibold text-fg tabular-nums">{c.count}</span> {c.word}
          </span>
        ))}
      </figcaption> : null}
    </figure>
  )
}
