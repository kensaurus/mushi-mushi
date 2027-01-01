/**
 * FILE: apps/admin/src/components/reports/RunBand.tsx
 * PURPOSE: Above the next bug, what the person just decided about the one before (useNeedsYouRun): a started
 *          fix with Stop, a close with Reopen, a merge. A merge can't be taken back here, so it offers nothing.
 */

import { useEffect, useState } from 'react'
import type { BugDecision } from '../../lib/bugPane'
import { reopenInRun } from '../../lib/needsYouRun'
import { fixNoticesComeHere } from '../../lib/noticeSettings'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { ReopenButton } from '../report-detail/ReopenButton'
import { StopFixButton } from '../report-detail/StopFixButton'
import { StatusMark } from '../signal/StatusMark'

/** Null: the page that decided says it itself. */
export function decisionWords({ kind, app, line }: BugDecision): string | null {
  const where = app ? ` for ${app}` : ''
  if (kind === 'fix') return `Fix started${where}.`
  if (kind === 'merged') return `Merged${where}.`
  if (kind === 'closed') return line || 'Closed.'
  return null
}

export function RunBand({ decision, onGone }: { decision: BugDecision; onGone: () => void }) {
  const toast = useToast()
  const fix = decision.kind === 'fix'
  const [notice, setNotice] = useState(false)
  useEffect(() => {
    if (!fix) return
    let live = true
    void fixNoticesComeHere().then((yes) => { if (live) setNotice(yes) })
    return () => { live = false }
  }, [fix])

  const reopen = async (reason?: string) => {
    // The bug on the screen may be another app's: this request names no app, the bug does.
    const res = await apiFetch(`/v1/admin/reports/${encodeURIComponent(decision.reportId)}`, { method: 'PATCH', body: JSON.stringify({ status: 'reopened', ...(reason ? { note: reason } : {}) }), scope: 'enumeration' })
    if (!res.ok) {
      toast.error('Not reopened', res.error?.message ?? 'Try again in a minute.')
      return false
    }
    reopenInRun(decision.reportId)
    toast.success('Reopened', 'It is back in what needs you.')
    onGone()
    return true
  }

  return (
    <div className="flex min-h-11 items-center gap-x-3 border-b border-rule-subtle bg-surface-overlay px-4 py-1.5 text-sm" data-testid="run-band">
      <StatusMark status={fix ? 'running' : 'passed'} size={12} />
      <p role="status" className="min-w-0 flex-1 text-pretty wrap-break-word">
        <strong className="font-semibold text-fg">{decisionWords(decision)}</strong>
        {notice ? <span className="text-fg-secondary"> You get a notice when it is ready.</span> : null}
      </p>
      {fix && decision.dispatchId ? <StopFixButton target={{ kind: 'dispatch', id: decision.dispatchId }} onDone={(stopped) => { if (stopped) onGone() }} /> : null}
      {decision.kind === 'closed' ? <ReopenButton onReopen={reopen} /> : null}
    </div>
  )
}
