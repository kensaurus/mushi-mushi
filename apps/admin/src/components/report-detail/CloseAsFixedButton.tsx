/**
 * FILE: apps/admin/src/components/report-detail/CloseAsFixedButton.tsx
 * PURPOSE: "Close as fixed" in the bug page's status bar when its fix PR closed
 *          without merging (P-SBC2, live walk 2026-12-04). The bar said "or
 *          close the bug" with no button; the only close was the Status select
 *          further down, which had no place for the evidence, so a second step
 *          (a team note) carried it. This asks "How was it fixed?" in the same
 *          dialog, through the same PATCH as "It is fixed: close" (ADR 0104).
 *          The same button is shown once a folded batch has merged (ADR 0139,
 *          report 17d139cb). While that batch is still open the report stays
 *          in Fixing and this button is not offered.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { FixedHowField } from '../reports/FixedHowField'
import { closeReport } from '../fixes/AgentVerdictChoices'
import { useToast } from '../../lib/toast'

export function CloseAsFixedButton({ reportId, onDone }: { reportId: string; onDone: () => void }) {
  const toast = useToast()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [fixedHow, setFixedHow] = useState('')

  const close = async () => {
    setBusy(true)
    const res = await closeReport(reportId, 'fixed', fixedHow.trim())
    setBusy(false)
    setAsking(false)
    if (res.ok) toast.success(res.message)
    else toast.error(res.message)
    if (res.warning) toast.error(res.warning)
    onDone()
  }

  return (
    <>
      <Btn kind="send" size="sm" variant="ghost" className="shrink-0" onClick={() => setAsking(true)} data-testid="bug-state-close-fixed">
        Close as fixed
      </Btn>
      {asking ? (
        <ConfirmDialog confirmKind="send"
          title="It is fixed: close"
          body="Closes this bug as fixed and tells its reporter. Check your app first."
          confirmLabel="Close as fixed"
          loading={busy}
          onCancel={() => {
            if (!busy) setAsking(false)
          }}
          onConfirm={() => void close()}
        >
          <FixedHowField value={fixedHow} onChange={setFixedHow} />
        </ConfirmDialog>
      ) : null}
    </>
  )
}
