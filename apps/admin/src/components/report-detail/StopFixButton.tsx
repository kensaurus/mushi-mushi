/**
 * FILE: apps/admin/src/components/report-detail/StopFixButton.tsx
 * PURPOSE: "Stop this fix" on the bug page while a coding agent works on the
 *          bug (report c87a84a3). It names one run when it is pressed (the
 *          worker's claim or the dispatch job) and stops that one through the
 *          route that already checks who may, so a fix started since, or a run
 *          on someone else's machine, is never stopped by it.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { apiFetch } from '../../lib/supabase'
import { stopRun, type WriteResult } from '../../lib/workers'
import { useToast } from '../../lib/toast'
import type { ReportDetail } from './types'

/** The one run Stop ends: a local worker's claim, or a dispatch job. */
export interface StopTarget {
  kind: 'run' | 'dispatch'
  id: string
}

/** What is running on the bug: this page's own dispatch first, then a worker's run, then the job the server names. */
export function stopTargetOf(report: Pick<ReportDetail, 'active_run' | 'active_dispatch'>, own: { status: string; dispatchId?: string }): StopTarget | null {
  if (own.dispatchId && (own.status === 'queued' || own.status === 'running')) return { kind: 'dispatch', id: own.dispatchId }
  if (report.active_run?.id) return { kind: 'run', id: report.active_run.id }
  return report.active_dispatch?.id ? { kind: 'dispatch', id: report.active_dispatch.id } : null
}

async function stop(target: StopTarget): Promise<WriteResult> {
  if (target.kind === 'run') return stopRun(target.id)
  const res = await apiFetch<{ message?: string }>(`/v1/admin/fixes/dispatches/${encodeURIComponent(target.id)}/cancel`, { method: 'POST', body: '{}' })
  return res.ok ? { ok: true, message: res.data?.message ?? 'Stopped.' } : { ok: false, message: res.error?.message ?? 'The fix was not stopped.' }
}

/** `onDone`: asked and answered; `stopped` is false when the server refused. */
export function StopFixButton({ target, onDone }: { target: StopTarget; onDone: (stopped: boolean) => void }) {
  const toast = useToast()
  // The run the person was asked about, kept while the page reads the bug again underneath.
  const [asking, setAsking] = useState<StopTarget | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <>
      <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" onClick={() => setAsking(target)} data-testid="bug-state-stop">
        Stop this fix
      </Btn>
      {asking ? (
        <ConfirmDialog
          confirmKind="destructive"
          title="Stop this fix"
          body="The coding agent stops and the bug stays open. You can start another fix."
          confirmLabel="Stop this fix"
          tone="danger"
          loading={busy}
          onCancel={() => setAsking(null)}
          onConfirm={async () => {
            setBusy(true)
            const res = await stop(asking)
            setBusy(false)
            setAsking(null)
            if (res.ok) toast.success(res.message)
            else toast.error(res.message)
            onDone(res.ok)
          }}
        />
      ) : null}
    </>
  )
}
