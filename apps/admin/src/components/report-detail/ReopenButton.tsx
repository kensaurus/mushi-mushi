/**
 * FILE: apps/admin/src/components/report-detail/ReopenButton.tsx
 * PURPOSE: Reopen a closed bug: on its page (BugStateBar), and beside the note about a close on a phone
 *          (RunBand). Its reporter is told, so it asks first.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { Textarea } from '../ui/forms'

export function ReopenButton({ onReopen }: { onReopen: (reason?: string) => void }) {
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  return (
    <>
      <Btn kind="send" glyph="undo" size="sm" variant="ghost" className="shrink-0" onClick={() => setAsking(true)} data-testid="bug-state-reopen">
        Reopen
      </Btn>
      {asking ? (
        <ConfirmDialog confirmKind="send"
          title="Reopen this bug?"
          body="It goes back on the open list, and its reporter is told it is being looked at again."
          confirmLabel="Reopen"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false)
            onReopen(reason.trim() || undefined)
            setReason('')
          }}
        >
          <Textarea
            label="Why (optional, a team note)"
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
            maxLength={4000}
            rows={2}
            data-testid="bug-state-reopen-reason"
          />
        </ConfirmDialog>
      ) : null}
    </>
  )
}
