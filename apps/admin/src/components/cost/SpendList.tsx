/**
 * FILE: apps/admin/src/components/cost/SpendList.tsx
 * PURPOSE: Spend per task or per model, the most expensive first, each amount beside a bar on one scale.
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { BarCell } from '../signal/BarCell'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { NumbersUnread } from '../ui/numbers-unread'
import { formatSpendUsd } from '../../lib/costView'
import { operationLinkTo, resolveOperation } from '../../lib/llmOperations'

/** A task by its name; its own code stays in the hover text, for whoever looks for it in a log. */
export function TaskName({ operation }: { operation: string }) {
  const info = resolveOperation(operation)
  return (
    <Link to={operationLinkTo(info)} title={`${info.description} (${operation})`} className="underline decoration-edge underline-offset-2 hover:decoration-fg">
      {info.label}
    </Link>
  )
}

export function SpendList({ what, totals, unread, empty, name }: {
  /** Finishes "Could not read …". */
  what: string
  totals: Record<string, number>
  unread: { loading: boolean; failed: boolean; onRetry: () => void }
  empty: string
  name: (key: string) => ReactNode
}) {
  if (unread.failed) return <NumbersUnread what={what} failed onRetry={unread.onRetry} />
  if (unread.loading) return <TableSkeleton rows={3} />
  const rows = Object.entries(totals).sort(([, a], [, b]) => b - a)
  if (rows.length === 0) return <p className="text-sm text-fg-secondary">{empty}</p>
  const max = rows[0]![1]
  return (
    <ul className="divide-y divide-rule-subtle text-sm" data-testid="spend-list">
      {rows.map(([key, usd]) => (
        <li key={key} className="flex flex-wrap items-center gap-x-4 gap-y-0.5 py-1.5">
          <span className="min-w-0 flex-1 basis-40 text-fg [overflow-wrap:anywhere]">{name(key)}</span>
          <span className="w-16 text-right font-semibold tabular-nums text-fg">{formatSpendUsd(usd)}</span>
          <BarCell value={usd} max={max} label={`${formatSpendUsd(usd)} of the highest, ${formatSpendUsd(max)}`} widthClass="w-24" />
        </li>
      ))}
    </ul>
  )
}
