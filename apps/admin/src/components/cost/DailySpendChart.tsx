/**
 * FILE: apps/admin/src/components/cost/DailySpendChart.tsx
 * PURPOSE: "What did the AI cost, and on what?" as one picture: a bar per day with the task that cost the
 *          most as its dark part. The calls without a price are in no bar: they are said in words
 *          under them.
 */

import { DayColumns } from '../charts/DayColumns'
import { formatSpendUsd } from '../../lib/costView'
import { resolveOperation } from '../../lib/llmOperations'
import { Btn } from '../ui'
import type { SpendByTask } from './spendByTask'

export function DailySpendChart({ spend, onOpenTask, onOpenUnpriced }: { spend: SpendByTask; /** Opens this task's calls, the most expensive first. */ onOpenTask: (operation: string) => void; /** Opens the models without a price. */ onOpenUnpriced: () => void }) {
  const { top, values, totalUsd, tasks, unpricedCalls } = spend
  if (!top) return null
  const label = resolveOperation(top.operation).label
  const total = formatSpendUsd(totalUsd)
  return (
    <div className="space-y-4" data-testid="daily-spend">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <p className="min-w-0 flex-1 basis-64 text-sm text-fg" data-testid="top-task">
          {tasks === 1 ? (
            <>
              <span className="font-semibold">{label}</span> cost <span className="font-semibold tabular-nums">{total}</span>, and nothing else cost anything.
            </>
          ) : (
            <>
              <span className="font-semibold">{label}</span> cost the most: <span className="font-semibold tabular-nums">{formatSpendUsd(top.usd)}</span> of <span className="tabular-nums">{total}</span>.
            </>
          )}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Btn kind="open" to="/billing" size="sm" variant="ghost">Compare to plan usage</Btn>
          <Btn kind="open" size="sm" variant="primary" onClick={() => onOpenTask(top.operation)}>See its calls</Btn>
        </div>
      </div>
      <DayColumns
        values={values}
        label="AI spend"
        format={formatSpendUsd}
        parts={[
          { key: 'top', label, values: top.values, barClass: 'bg-part-teal-1', textClass: 'text-part-teal-1', glyph: '●' },
          ...(tasks > 1 ? [{ key: 'rest', label: tasks === 2 ? 'the other task' : `the other ${tasks - 1} tasks`, values: values.map((v, i) => Math.max(0, v - top.values[i]!)), barClass: 'bg-part-teal-3', textClass: 'text-part-teal-3', glyph: '■' }] : []),
        ]}
      />
      {unpricedCalls > 0 ? <UnpricedLine calls={unpricedCalls} onOpen={onOpenUnpriced} /> : null}
    </div>
  )
}

/** Calls nobody can put a price on: said in words, never drawn as $0. */
export function UnpricedLine({ calls, onOpen, alone = false }: { calls: number; onOpen: () => void; /** No bar stands above it: no other call has a price either. */ alone?: boolean }) {
  const one = calls === 1
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary" data-testid="spend-unpriced">
      <p>
        <span className="font-semibold tabular-nums text-fg">{calls.toLocaleString('en-US')}</span> {alone ? 'AI ' : ''}{one ? 'call has' : 'calls have'} no known price, so {alone ? 'there is nothing to draw' : one ? 'no bar holds it' : 'no bar holds them'}.
      </p>
      <Btn kind="open" size="sm" variant="ghost" onClick={onOpen}>See which</Btn>
    </div>
  )
}
