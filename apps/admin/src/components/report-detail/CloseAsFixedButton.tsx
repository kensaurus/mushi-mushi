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

const TEST_ID = { fixed: 'bug-state-close-as-fixed', not_reproducible: 'bug-state-close-without-proof', not_a_bug: 'bug-state-not-a-bug' } as const

/** `not_a_bug`: at the foot of a phone. `fixed`: a merge, or a merged batch, that could not be read as this bug's fix; its dialog asks how it was fixed. */
export function CloseAsFixedButton({ reportId, kind = 'not_reproducible', hasReporter, onDone, className = '' }: {
  reportId: string
  kind?: 'fixed' | 'not_reproducible' | 'not_a_bug'
  hasReporter?: boolean
  /** As ReportCloseDialog's onClosed. */
  onDone: (line: string) => boolean | void
  className?: string
}) {
  const [asking, setAsking] = useState(false)
  return (
    <>
      <Btn kind="quiet" size="sm" variant="ghost" className={`shrink-0 ${className}`} onClick={() => setAsking(true)} data-testid={TEST_ID[kind]}>
        {kind === 'not_reproducible' ? 'Close without proof' : REPORT_CLOSE_LABEL[kind]}
      </Btn>
      {asking ? (
        <ReportCloseDialog
          reportId={reportId}
          kind={kind}
          hasReporter={hasReporter}
          onCancel={() => setAsking(false)}
          onClosed={(line) => {
            setAsking(false)
            return onDone(line)
          }}
        />
      ) : null}
    </>
  )
}
