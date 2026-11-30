/**
 * FILE: apps/admin/src/components/reports/SignalsList.tsx
 * PURPOSE: The Bugs page's Signals tab (ADR 0075 §7). Machine guesses (a
 *          code-audit finding, a rage or dead click from Sentry) sit here,
 *          apart from people's reports. Each row has one main button,
 *          "Promote to bug", and a quiet "Dismiss". No Fix button: a guess is
 *          not diagnosed or counted until a person promotes it. A guess
 *          leaves this tab 14 days after it arrived (the row is kept).
 *
 * Measured on glot.it (30 days to 2026-11-30): the code audit filed 393
 * reports and 136 were dismissed, against 1 report from a person.
 */

import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { usePageData } from '../../lib/usePageData'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { usePromoteSignal } from '../../lib/promoteSignal'
import { reportDetailPath } from '../../lib/reportUrl'
import { Btn, EmptyState } from '../ui'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { PageLoadError } from '../PageLoadError'
import type { ReportRow } from './types'

const SIGNALS_PAGE_SIZE = 50
const DAY_MS = 86_400_000

/** Where a guess came from, in a few words. @internal Exported for tests. */
export function signalOrigin(row: Pick<ReportRow, 'source' | 'description'>): string {
  if (row.source === 'code_audit') return 'Code audit'
  const head = (row.description ?? '').slice(0, 10).toLowerCase()
  if (head.startsWith('rage')) return 'Rage clicks (Sentry)'
  if (head.startsWith('dead')) return 'Dead clicks (Sentry)'
  return 'Guess'
}

/** "Leaves in 3 days", "Leaves today". @internal Exported for tests. */
export function leavesIn(expiresAt: string | null | undefined, now = Date.now()): string | null {
  const t = Date.parse(expiresAt ?? '')
  if (!Number.isFinite(t)) return null
  const days = Math.ceil((t - now) / DAY_MS)
  if (days <= 0) return 'Leaves today'
  return days === 1 ? 'Leaves tomorrow' : `Leaves in ${days} days`
}

function headline(row: ReportRow): string {
  return (row.title ?? row.summary ?? row.description ?? '').split('\n')[0]!.trim() || 'Untitled'
}

interface Props {
  /** The page's fetch scope (combinedFetchScope). */
  scope: 'enumeration' | 'project'
  enabled: boolean
  /** After a promote or dismiss, so the tab counts refresh. */
  onChanged: () => void
}

export function SignalsList({ scope, enabled, onChanged }: Props) {
  const toast = useToast()
  const path = `/v1/admin/reports?kind=signals&status=open&sort=created_at&dir=desc&limit=${SIGNALS_PAGE_SIZE}`
  const { data, loading, error, reload } = usePageData<{ reports: ReportRow[]; total: number }>(enabled ? path : null, {
    deps: [scope],
    scope,
  })
  const changed = useCallback(() => {
    reload()
    onChanged()
  }, [reload, onChanged])
  const { promote, busyId } = usePromoteSignal(changed)
  const [dismissingId, setDismissingId] = useState<string | null>(null)

  const dismiss = useCallback(
    async (row: ReportRow) => {
      setDismissingId(row.id)
      // A guess has no reporter to tell. A check's wrong guess is a false alarm (a silent close).
      const res = await apiFetch(`/v1/admin/reports/${encodeURIComponent(row.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'dismissed', ...(row.source === 'code_audit' ? { closed_reason: 'false_alarm' } : {}) }),
      })
      setDismissingId(null)
      if (res.ok) {
        toast.success('Dismissed', 'To undo it, open it and change its status.')
        changed()
      } else {
        toast.error('Could not dismiss it', 'Nothing was changed. Try again in a moment.')
      }
    },
    [toast, changed],
  )

  if (loading) return <TableSkeleton rows={5} columns={3} showFilters={false} label="Loading signals" />
  if (error) return <PageLoadError error={error} resource="signals" onRetry={reload} />

  const rows = data?.reports ?? []
  const total = data?.total ?? 0

  return (
    <section aria-label="Signals" data-testid="mushi-signals">
      <p className="mb-3 text-sm text-fg-secondary text-pretty">
        Mushi Mushi guessed these on its own: code-audit findings and rage clicks. Nobody reported them. They are
        not diagnosed or counted until you promote one, and each leaves after 14 days.
      </p>
      {rows.length === 0 ? (
        <EmptyState title="No signals." description="Guesses Mushi Mushi makes on its own show up here for 14 days." />
      ) : (
        <ul className="divide-y divide-edge-subtle rounded-md border border-edge-subtle bg-surface-raised">
          {rows.map((row) => {
            const leaves = leavesIn(row.signal_expires_at)
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5" data-testid="mushi-signal-row">
                <div className="min-w-0 flex-1">
                  <Link
                    to={reportDetailPath(row.id, row.project_id)}
                    className="block truncate text-sm font-medium text-fg hover:underline"
                  >
                    {headline(row)}
                  </Link>
                  <p className="text-xs text-fg-muted">
                    {[signalOrigin(row), row.project_name, leaves].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <Btn
                  size="sm"
                  intent="triage"
                  loading={busyId === row.id}
                  disabled={busyId != null}
                  onClick={() => void promote(row.id)}
                  data-testid="mushi-signal-promote"
                >
                  Promote to bug
                </Btn>
                <Btn
                  size="sm"
                  intent="neutral"
                  loading={dismissingId === row.id}
                  disabled={dismissingId != null}
                  onClick={() => void dismiss(row)}
                  data-testid="mushi-signal-dismiss"
                >
                  Dismiss
                </Btn>
              </li>
            )
          })}
        </ul>
      )}
      {total > rows.length && (
        <p className="mt-2 text-xs text-fg-muted">
          Showing the newest {rows.length} of {total}.
        </p>
      )}
    </section>
  )
}
