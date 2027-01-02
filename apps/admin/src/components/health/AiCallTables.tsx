/**
 * FILE: apps/admin/src/components/health/AiCallTables.tsx
 * PURPOSE: AI calls by what they were for and by the model that answered: a table with a bar in its calls
 *          column (ADR 0147), and on a phone one row per name.
 */

import type { ReactNode } from 'react'
import { consoleDate } from '../../lib/format'
import { taskName } from '../../lib/llmOperations'
import { usePhone } from '../../lib/phone'
import { ResponsiveTable } from '../ResponsiveTable'
import { BarCell } from '../signal/BarCell'
import { StatusGlyph, TONE_INK } from '../signal/StatusGlyph'
import { Btn } from '../ui'
import { BACKUP_LIMIT_PCT } from './healthProblems'
import { seconds, type LlmHealth } from './llmHealth'

/** The row's button stays in view while a narrow table scrolls under it (above the table's edge fade, z 8). */
const ACTION_CELL = 'sticky right-0 z-10'

const NUMBER_CELL = 'py-2 pr-4 text-right text-sm tabular-nums whitespace-nowrap text-fg'

/** A table of AI calls that runs to its panel's edges: names on the left, numbers on the right. */
function CallsTable({ label, columns, children }: { label: string; columns: readonly string[]; children: ReactNode }) {
  return (
    <ResponsiveTable className="panel-bleed" ariaLabel={label}>
      <table className="w-full min-w-xl text-sm" aria-label={label}>
        <thead>
          <tr className="border-t border-rule-subtle bg-surface-root text-sm text-fg-secondary">
            {columns.map((c, i) => (
              <th key={c || 'act'} scope="col" className={`py-1.5 font-semibold whitespace-nowrap ${i === 0 ? 'pr-3 pl-4 text-left' : i >= columns.length - (columns.includes('') ? 2 : 1) ? 'pr-4 text-left' : 'pr-4 text-right'} ${c ? '' : `${ACTION_CELL} bg-surface-root`}`}>
                {c || <span className="sr-only">Filter</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </ResponsiveTable>
  )
}

function ProblemMark({ tone, title, children }: { tone: 'warn' | 'danger'; title?: string; children: ReactNode }) {
  return (
    <span className={`mr-3 inline-flex items-center gap-1 whitespace-nowrap last:mr-0 ${TONE_INK[tone]}`} title={title}>
      <StatusGlyph tone={tone} />
      {children}
    </span>
  )
}

/** On a phone a table of calls was cut after three columns: one row per name, its other numbers under it. */
function CallsList({ label, children }: { label: string; children: ReactNode }) {
  return <ul className="divide-y divide-rule-subtle" aria-label={label}>{children}</ul>
}

function CallsRow({ name, calls, max, facts, action, children }: { name: ReactNode; calls: number; max: number; facts: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1 space-y-0.5 text-sm">
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 break-words font-medium text-fg">{name}</span>
          <BarCell value={calls} max={max} tone="info" text={calls.toLocaleString('en-US')} />
        </div>
        <p className="text-fg-secondary tabular-nums">{facts}</p>
        {children ? <p>{children}</p> : null}
      </div>
      {action}
    </li>
  )
}

type FunctionCalls = LlmHealth['byFunction'][string]
/** Under its limit the backup model did its work: a plain fact, no mark. */
const backupOverLimit = (f: FunctionCalls) => f.calls > 0 && (f.fallbacks / f.calls) * 100 > BACKUP_LIMIT_PCT
const backup = (f: FunctionCalls) => `${f.fallbacks} by the backup model`

/** One column of money in cents; a smaller sum says so rather than reading as nothing. */
const cost = (usd: number) => (usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`)

/** AI calls by what they were for, most first, with a bar in the calls column (ADR 0147). `limit`: the short table beside another part, without the average. */
export function FunctionCallsTable({ byFunction, limit, filtered, onFilter }: { byFunction: LlmHealth['byFunction']; limit?: number; filtered?: string; onFilter?: (fn: string) => void }) {
  const rows = Object.entries(byFunction ?? {}).sort((a, b) => b[1].calls - a[1].calls)
  const max = Math.max(1, ...rows.map(([, f]) => f.calls))
  const phone = usePhone()
  const problems = (f: FunctionCalls) => (
    <>
      {f.errors > 0 ? (
        <ProblemMark tone="danger" title={f.lastFailureAt ? `Last failure ${consoleDate(f.lastFailureAt, { time: true })}` : undefined}>{`${f.errors} error${f.errors === 1 ? '' : 's'}`}</ProblemMark>
      ) : null}
      {backupOverLimit(f) ? <ProblemMark tone="warn">{backup(f)}</ProblemMark> : f.fallbacks > 0 ? <span className="mr-3 whitespace-nowrap text-fg-secondary last:mr-0">{backup(f)}</span> : null}
      {(f.unpricedCalls ?? 0) > 0 ? (
        <ProblemMark tone="warn" title="No price in the price book for these calls; they are not in the cost.">{`${f.unpricedCalls} unpriced`}</ProblemMark>
      ) : null}
    </>
  )
  const filterButton = (fn: string) => {
    const isFiltered = filtered === fn
    return (
      <Btn kind="open" glyph="none" size="sm" variant="ghost" aria-pressed={isFiltered} onClick={() => onFilter?.(fn)}>
        {isFiltered ? 'Clear filter' : 'See calls'}
        <span className="sr-only">{`: ${taskName(fn)}`}</span>
      </Btn>
    )
  }
  if (phone) {
    return (
      <CallsList label="AI calls by function">
        {rows.slice(0, limit).map(([fn, f]) => (
          <CallsRow
            key={fn}
            name={<span title={fn}>{taskName(fn)}</span>}
            calls={f.calls}
            max={max}
            facts={`${seconds(f.avgLatencyMs)}, slowest 5% ${seconds(f.p95LatencyMs ?? 0)} · ${cost(f.costUsd ?? 0)}`}
            action={onFilter ? filterButton(fn) : undefined}
          >
            {f.errors + f.fallbacks + (f.unpricedCalls ?? 0) > 0 ? problems(f) : null}
          </CallsRow>
        ))}
      </CallsList>
    )
  }
  return (
    <CallsTable label="AI calls by function" columns={['Task', 'Calls', ...(limit ? [] : ['Average']), 'Slowest 5%', 'Cost', 'Problems', ...(onFilter ? [''] : [])]}>
      {rows.slice(0, limit).map(([fn, f]) => {
        return (
          <tr key={fn} className="group/call border-t border-rule-subtle hover:bg-surface-hover">
            <th scope="row" className="py-2 pr-3 pl-4 text-left font-normal"><span className="whitespace-nowrap text-sm text-fg" title={fn}>{taskName(fn)}</span></th>
            <td className={NUMBER_CELL}><BarCell value={f.calls} max={max} tone="info" text={f.calls.toLocaleString('en-US')} /></td>
            {limit ? null : <td className={NUMBER_CELL}>{seconds(f.avgLatencyMs)}</td>}
            <td className={NUMBER_CELL}>{seconds(f.p95LatencyMs ?? 0)}</td>
            <td className={NUMBER_CELL}>{cost(f.costUsd ?? 0)}</td>
            <td className="py-2 pr-4 text-sm">
              {problems(f)}
            </td>
            {onFilter ? (
              <td className={`${ACTION_CELL} bg-surface-raised py-1 pr-4 pl-2 text-right whitespace-nowrap group-hover/call:bg-surface-hover`}>
                {filterButton(fn)}
              </td>
            ) : null}
          </tr>
        )
      })}
    </CallsTable>
  )
}

/** AI calls by the model that answered, most first. */
export function ModelCallsTable({ byModel }: { byModel: LlmHealth['byModel'] }) {
  const phone = usePhone()
  const rows = Object.entries(byModel).sort((x, y) => y[1].calls - x[1].calls)
  const max = Math.max(...rows.map(([, m]) => m.calls))
  if (phone) {
    return (
      <CallsList label="AI calls by model">
        {rows.map(([model, m]) => (
          <CallsRow key={model} name={<code>{model}</code>} calls={m.calls} max={max} facts={`${m.tokens.toLocaleString('en-US')} tokens`}>
            {m.errors > 0 ? <ProblemMark tone="danger">{`${m.errors} error${m.errors === 1 ? '' : 's'}`}</ProblemMark> : null}
          </CallsRow>
        ))}
      </CallsList>
    )
  }
  return (
    <CallsTable label="AI calls by model" columns={['Model', 'Calls', 'Tokens', 'Problems']}>
      {rows.map(([model, m]) => (
        <tr key={model} className="border-t border-rule-subtle hover:bg-surface-hover">
          <th scope="row" className="py-2 pr-3 pl-4 text-left font-normal"><code className="whitespace-nowrap text-sm text-fg">{model}</code></th>
          <td className={NUMBER_CELL}><BarCell value={m.calls} max={max} tone="info" text={m.calls.toLocaleString('en-US')} /></td>
          <td className={NUMBER_CELL}>{m.tokens.toLocaleString('en-US')}</td>
          <td className="py-2 pr-4 text-sm">{m.errors > 0 ? <ProblemMark tone="danger">{`${m.errors} error${m.errors === 1 ? '' : 's'}`}</ProblemMark> : null}</td>
        </tr>
      ))}
    </CallsTable>
  )
}
