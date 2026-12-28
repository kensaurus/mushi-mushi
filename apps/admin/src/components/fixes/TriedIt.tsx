/**
 * FILE: apps/admin/src/components/fixes/TriedIt.tsx
 * PURPOSE: The question after a fix: does it work now? Where nothing shows that one shipped, it asks only whether the
 *          bug still happens. Two answers, "It works now" (the bug is
 *          confirmed) and "It came back" (the bug is open again). Newcomers looked for this and found no button
 *          (test of 2026-12-27, task "I tried it and it works").
 *
 *          Both buttons weigh the same: the answer is the person's, not ours (N6). The bug changes only after the
 *          server said yes, and a refusal shows the server's reason. The answer is said in a toast with a link to the
 *          bug: the list is read again at once, and this question leaves the page with it. Nobody who may only look sees the buttons.
 */

import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { BugState } from '../../lib/bugState'
import { CONFIRMED_WORD } from '../../lib/doneWords'
import { useFixGate } from '../../lib/fixGate'
import type { FixQueueRow } from '../../lib/fixQueue'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { Btn } from '../ui'

type Answer = 'verified' | 'reopened'

/** The buttons wait this long after they appear. A list that moves on puts the next bug's buttons where these were, and
 *  a press meant for this bug would answer for one nobody tried, and tell its reporter. */
const SETTLE_MS = 700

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
 * is often not known (an app without deploy news never says), so this goes by the status.
 */
export function fixedNotConfirmed(bug: { status: string; bug_state?: Pick<BugState, 'label'> | null }): boolean {
  return bug.status === 'fixed' && bug.bug_state?.label !== CONFIRMED_WORD
}

/** Where the bug stands (server bug-state.ts); undefined from an older server. */
type Stands = BugState['state'] | undefined

/** The question itself. On the bug's page it stands in the state bar, over the two buttons. It speaks of a fix only where the server saw one ship. */
export function tryItLine(stands: Stands): string {
  const ask = stands === 'live' ? 'Try it in your app. Does it work now?' : stands === 'merged' ? 'Once the fix is live, try it in your app. Does it work now?' : 'Does this still happen in your app?'
  return `${ask} Your answer can reach the person who reported it.`
}

export function TriedIt({ reportId, projectId, onChanged, bugPath, stands }: {
  reportId: string
  /** The bug's own app: under All apps the server looks only in the app you are in unless it is named. */
  projectId: string | null | undefined
  stands: Stands
  onChanged: () => void
  /** The bug's page. Left out on that page itself: there it is only the button, beside "Reopen" in the state bar. */
  bugPath?: string
}) {
  const gate = useFixGate(projectId)
  const [busy, setBusy] = useState<Answer | null>(null)
  const [saved, setSaved] = useState(false)
  const [settled, setSettled] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const toast = useToast()
  const navigate = useNavigate()
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [])
  if (gate !== 'can') return null
  const shut = !settled || busy !== null || saved

  async function answer(status: Answer) {
    if (shut) return
    setBusy(status)
    setRefused(null)
    const res = await apiFetch(`/v1/admin/reports/${encodeURIComponent(reportId)}${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`, { method: 'PATCH', body: JSON.stringify({ status }) })
    setBusy(null)
    if (!res.ok) {
      setRefused(res.error?.message ?? 'No answer came back, so it may not be saved. Open the bug to check.')
      return
    }
    setSaved(true)
    if (bugPath) toast.success(SAID[status], 'Pressed the wrong one? Open the bug to change it.', { label: 'Open the bug', onClick: () => navigate(bugPath) })
    else toast.success(SAID[status])
    onChanged()
  }

  const refusal = refused ? <p role="alert" className="mt-2 basis-full text-sm font-medium text-danger-foreground">{refused}</p> : null
  const works = <Btn kind="save" size="sm" variant="ghost" className="phone:min-h-11" loading={busy === 'verified'} disabled={shut} onClick={() => void answer('verified')} data-testid="tried-it-works">It works now</Btn>
  if (!bugPath) return <>{works}{refusal}</>
  return (
    <div data-testid="tried-it">
      <p className="mb-2 text-base leading-snug text-fg">{tryItLine(stands)}</p>
      <div className="flex flex-wrap items-center gap-2">
        {works}
        <Btn kind="send" glyph="undo" size="sm" variant="ghost" className="phone:min-h-11" loading={busy === 'reopened'} disabled={shut} onClick={() => void answer('reopened')} data-testid="tried-it-back">{stands === 'live' || stands === 'merged' ? 'It came back' : 'It still happens'}</Btn>
      </div>
      {refusal}
    </div>
  )
}
