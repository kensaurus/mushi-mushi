/**
 * FILE: apps/admin/src/components/lessons/LessonApproveBar.tsx
 * PURPOSE: The bar above Rules in use while lessons wait for approval: tick
 *          rows (or all of them) and approve them in one request, then read
 *          the result in place: how many were approved, how many already
 *          were, and each one that was not, with why. An owner had 58 lessons
 *          waiting and one Approve button per row (2026-12-04).
 */

import { useState } from 'react'
import { Btn, Callout, Textarea } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { approveManyResultLines, type ApproveManyResult } from './lessonApproveMany'

interface Props {
  /** Ids of the waiting lessons the list shows. */
  waitingIds: readonly string[]
  selected: ReadonlySet<string>
  onSelectAll: (on: boolean) => void
  busy: boolean
  onApprove: (ids: string[]) => void
  /** The last bulk approval's result, shown until the next one. */
  result: ApproveManyResult | null
  /** Reject the chosen waiting lessons together, with an optional reason (2026-12-04). */
  onReject?: (ids: string[], reason: string | null) => void
  /** The last bulk rejection's result lines, shown until the next one. */
  rejectResult?: { tone: 'ok' | 'warn' | 'danger'; headline: string; failures: string[] } | null
}

export function LessonApproveBar({ waitingIds, selected, onSelectAll, busy, onApprove, result, onReject, rejectResult = null }: Props) {
  const [asking, setAsking] = useState<string[] | null>(null)
  const [rejecting, setRejecting] = useState<string[] | null>(null)
  const [reason, setReason] = useState('')
  const chosen = waitingIds.filter((id) => selected.has(id))
  const n = waitingIds.length
  const all = n > 0 && chosen.length === n
  const ids = chosen.length > 0 ? chosen : [...waitingIds]
  const label = chosen.length > 0 && !all ? `Approve ${chosen.length} selected` : `Approve all ${n} shown`
  const lines = rejectResult ?? (result ? approveManyResultLines(result) : null)

  return (
    <div className="mb-2 space-y-2">
      {/* One waiting lesson: its row has Approve, and Reject in its menu. */}
      {n > 1 && (
        <div
          role="region"
          aria-label="Approve waiting lessons"
          data-testid="lessons-approve-bar"
          // mushi-mushi-allowlist: hand-rolled surface (cn/template; not Card tile)
          className="panel-bleed sticky top-0 z-20 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-rule-subtle bg-brand-subtle px-4 py-2"
        >
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-fg-secondary hover:text-fg">
            <input
              type="checkbox"
              checked={all}
              ref={(el) => {
                if (el) el.indeterminate = chosen.length > 0 && !all
              }}
              onChange={() => onSelectAll(!all)}
              disabled={busy}
              aria-label={`Select all ${n} lessons waiting for approval`}
              className="h-3.5 w-3.5 rounded-sm border-edge bg-surface-raised accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-40"
              data-testid="lessons-select-all"
            />
            <span className="whitespace-nowrap">{chosen.length > 0 ? `${chosen.length} of ${n} selected` : `${n} waiting for approval`}</span>
          </label>
          <Btn kind="save" size="sm" loading={busy} disabled={busy} onClick={() => setAsking(ids)} data-testid="lessons-approve-many">
            {label}
          </Btn>
          {onReject && (
            <Btn kind="destructive" glyph="stop"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setReason('')
                setRejecting(ids)
              }}
              data-testid="lessons-reject-many"
            >
              {chosen.length > 0 && !all ? `Reject ${chosen.length} selected` : `Reject all ${n} shown`}
            </Btn>
          )}
          <span className="text-xs text-fg-muted">Read a lesson before you approve it: agents follow it when they diagnose and fix.</span>
        </div>
      )}
      {lines && (
        <Callout tone={lines.tone} role="status" data-testid="lessons-approve-result">
          <p className="text-xs text-fg">{lines.headline}</p>
          {lines.failures.length > 0 && (
            <ul className="mt-1 list-disc pl-4 text-xs text-fg-secondary">
              {lines.failures.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
        </Callout>
      )}
      {asking && (
        <ConfirmDialog confirmKind="save"
          title={`Approve ${asking.length} lesson${asking.length === 1 ? '' : 's'}`}
          body="Agents read approved lessons as advice when they diagnose and fix reports. A lesson whose text changes later waits for approval again."
          confirmLabel={`Approve ${asking.length}`}
          loading={busy}
          onConfirm={() => {
            onApprove(asking)
            setAsking(null)
          }}
          onCancel={() => setAsking(null)}
        />
      )}
      {rejecting && onReject && (
        <ConfirmDialog confirmKind="destructive"
          title={`Reject ${rejecting.length} lesson${rejecting.length === 1 ? '' : 's'}?`}
          body="Agents never read a rejected lesson. Each moves to Retired, where you can restore it."
          confirmLabel={`Reject ${rejecting.length}`}
          tone="danger"
          loading={busy}
          onConfirm={() => {
            onReject(rejecting, reason.trim() || null)
            setRejecting(null)
          }}
          onCancel={() => setRejecting(null)}
        >
          <Textarea label="Why (optional, kept in the audit log)" value={reason} maxLength={500} rows={2} onChange={(e) => setReason(e.target.value)} />
        </ConfirmDialog>
      )}
    </div>
  )
}
