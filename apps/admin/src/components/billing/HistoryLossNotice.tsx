/**
 * FILE: apps/admin/src/components/billing/HistoryLossNotice.tsx
 * PURPOSE: Before a team moves to a plan that keeps reports for less time, or cancels: how many
 *          reports would be deleted, when, and a button to save them first.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { downloadData } from '../settings/CloseAccountCard'
import { useToast } from '../../lib/toast'
import type { HistoryLoss } from './types'

interface Props {
  loss: HistoryLoss | null | undefined
  projectId: string
  /** How the sentence starts: "Builder", or "If you cancel, the team moves to Free, which". */
  subject: string
  /** When the deletion happens: "tonight", "the night after 12 Jan 2027". */
  when: string
}

export function HistoryLossNotice({ loss, projectId, subject, when }: Props) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  // Nothing would be deleted: nothing to say.
  if (!loss || loss.reports === 0) return null

  const save = async () => {
    setBusy(true)
    const problem = await downloadData(projectId).catch(() => 'Check your connection and try again.')
    setBusy(false)
    if (problem) toast.error('Your reports were not downloaded', problem)
    else toast.success('Download started', 'Screenshot links in the file work for one hour.')
  }

  const which = loss.reports === null ? 'Older reports are' : loss.reports === 1 ? '1 older report is' : `Up to ${loss.reports.toLocaleString()} older reports are`
  return (
    <div className="space-y-1.5 text-xs text-fg-secondary" data-testid="history-loss">
      <p>
        {subject} keeps reports for {loss.keeps_days} days. <strong className="text-fg">{which} deleted {when}.</strong> This cannot be undone.
      </p>
      <Btn kind="bring" glyph="download" size="sm" variant="ghost" loading={busy} onClick={() => void save()}>
        Download my reports first
      </Btn>
    </div>
  )
}
