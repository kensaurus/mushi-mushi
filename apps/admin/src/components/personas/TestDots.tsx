/**
 * FILE: apps/admin/src/components/personas/TestDots.tsx
 * PURPOSE: A persona's tests as dots, oldest to newest: a filled dot reached the goal, a ring did not, and a
 *          test where nobody did is red. `TestDots` is one dot per test for a row of the list, half filled where
 *          only some of its visitors reached the goal; `VisitorDots` is
 *          the page's own picture, one column per test with a dot for each of its visitors.
 */

import type { ReactNode } from 'react'
import { Sign } from '../signal/Sign'
import { lastResult, testVisitors, type PersonaRun } from '../../lib/personas'
import { shortAge } from '../reports/types'

/** Columns that fit the pane beside the list. */
const COLUMNS = 8
/** Dots of one column; the rest is a number. */
const STACK = 6

function Dot({ kind, large = false }: { kind: 'reached' | 'partly' | 'missed' | 'nobody' | 'none'; large?: boolean }) {
  if (kind === 'none') return <span className={`${large ? 'w-4' : 'w-2'} border-t-2 border-fg-muted`} />
  if (kind === 'partly') return <Sign char="◐" textless className="size-2.5! text-fg" />
  const ink = kind === 'reached' ? 'border-fg bg-fg' : kind === 'nobody' ? 'border-danger' : 'border-fg-muted'
  return <span className={`${large ? 'size-4' : 'size-2'} rounded-full border-2 ${ink}`} />
}

/** One test in one dot. */
function testKind(run: PersonaRun): 'reached' | 'partly' | 'nobody' | 'none' {
  const v = testVisitors(run)
  return v === null ? 'none' : v.reached === 0 ? 'nobody' : v.reached < v.visitors ? 'partly' : 'reached'
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

export function TestDots({ runs }: { runs: readonly PersonaRun[] }) {
  const shown = runs.slice(0, COLUMNS).reverse()
  if (shown.length === 0) return null
  const kinds = shown.map(testKind)
  const some = kinds.filter((k) => k === 'partly').length
  const words = `${kinds.filter((k) => k === 'reached').length} of the last ${plural(shown.length, 'test')} reached the goal${some > 0 ? `, ${some} in part` : ''}`
  return (
    <span role="img" aria-label={words} title={words} className="inline-flex items-center gap-1" data-testid="persona-test-dots">
      {shown.map((r, i) => <Dot key={r.local_run_id} kind={kinds[i]!} />)}
    </span>
  )
}

function Key({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {mark}
      {children}
    </span>
  )
}

export function VisitorDots({ runs }: { runs: readonly PersonaRun[] }) {
  const shown = runs.slice(0, COLUMNS).reverse()
  if (shown.length === 0) return null
  const seen = shown.map((r) => testVisitors(r))
  const inPart = seen.some((v) => v && v.reached > 0 && v.reached < v.visitors)
  const nobody = seen.some((v) => v && v.reached === 0)
  return (
    <figure className="flex flex-col gap-2" data-testid="persona-visitor-dots">
      <ol className="flex items-end gap-1" aria-label="Its tests, oldest to newest">
        {shown.map((r, i) => {
          const v = seen[i]!
          const visitors = v?.visitors ?? 0
          const words = lastResult([r]).text
          return (
            <li key={r.local_run_id} className="flex min-w-0 flex-1 flex-col items-center gap-2 text-xs tabular-nums text-fg-secondary" title={words}>
              <span className="sr-only">{words}</span>
              <span className="flex flex-col items-center gap-1" aria-hidden="true">
                {visitors > STACK ? <span>{visitors}</span> : null}
                {v === null ? <Dot kind="none" large /> : Array.from({ length: Math.min(visitors, STACK) }, (_, d) => {
                  // The filled dots stand at the bottom, so their height compares from test to test.
                  const fromBottom = Math.min(visitors, STACK) - d
                  return <Dot key={d} large kind={fromBottom <= v.reached ? 'reached' : v.reached === 0 ? 'nobody' : 'missed'} />
                })}
              </span>
              <time dateTime={r.started_at} className="whitespace-nowrap">{shortAge(r.started_at)}</time>
            </li>
          )
        })}
      </ol>
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-secondary" aria-hidden="true">
        <span>One dot per visitor</span>
        <Key mark={<Dot kind="reached" />}>reached the goal</Key>
        {inPart ? <Key mark={<Dot kind="missed" />}>did not</Key> : null}
        {nobody ? <Key mark={<Dot kind="nobody" />}>nobody in that test did</Key> : null}
        {seen.includes(null) ? <Key mark={<Dot kind="none" />}>no result</Key> : null}
      </figcaption>
    </figure>
  )
}
