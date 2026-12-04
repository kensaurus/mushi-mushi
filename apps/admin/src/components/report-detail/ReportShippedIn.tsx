/**
 * The bug page's line for a fix whose PR closed without merging because its
 * change shipped in another PR, such as a batch folded by hand (F1,
 * 2026-12-04). Before the link: the "Shipped in PR #" form for the report's
 * newest PR, whatever the report's status (a report marked fixed by hand had
 * no way to say which PR shipped it). After: "Shipped in PR #N ↗".
 */

import { ShippedInForm, ShippedInLink } from '../fixes/ShippedInForm'
import { reportShippedIn } from '../../lib/shippedIn'
import type { ReportFixAttempt } from './types'

export function ReportShippedIn({ attempts, onLinked }: { attempts: ReportFixAttempt[] | null | undefined; onLinked: () => void }) {
  const { shipped, linkable } = reportShippedIn(attempts)
  if (shipped) {
    return (
      <p className="mb-3 text-xs text-fg-secondary" data-testid="report-shipped-in">
        <ShippedInLink fix={shipped} testId="report-shipped-in-pr" />
      </p>
    )
  }
  if (!linkable) return null
  return (
    <div className="mb-3 rounded-md border border-edge-subtle bg-surface-raised px-3 pb-2.5" id="report-shipped-in">
      <ShippedInForm fixId={linkable.id} prNumber={linkable.pr_number} onLinked={onLinked} variant="ghost" testIdPrefix="report" />
    </div>
  )
}
