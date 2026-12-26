/**
 * Every AI call: search, page size, and one row per call with its task in words. A table with sortable
 * columns; where that has no room (a phone, a small window) a list, so nothing hides behind a sideways
 * scroll.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { OnChangeFn, SortingState } from '@tanstack/react-table'
import { usePageData } from '../../lib/usePageData'
import {
  Badge,
  Btn,
  EmptyState,
  Input,
  RelativeTime,
  SelectField,
} from '../ui'
import { PageLoadError } from '../PageLoadError'
import { SINCE_HOURS, costLogQuery } from './costLogQuery'
import { formatSpendUsd } from '../../lib/costView'
import { TaskName } from './SpendList'
import { DataTable, type ColumnDef } from '../DataTable'
import { TableSkeleton } from '../skeletons/TableSkeleton'

export interface CostRow {
  id: string
  project_id: string
  operation: string
  model: string
  input_tokens: number
  output_tokens: number
  /** null = unpriced: the shared price book had no price for the call. */
  cost_usd: number | null
  /** Why the call is unpriced; null when priced. */
  unpriced_reason?: string | null
  occurred_at: string
  source?: 'invocation' | 'ledger'
  /** 'success' | 'error' for LLM calls; null for legacy ledger rows. */
  status?: string | null
  error_message?: string | null
}

interface CostListPayload {
  rows: CostRow[]
  total: number
  page: number
  limit: number
  sort: string
  order: string
  capped?: boolean
}

const PAGE_SIZES = [25, 50, 100, 200] as const

const SORT_ID_TO_PARAM: Record<string, string> = {
  operation: 'operation',
  model: 'model',
  input_tokens: 'input_tokens',
  output_tokens: 'output_tokens',
  cost_usd: 'cost_usd',
  occurred_at: 'occurred_at',
}

function CallCost({ row }: { row: CostRow }) {
  return row.cost_usd == null ? (
    <span className="font-medium text-st-slow-ink" title={row.unpriced_reason ?? 'No price in the price book'}>No price</span>
  ) : (
    <span className="font-medium tabular-nums text-fg">{formatSpendUsd(row.cost_usd)}</span>
  )
}

function CallResult({ row }: { row: CostRow }) {
  if (!row.status) return <span className="text-fg-faint">—</span>
  if (row.status === 'success') return <span className="text-fg-muted">OK</span>
  return <Badge tone="danger" title={row.error_message ?? 'The call failed.'}>Failed</Badge>
}

/** One call where the table has no room: the task and its cost, then the model, the tokens and when. */
function CallLines({ row }: { row: CostRow }) {
  return (
    <li className="space-y-0.5 py-2 text-xs">
      <span className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 text-sm text-fg [overflow-wrap:anywhere]"><TaskName operation={row.operation} /></span>
        <span className="shrink-0"><CallCost row={row} /></span>
      </span>
      <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-fg-muted">
        <span>{row.model}</span>
        <RelativeTime value={row.occurred_at} />
      </span>
      <span className="flex flex-wrap items-baseline justify-between gap-x-3 tabular-nums text-fg-muted">
        <span>{row.input_tokens.toLocaleString()} tokens in, {row.output_tokens.toLocaleString()} out</span>
        {row.status && row.status !== 'success' ? <CallResult row={row} /> : null}
      </span>
    </li>
  )
}

