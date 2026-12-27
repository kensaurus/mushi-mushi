/**
 * FILE: apps/admin/src/components/fixes/TriedIt.tsx
 * PURPOSE: The question after a fix is live: does it work now? Two answers, "It works now" (the bug is
 *          confirmed) and "It came back" (the bug is open again). Newcomers looked for this and found no button
 *          (test of 2026-12-27, task "I tried it and it works").
 *
 *          Both buttons weigh the same: the answer is the person's, not ours (N6). The bug changes only after the
 *          server said yes, and a refusal shows the server's reason. Nobody who may only look sees the buttons.
 */

import { useState } from 'react'
import { CONFIRMED_WORD } from '../../lib/doneWords'
import type { FixQueueRow } from '../../lib/fixQueue'
import { apiFetch } from '../../lib/supabase'
import { useEntitlements } from '../../lib/useEntitlements'
import { Btn } from '../ui'

type Answer = 'verified' | 'reopened'

const SAID: Record<Answer, string> = {
  verified: 'Confirmed: it works.',
  reopened: 'It is open again and back in your bugs.',
}

/** A live fix that nobody has confirmed. */
export function canSayIfItWorks(row: Pick<FixQueueRow, 'bug_state'>): boolean {
  return row.bug_state.state === 'live' && row.bug_state.label !== CONFIRMED_WORD
}

export function TriedIt({ reportId, onChanged, onBug = false }: {
  reportId: string
  onChanged: () => void
  /** On the bug's own page: "Reopen", with its reason, stands in the state bar there already. */
  onBug?: boolean
}) {
  const { canEditProject } = useEntitlements()
  const [busy, setBusy] = useState<Answer | null>(null)
  const [said, setSaid] = useState<Answer | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  if (!canEditProject) return null

  async function answer(status: Answer) {
    if (busy) return
    setBusy(status)
    setRefused(null)
    const res = await apiFetch(`/v1/admin/reports/${encodeURIComponent(reportId)}`, { method: 'PATCH', body: JSON.stringify({ status }) })
    setBusy(null)
    if (!res.ok) {
      setRefused(res.error?.message ?? 'No answer came back, so it may not be saved. Open the bug to check.')
      return
    }
    setSaid(status)
    onChanged()
  }

  if (said) return <p role="status" className="text-base font-semibold text-fg" data-testid="tried-it-said">{SAID[said]}{onBug ? '' : ' Pressed the wrong one? Open the bug to change it.'}</p>
  return (
    <div data-testid="tried-it">
      <p className="mb-2 text-base leading-snug text-fg">{onBug ? 'Try it in your app. If it works now, say so: whoever reported it hears your answer. If not, reopen the bug.' : 'Try it in your app. Does it work now? Whoever reported it hears your answer.'}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Btn kind="save" size="sm" variant="ghost" loading={busy === 'verified'} disabled={busy !== null} onClick={() => void answer('verified')} data-testid="tried-it-works">It works now</Btn>
        {onBug ? null : <Btn kind="send" glyph="undo" size="sm" variant="ghost" loading={busy === 'reopened'} disabled={busy !== null} onClick={() => void answer('reopened')} data-testid="tried-it-back">It came back</Btn>}
      </div>
      {refused ? <p role="alert" className="mt-2 text-sm font-medium text-danger-foreground">{refused}</p> : null}
    </div>
  )
}
