/**
 * FILE: apps/admin/src/components/security/AcceptReasonDialog.tsx
 * PURPOSE: "Meant to be this way?" for one finding: a button in its row, the reason asked in a
 *          dialog (console IA r13: a status view holds no form; the decision opens on request).
 */

import { useState } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { Btn, Input } from '../ui'

export function AcceptReasonButton({ busy, placeholder, covers, onAccept, 'data-testid': testId }: { busy: boolean; placeholder: string; covers?: string | null; onAccept: (reason: string) => void; 'data-testid'?: string }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const why = reason.trim()
  return (
    <span className="inline-flex" data-testid={testId}>
      <Btn kind="save" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(true)}>
        Meant to be this way?
      </Btn>
      {open && (
        <ConfirmDialog confirmKind="save"
          title="Meant to be this way?"
          body={covers ? `${covers} Reopen it under Closed to undo.` : 'Accepted for this app, it is never filed again. Reopen it under Closed to undo.'}
          confirmLabel="Accept for this app"
          confirmDisabled={busy || !why}
          onConfirm={() => {
            setOpen(false)
            onAccept(why)
          }}
          onCancel={() => setOpen(false)}
        >
          <Input label="Why (kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder={placeholder} data-testid="accept-reason" />
        </ConfirmDialog>
      )}
    </span>
  )
}
