/**
 * FILE: apps/admin/src/components/report-detail/CloseAsFixedButton.tsx
 * PURPOSE: The bug page's status bar when its fix PR closed without merging (P-SBC2, live walk
 *          2026-12-04): a way to close the bug from the bar.
 *
 *          Review r4 P2-10b (2026-12-15): it was the page's loudest button, "Close as fixed", on a bug
 *          whose fix never merged and that nobody reproduced. Closing on no evidence is now the quiet
 *          "Close without proof": it closes the bug as not reproduced (status dismissed), so it counts
 *          under N3 as closed without a fix, never as fixed. A bug that was fixed elsewhere is closed
 *          as fixed from the close menu, which asks how it was fixed (the evidence).
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { ReportCloseDialog } from './ReportCloseDialog'

export function CloseAsFixedButton({ reportId, onDone }: { reportId: string; onDone: () => void }) {
  const [asking, setAsking] = useState(false)
  return (
    <>
      <Btn kind="quiet" size="sm" variant="ghost" className="shrink-0" onClick={() => setAsking(true)} data-testid="bug-state-close-without-proof">
        Close without proof
      </Btn>
      {asking ? (
        <ReportCloseDialog
          reportId={reportId}
          kind="not_reproducible"
          onCancel={() => setAsking(false)}
          onClosed={() => {
            setAsking(false)
            onDone()
          }}
        />
      ) : null}
    </>
  )
}