export function CostRawLogTable({ projectId }: { projectId: string }) {
  const [searchParams, setSearchParams] = useSearchParams()

  const page = Math.max(1, parseInt(searchParams.get('log_page') ?? '1', 10) || 1)
  const limitParam = Number(searchParams.get('log_limit'))
  const limit = (PAGE_SIZES as readonly number[]).includes(limitParam) ? limitParam : 25
  const q = searchParams.get('log_q') ?? ''
  const sort = searchParams.get('log_sort') ?? 'occurred_at'
  const order = searchParams.get('log_order') === 'asc' ? 'asc' : 'desc'
  const failedOnly = searchParams.get('log_status') === 'failed'
  const sinceParam = searchParams.get('log_since')
  const since = sinceParam && SINCE_HOURS[sinceParam] ? sinceParam : null

  const [searchDraft, setSearchDraft] = useState(q)

  useEffect(() => {
    setSearchDraft(q)
  }, [q])

  const updateParams = useCallback(
    (patch: Record<string, string | null>) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        for (const [key, value] of Object.entries(patch)) {
          if (value == null || value === '') next.delete(key)
          else next.set(key, value)
        }
        return next
      }, { replace: true })
    },
    [setSearchParams],
  )

  useEffect(() => {
    const id = setTimeout(() => {
      if (searchDraft === q) return
      updateParams({ log_q: searchDraft || null, log_page: '1' })
    }, 350)
    return () => clearTimeout(id)
  }, [searchDraft, q, updateParams])

  const queryString = useMemo(
    () => costLogQuery({ projectId, page, limit, sort, order, q, failedOnly, since }),
    [projectId, page, limit, sort, order, q, failedOnly, since],
  )

  const { data, loading, error, errorCode, reload } = usePageData<CostListPayload>(
    `/v1/admin/costs?${queryString}`,
    { deps: [queryString] },
  )

  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const capped = data?.capped ?? false
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const rangeStart = total === 0 ? 0 : (page - 1) * limit + 1
  const rangeEnd = Math.min(page * limit, total)

  const sorting: SortingState = useMemo(
    () => [{ id: sort, desc: order === 'desc' }],
    [sort, order],
  )

  const columns = useMemo<ColumnDef<CostRow, unknown>[]>(
    () => [
      {
        id: 'operation',
        header: 'Task',
        accessorKey: 'operation',
        enableSorting: true,
        cell: ({ row }) => (
          <span className="text-xs text-fg"><TaskName operation={row.original.operation} /></span>
        ),
      },
      {
        id: 'model',
        header: 'Model',
        accessorKey: 'model',
        enableSorting: true,
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-xs text-fg-secondary">{row.original.model}</span>
        ),
      },
      {
        id: 'input_tokens',
        header: 'Tokens in',
        accessorKey: 'input_tokens',
        enableSorting: true,
        cell: ({ row }) => (
          <div className="text-right text-xs tabular-nums text-fg-secondary">
            {row.original.input_tokens.toLocaleString()}
          </div>
        ),
      },
      {
        id: 'output_tokens',
        header: 'Tokens out',
        accessorKey: 'output_tokens',
        enableSorting: true,
        cell: ({ row }) => (
          <div className="text-right text-xs tabular-nums text-fg-secondary">
            {row.original.output_tokens.toLocaleString()}
          </div>
        ),
      },
      {
        id: 'cost_usd',
        header: 'Cost',
        accessorKey: 'cost_usd',
        enableSorting: true,
        cell: ({ row }) => (
          <div className="text-right">
            <span className="text-xs"><CallCost row={row.original} /></span>
          </div>
        ),
      },
      {
        id: 'status',
        header: 'Result',
        enableSorting: false,
        cell: ({ row }) => <span className="text-xs"><CallResult row={row.original} /></span>,
      },
      {
        id: 'occurred_at',
        header: 'When',
        accessorKey: 'occurred_at',
        enableSorting: true,
        cell: ({ row }) => (
          <span className="text-xs text-fg-muted whitespace-nowrap">
            <RelativeTime value={row.original.occurred_at} />
          </span>
        ),
      },
    ],
    [],
  )

  const onSortingChange: OnChangeFn<SortingState> = useCallback(
    (updater) => {
      const next = typeof updater === 'function' ? updater(sorting) : updater
      const first = next[0]
      if (!first) return
      const param = SORT_ID_TO_PARAM[first.id] ?? 'occurred_at'
      updateParams({
        log_sort: param,
        log_order: first.desc ? 'desc' : 'asc',
        log_page: '1',
      })
    },
    [sorting, updateParams],
  )

  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-xs text-fg-secondary">
            {/* Nothing before the answer, or without one: "No calls" would be a claim. */}
            {!data || error || total === 0
              ? null
              : `Showing ${rangeStart}–${rangeEnd} of ${total.toLocaleString()}${capped ? '+' : ''}`}
            {q ? `${data && !error && total > 0 ? ' · ' : ''}filtered by “${q}”` : ''}
          </p>
          {(failedOnly || since) && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {failedOnly && (
                <Badge tone="danger">Failed calls only</Badge>
              )}
              {since && <Badge tone="neutral">Last {since}</Badge>}
              <Btn kind="open" glyph="none"
                size="sm"
                variant="ghost"
                onClick={() => updateParams({ log_status: null, log_since: null, log_page: '1' })}
              >
                Show all calls
              </Btn>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2 sm:justify-end">
          <div className="min-w-48 flex-1 sm:flex-none sm:w-56">
            <Input
              label="Search"
              placeholder="Task, model or ID"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  updateParams({ log_q: searchDraft || null, log_page: '1' })
                }
              }}
            />
          </div>
          <label className="flex items-center gap-1.5 pb-1.5 text-2xs text-fg-muted">
            <input
              type="checkbox"
              checked={failedOnly}
              onChange={(e) => updateParams({ log_status: e.target.checked ? 'failed' : null, log_page: '1' })}
            />
            Failed only
          </label>
          <SelectField
            label="Rows"
            value={String(limit)}
            onChange={(e) =>
              updateParams({ log_limit: e.target.value, log_page: '1' })
            }
            className="w-24"
          >
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </SelectField>
        </div>
      </div>

      {loading ? (
        <TableSkeleton rows={10} />
      ) : error ? (
        <PageLoadError error={error} code={errorCode} resource="the cost log" onRetry={reload} />
      ) : rows.length === 0 ? (
        <EmptyState
          title={failedOnly ? 'No failed calls' : q ? 'No matching calls' : 'No AI calls yet'}
          description={
            failedOnly
              ? `No AI call failed${since ? ` in the last ${since}` : ''}.`
              : q
                ? 'Try another word, or clear the search.'
                : 'Each AI call is listed here once it is made.'
          }
        />
      ) : (
        <>
          <div className="@container">
            <ul className="divide-y divide-rule-subtle @3xl:hidden" aria-label="AI calls" data-testid="cost-log-lines">
              {rows.map((r) => <CallLines key={r.id} row={r} />)}
            </ul>
            <div className="hidden @3xl:block">
          <DataTable
            data={rows}
            columns={columns}
            getRowId={(r) => r.id}
            sorting={sorting}
            onSortingChange={onSortingChange}
            density="compact"
            ariaLabel="AI calls"
            className="overflow-visible border-0!"
          />
            </div>
          </div>
          {capped && (
            <p className="text-3xs text-fg-faint px-1">
              Only the first 5,000 matches are listed. Search for something narrower.
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-2xs text-fg-muted tabular-nums">
              Page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-1">
              <Btn kind="open" glyph="none"
                size="sm"
                variant="ghost"
                disabled={page <= 1}
                onClick={() => updateParams({ log_page: String(page - 1) })}
              >
                Previous
              </Btn>
              <Btn kind="open" glyph="none"
                size="sm"
                variant="ghost"
                disabled={page >= totalPages}
                onClick={() => updateParams({ log_page: String(page + 1) })}
              >
                Next
              </Btn>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
