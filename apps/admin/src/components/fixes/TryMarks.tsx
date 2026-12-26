/**
 * FILE: apps/admin/src/components/fixes/TryMarks.tsx
 * PURPOSE: The tries of the agents as marks on one line (lib/fixTries.ts). `TryLine` is the page's picture:
 *          the newest tries of the whole app, time running to the right, each opens its row. `BugTries` is
 *          the same for one bug, in its row, with the row's own try underlined.
 */

import { StatusMark } from '../signal/StatusMark'
import { consoleDate, pluralizeWithCount } from '../../lib/format'
import { fixReportLabel } from '../../lib/fixReportTruth'
import { newestTries, tryMark } from '../../lib/fixTries'
import type { FixAttempt } from './types'

/** As many as fit beside the filters at 1440 px; a narrow page shows the newest of them. */
const LINE = 16
const LINE_NARROW = 10

export function TryLine({ fixes, openId, onOpen }: { fixes: readonly FixAttempt[]; openId: string | null; onOpen: (fix: FixAttempt) => void }) {
  const tries = newestTries(fixes, LINE)
  // One mark is no line: the row says it.
  if (tries.length < 2) return null
  return (
    <div role="group" aria-label={`The newest ${tries.length} attempts, the latest at the right`} className="flex min-w-0 items-center gap-2" data-testid="try-line">
      <span aria-hidden="true" className="hidden whitespace-nowrap text-sm text-fg-secondary @5xl:inline">Newest attempts</span>
      <span className="flex items-center">
        {tries.map((f, i) => {
          const m = tryMark(f)
          const words = `${m.word}: ${fixReportLabel(f)}, ${consoleDate(f.started_at, { time: true })}`
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => onOpen(f)}
              aria-label={words}
              title={words}
              aria-pressed={openId === f.id}
              data-status={m.status}
              className={`size-6 place-items-center rounded-xs hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand aria-pressed:bg-surface-overlay ${i < tries.length - LINE_NARROW ? 'hidden @4xl:grid' : 'grid'}`}
            >
              <StatusMark status={m.status} />
            </button>
          )
        })}
      </span>
    </div>
  )
}

/** Marks drawn for one bug; earlier ones are counted. */
const PER_BUG = 5

export function BugTries({ tries, current }: { tries: readonly FixAttempt[]; current: string }) {
  if (tries.length < 2) return null
  const at = tries.findIndex((f) => f.id === current)
  // The row's own try is always among the drawn ones.
  const from = Math.max(0, Math.min(tries.length - PER_BUG, at < 0 ? tries.length : at))
  const drawn = tries.slice(from, from + PER_BUG)
  const left = tries.length - from - drawn.length
  const words = `${pluralizeWithCount(tries.length, 'attempt')} on this bug here, oldest first: ${tries.map((f) => tryMark(f).word.toLowerCase()).join('; ')}.${at < 0 ? '' : ` This is number ${at + 1}.`}`
  return (
    <span role="img" aria-label={words} title={words} className="inline-flex shrink-0 items-center gap-1 text-xs text-fg-secondary" data-testid="bug-tries">
      {from > 0 ? <span>+{from}</span> : null}
      {drawn.map((f) => (
        <span key={f.id} data-try={f.id === current ? 'this' : 'other'} className={`border-b-2 pb-px leading-none ${f.id === current ? 'border-fg' : 'border-transparent'}`}>
          <StatusMark status={tryMark(f).status} />
        </span>
      ))}
      {left > 0 ? <span>+{left}</span> : null}
    </span>
  )
}
