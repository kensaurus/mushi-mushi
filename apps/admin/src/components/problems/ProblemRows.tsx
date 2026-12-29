/**
 * FILE: apps/admin/src/components/problems/ProblemRows.tsx
 * PURPOSE: What is wrong on this page, worst first, each with its one way on. The first is the page's focal
 *          point, as on Home: large, with the only filled button. The caller ranks them.
 */

import type { ReactNode } from 'react'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'

export interface Problem {
  id: string
  tone: Extract<SignalTone, 'danger' | 'warn' | 'info'>
  /** What is wrong, with its number in it: "2 reports stuck before triage". */
  title: string
  detail?: ReactNode
  /** Its button: filled in the first row, an outline in the others. */
  action?: (variant: 'primary' | 'ghost') => ReactNode
}

export function ProblemRows({ problems, testId }: { problems: readonly Problem[]; testId: string }) {
  return (
    <ol className="divide-y divide-rule-subtle" data-testid={testId}>
      {problems.map((p, i) =>
        i === 0 ? (
          <li key={p.id} className={`flex min-w-0 items-start gap-3 ${problems.length > 1 ? 'pb-4' : ''}`} data-testid={`${testId}-${p.id}`} data-tone={p.tone}>
            <StatusGlyph tone={p.tone} className="mt-1.5 size-5!" />
            <div className="min-w-0 flex-1">
              <p className="text-2xl leading-8 font-semibold tracking-tight text-balance text-fg phone:text-lg phone:leading-6">{p.title}</p>
              {p.detail ? <p className="mt-0.5 text-base break-words text-fg-secondary">{p.detail}</p> : null}
              {p.action ? <div className="mt-3 empty:hidden">{p.action('primary')}</div> : null}
            </div>
          </li>
        ) : (
          <li key={p.id} className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1 py-2" data-testid={`${testId}-${p.id}`} data-tone={p.tone}>
            <span className="flex w-5 shrink-0 justify-center pt-1">
              <StatusGlyph tone={p.tone} />
            </span>
            <div className="min-w-0 flex-1 basis-44">
              <p className="text-sm font-medium text-fg">{p.title}</p>
              {p.detail ? <p className="text-sm break-words text-fg-secondary">{p.detail}</p> : null}
            </div>
            {p.action ? <span className="max-w-full min-w-0 empty:hidden">{p.action('ghost')}</span> : null}
          </li>
        ),
      )}
    </ol>
  )
}
