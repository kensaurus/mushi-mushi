/**
 * What stands where a page's numbers go while they have not been read: being read, or not readable
 * with one Retry. Never the empty default, which reads as an answer ("Reporter updates are off",
 * "0 failed", "Choose an app") on a page that simply does not know yet.
 */

import { Btn } from './forms'
import { PageStatus } from './page-status'

export function NumbersUnread({ what, failed, onRetry }: {
  /** Finishes "Reading …" and "Could not read …", e.g. "the queue numbers". */
  what: string
  failed: boolean
  onRetry: () => void
}) {
  return (
    <PageStatus
      ariaLabel="Page status"
      tone="neutral"
      sentence={failed ? `Could not read ${what}.` : `Reading ${what}…`}
      action={failed ? <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRetry}>Retry</Btn> : undefined}
      data-testid="numbers-unread"
    />
  )
}
