/**
 * FILE: apps/admin/src/components/fixes/AgentVerdictChoices.tsx
 * PURPOSE: The decision on a Fixes queue row where the coding agent answered
 *          instead of opening a PR (bug_state.agent_verdict): "It is fixed:
 *          close", "Not a code bug", "Send to my worker", right on the row.
 *          21 of 30 "Needs you" rows read "the coding agent says a person
 *          must decide this", and each had to be opened to act (live walk
 *          2026-12-01, item 28).
 *
 *          Closing tells the reporter, so it asks first. Sending puts the bug
 *          at the top of your own worker's queue for this app; the button is
 *          hidden when you have no worker for it.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { SendToWorkerButton } from '../pipeline/SendToWorkerButton'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'

type Close = 'fixed' | 'dismissed'

const ASK: Record<Close, { title: string; body: string; label: string }> = {
  fixed: {
    title: 'It is fixed: close',
    body: 'Closes this bug as fixed and tells its reporter. Check your app first.',
    label: 'Close as fixed',
  },
  dismissed: {
    title: 'Not a code bug',
    body: 'Closes this bug as not a code bug and tells its reporter. Nothing runs on it again unless someone reopens it.',
    label: 'Close it',
  },
}

/** PATCH the report's status (the report page's own close route). */
async function closeReport(reportId: string, status: Close): Promise<{ ok: boolean; message: string }> {
  const res = await apiFetch<unknown>(`/v1/admin/reports/${encodeURIComponent(reportId)}`, { method: 'PATCH', body: JSON.stringify({ status }) })
  return res.ok ? { ok: true, message: status === 'fixed' ? 'Closed as fixed; its reporter is told.' : 'Closed; its reporter is told.' } : { ok: false, message: res.error?.message ?? 'The bug was not closed.' }
}

export function AgentVerdictChoices({ reportId, projectId, verdict, onDone, lead = true }: { reportId: string; projectId: string | null; verdict: string; onDone: () => void; /** Whether this row holds the section's one primary action (ADR 0099). */ lead?: boolean }) {
  const toast = useToast()
  const [asking, setAsking] = useState<Close | null>(null)
  const [busy, setBusy] = useState(false)
  // "Already fixed" leads with closing it as fixed; every other answer with "Not a code bug".
  const order: Close[] = verdict === 'already_fixed' ? ['fixed', 'dismissed'] : ['dismissed', 'fixed']

  const close = async (status: Close) => {
    setBusy(true)
    const res = await closeReport(reportId, status)
    setBusy(false)
    setAsking(null)
    if (res.ok) toast.success(res.message)
    else toast.error(res.message)
    onDone()
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="fixes-queue-decide">
      {order.map((status, i) => (
        <Btn key={status} size="sm" variant={i === 0 && lead ? 'primary' : 'ghost'} disabled={busy} onClick={() => setAsking(status)} data-testid={`fixes-queue-decide-${status}`}>
          {ASK[status].title}
        </Btn>
      ))}
      {projectId && <SendToWorkerButton projectId={projectId} reportIds={[reportId]} data-testid="fixes-queue-decide-worker" />}
      {asking && (
        <ConfirmDialog
          title={ASK[asking].title}
          body={ASK[asking].body}
          confirmLabel={ASK[asking].label}
          loading={busy}
          onCancel={() => setAsking(null)}
          onConfirm={() => close(asking)}
        />
      )}
    </div>
  )
}
