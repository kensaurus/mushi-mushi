/**
 * FILE: apps/admin/src/components/reports/BugFacts.tsx
 * PURPOSE: The facts of one bug as "label, value" rows, the same in the panel beside the list and on the
 *          open bug. Under the button in a narrow pane; a column of their own on the right in a wide one,
 *          with the words on the left (`BugFactsBeside`). The pane's width decides, so an ancestor needs
 *          `@container`.
 */

import { createContext, useContext, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

/**
 * Facts first, then the words: side by side once there is room. `wordsFirst` turns the two around
 * (an open bug on a phone: what broke and why, then who and where).
 */
export function BugFactsBeside({ facts, wordsFirst = false, children }: { facts: ReactNode; wordsFirst?: boolean; children: ReactNode }) {
  const words = <div className="flex min-w-0 flex-col gap-3 @xl:col-start-1 @xl:row-start-1">{children}</div>
  return (
    <div className="flex min-w-0 flex-col gap-3 @xl:grid @xl:grid-cols-[minmax(0,1fr)_13rem] @xl:grid-rows-[auto_1fr] @xl:gap-x-6">
      {wordsFirst ? words : null}
      {/* mushi-mushi-allowlist: fact labels share one 5.5rem column so values line up */}
      <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2 text-sm text-fg @xl:col-start-2 @xl:row-span-2 @xl:row-start-1 @xl:grid-cols-1 @xl:content-start @xl:gap-y-0 @xl:border-l @xl:border-rule-subtle @xl:pl-5 @xl:[&>dd]:mb-2.5 @xl:[&>dt]:text-xs" data-testid="bug-facts">
        {facts}
      </dl>
      {wordsFirst ? null : words}
    </div>
  )
}

/** The facts in columns under the words, so five of them take two lines and not five. */
export function BugFactsRow({ children }: { children: ReactNode }) {
  return (
    <Columns.Provider value>
      <dl className="flex flex-wrap gap-x-8 gap-y-3 border-t border-rule-subtle pt-3 text-sm text-fg" data-testid="bug-facts">{children}</dl>
    </Columns.Provider>
  )
}

const Columns = createContext(false)

/** One fact; a bug that has none of it shows no row. */
/** `notOnPhone`: it stands elsewhere on a phone (the app, above the title). */
export function Fact({ label, notOnPhone = false, children }: { label: string; notOnPhone?: boolean; children: ReactNode }) {
  const columns = useContext(Columns)
  if (children == null || children === false || children === '') return null
  if (columns) {
    return (
      <div className={`max-w-full min-w-0 ${notOnPhone ? 'phone:hidden' : ''}`}>
        <dt className="text-xs text-fg-muted">{label}</dt>
        <dd className="min-w-0 wrap-break-word">{children}</dd>
      </div>
    )
  }
  return (
    <>
      <dt className={`text-fg-muted ${notOnPhone ? 'phone:hidden' : ''}`}>{label}</dt>
      <dd className={`min-w-0 wrap-break-word ${notOnPhone ? 'phone:hidden' : ''}`}>{children}</dd>
    </>
  )
}

/** On a phone two of them stack: 28 px a line keeps each a target of its own (WCAG 2.5.8). */
export const FACT_LINK = 'min-w-0 text-fg max-sm:inline-block max-sm:leading-7 underline decoration-edge underline-offset-2 wrap-anywhere hover:decoration-fg'

/** A fact that opens its list; plain words when there is none to open. */
export function FactLink({ to, title, testId, children }: { to: string | null | undefined; title: string; testId?: string; children: ReactNode }) {
  return to ? <Link to={to} title={title} className={FACT_LINK} data-testid={testId}>{children}</Link> : <span data-testid={testId}>{children}</span>
}
