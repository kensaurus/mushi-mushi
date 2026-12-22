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
import { REPORT_CLOSE_LABEL, ReportCloseDialog } from './ReportCloseDialog'

/** `fixed`: a merge that could not be read as this bug's fix (outside-fix-proof.ts); its dialog asks how it was fixed. */
export function CloseAsFixedButton({ reportId, kind = 'not_reproducible', onDone }: { reportId: string; kind?: 'fixed' | 'not_reproducible'; onDone: () => void }) {
  const [asking, setAsking] = useState(false)
  return (
    <>
      <Btn kind="quiet" size="sm" variant="ghost" className="shrink-0" onClick={() => setAsking(true)} data-testid={kind === 'fixed' ? 'bug-state-close-as-fixed' : 'bug-state-close-without-proof'}>
        {kind === 'fixed' ? REPORT_CLOSE_LABEL.fixed : 'Close without proof'}
      </Btn>
      {asking ? (
        <ReportCloseDialog
          reportId={reportId}
          kind={kind}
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
