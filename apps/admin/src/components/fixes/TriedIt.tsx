/**
 * FILE: apps/admin/src/components/fixes/TriedIt.tsx
 * PURPOSE: The question after a fix is live: does it work now? Two answers, "It works now" (the bug is
 *          confirmed) and "It came back" (the bug is open again). Newcomers looked for this and found no button
 *          (test of 2026-12-27, task "I tried it and it works").
 *
 *          Both buttons weigh the same: the answer is the person's, not ours (N6). The bug changes only after the
 *          server said yes, and a refusal shows the server's reason. The answer is said in a toast with a link to the
 *          bug: the list is read again at once, and this question leaves the page with it. Nobody who may only look sees the buttons.
 */

import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { BugState } from '../../lib/bugState'
import { CONFIRMED_WORD } from '../../lib/doneWords'
import type { FixQueueRow } from '../../lib/fixQueue'
import { apiFetch } from '../../lib/supabase'
import { useEntitlements } from '../../lib/useEntitlements'
import { useToast } from '../../lib/toast'
import { Btn } from '../ui'

type Answer = 'verified' | 'reopened'

/** After an answer the list moves on, and the next bug's buttons stand where these were: a second press in this time
 *  would answer for a bug nobody tried, and tell its reporter. */
const SECOND_PRESS_MS = 1000
let lastSaved = { id: '', at: 0 }

const SAID: Record<Answer, string> = {
  verified: 'Confirmed: it works.',
  reopened: 'It is open again and back in your bugs.',
}

/** A live fix that nobody has confirmed. */
export function canSayIfItWorks(row: Pick<FixQueueRow, 'bug_state'>): boolean {
  return row.bug_state.state === 'live' && row.bug_state.label !== CONFIRMED_WORD
}

/**
 * A bug closed as fixed that nobody has confirmed: what the Live tab of Bugs holds. Whether the fix is in production
 * is often not known (the list never checks, and an app without deploy news never says), so this goes by the status.
 */
export function fixedNotConfirmed(bug: { status: string; bug_state?: Pick<BugState, 'label'> | null }): boolean {
  return bug.status === 'fixed' && bug.bug_state?.label !== CONFIRMED_WORD
}

/** The question itself. On the bug's page it stands in the state bar, over the two buttons. */
export function tryItLine(live: boolean): string {
  return `${live ? 'Try it in your app.' : 'Once the fix is live, try it in your app.'} Does it work now? If a person reported it, we tell them your answer.`
}

export function TriedIt({ reportId, onChanged, bugPath, live = true }: {
  reportId: string
  /** Mushi Mushi has seen the fix in production. */
  live?: boolean
  onChanged: () => void
  /** The bug's page. Left out on that page itself: there it is only the button, beside "Reopen" in the state bar. */
  bugPath?: string
}) {
  const { canEditProject } = useEntitlements()
  const [busy, setBusy] = useState<Answer | null>(null)
  const [saved, setSaved] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const toast = useToast()
  const navigate = useNavigate()
  if (!canEditProject) return null

  async function answer(status: Answer) {
    if (busy || saved || (lastSaved.id !== reportId && Date.now() - lastSaved.at < SECOND_PRESS_MS)) return
    setBusy(status)
    setRefused(null)
    const res = await apiFetch(`/v1/admin/reports/${encodeURIComponent(reportId)}`, { method: 'PATCH', body: JSON.stringify({ status }) })
    setBusy(null)
    if (!res.ok) {
      setRefused(res.error?.message ?? 'No answer came back, so it may not be saved. Open the bug to check.')
      return
    }
    setSaved(true)
    lastSaved = { id: reportId, at: Date.now() }
    if (bugPath) toast.success(SAID[status], 'Pressed the wrong one? Open the bug to change it.', { label: 'Open the bug', onClick: () => navigate(bugPath) })
    else toast.success(SAID[status])
    onChanged()
  }

  const refusal = refused ? <p role="alert" className="mt-2 basis-full text-sm font-medium text-danger-foreground">{refused}</p> : null
  const works = <Btn kind="save" size="sm" variant="ghost" className="phone:min-h-11" loading={busy === 'verified'} disabled={busy !== null || saved} onClick={() => void answer('verified')} data-testid="tried-it-works">It works now</Btn>
  if (!bugPath) return <>{works}{refusal}</>
  return (
    <div data-testid="tried-it">
      <p className="mb-2 text-base leading-snug text-fg">{tryItLine(live)}</p>
      <div className="flex flex-wrap items-center gap-2">
        {works}
        <Btn kind="send" glyph="undo" size="sm" variant="ghost" className="phone:min-h-11" loading={busy === 'reopened'} disabled={busy !== null || saved} onClick={() => void answer('reopened')} data-testid="tried-it-back">It came back</Btn>
      </div>
      {refusal}
    </div>
  )
}
