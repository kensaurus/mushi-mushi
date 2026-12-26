/**
 * FILE: apps/admin/src/components/reports/CopyPromptButton.tsx
 * PURPOSE: The prompt for a coding agent, copied from a list's side pane (Bugs, Fixes): the same prompt as on
 *          the bug's own page. A row doesn't carry what it needs, so the click reads the report.
 */

import { btnClassName } from '../ui'
import { IconCopy } from '../icons'
import type { ReportDetail } from '../report-detail/types'
import { useCopyFixPromptOf } from '../report-detail/useCopyFixPrompt'

/** The one filled button's place in its row. */
export const LEAD_WIDTH = 'min-w-0 flex-1 max-sm:min-h-11'

export function CopyPromptButton({ reportId, loaded = null, lead }: {
  reportId: string
  /** The whole report, where it is already read. */
  loaded?: ReportDetail | null
  /** The filled first action; else outlined, and on a phone a row of its own at the end. */
  lead: boolean
}) {
  const { copy, state } = useCopyFixPromptOf(reportId, loaded)
  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-busy={state === 'reading' || undefined}
      data-button-strength={lead ? 'main' : undefined}
      data-testid="bug-copy-prompt"
      className={btnClassName({ variant: lead ? 'primary' : 'ghost', size: 'md', className: lead ? LEAD_WIDTH : 'phone:order-last phone:min-h-11 phone:basis-full' })}
    >
      <IconCopy size={14} />
      {state === 'reading' ? 'Copying…' : state === 'copied' ? 'Copied' : 'Copy the fix prompt'}
    </button>
  )
}
