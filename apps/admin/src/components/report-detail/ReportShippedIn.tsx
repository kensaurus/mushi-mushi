/**
 * The bug page's line for a fix whose PR closed without merging because its
 * change shipped in another PR, such as a batch folded by hand (F1,
 * 2026-12-04). Before the link: the "Shipped in PR #" form for the report's
 * newest PR, whatever the report's status (a report marked fixed by hand had
 * no way to say which PR shipped it). After: "Shipped in PR #N ↗".
 *
 * R11 (2026-12-07): when the batch the fix was folded into merged and Mushi
 * found none of the fix's lines in it, the bug asks "Did #N ship this fix?"
 * (bug-state link_shipped). Both answers are here: the form ("It shipped"), or
 * "It didn't ship", which moves the bug out of Fixing so it is never asked again.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { ShippedInForm, ShippedInLink } from '../fixes/ShippedInForm'
import { reportShippedIn } from '../../lib/shippedIn'
import { apiFetch } from '../../lib/supabase'
import { useMayChangeReport } from '../../lib/reportWrite'
import { useToast } from '../../lib/toast'
import { humanizeApiError } from '../../lib/humanizeApiError'
import type { ReportFixAttempt } from './types'
import { HelpNote } from '../ui/HelpNote'

/** The batch PR this report's fix was folded into, once it merged without the fix's lines; null otherwise. */
export function foldMergedOf(report: { status?: string | null; custom_metadata?: unknown }): number | null {
  if (report.status !== 'fixing') return null
  const meta = report.custom_metadata && typeof report.custom_metadata === 'object' ? (report.custom_metadata as Record<string, unknown>) : null
  const f = meta?.folded_into as { pr_number?: unknown; merged_at?: unknown } | null | undefined
  return f && typeof f.pr_number === 'number' && typeof f.merged_at === 'string' ? f.pr_number : null
}

export function ReportShippedIn({
  attempts,
  onLinked,
  reportId,
  foldMerged = null,
}: {
  attempts: ReportFixAttempt[] | null | undefined
  onLinked: () => void
  reportId?: string
  foldMerged?: number | null
}) {
  const toast = useToast()
  const mayChange = useMayChangeReport()
  const [busy, setBusy] = useState(false)
  const { shipped, linkable } = reportShippedIn(attempts)
  if (shipped) {
    return (
      <p className="layout-section text-xs text-fg-secondary" data-testid="report-shipped-in">
        <ShippedInLink fix={shipped} testId="report-shipped-in-pr" />
      </p>
    )
  }
  if (!linkable || !mayChange) return null

  const notShipped = async () => {
    if (!reportId) return
    setBusy(true)
    const res = await apiFetch(`/v1/admin/reports/${reportId}`, { method: 'PATCH', body: JSON.stringify({ status: 'classified' }) })
    setBusy(false)
    if (!res.ok) {
      toast.error('Not saved', humanizeApiError(res.error?.message ?? 'Request failed', res.error?.code)?.title ?? 'Try again in a moment.')
      return
    }
    onLinked()
  }

  return (
    <div className="layout-section" id="report-shipped-in">
      {foldMerged != null && reportId ? (
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-fg-secondary" data-testid="report-fold-merged">
          {/* The question these buttons answer stays visible (text walls round 3, regression fix). */}
          <span>{`Did #${foldMerged} ship this fix?`}</span>
          <HelpNote label="What each answer does">{` Yes marks the bug fixed. If it didn't ship, the bug goes back to Diagnosed.`}</HelpNote>
          <Btn kind="triage" size="sm" variant="ghost" loading={busy} onClick={() => void notShipped()} data-testid="report-fold-not-shipped">
            It didn't ship
          </Btn>
        </div>
      ) : null}
      <ShippedInForm fixId={linkable.id} prNumber={linkable.pr_number} suggested={reportId ? foldMerged : null} onLinked={onLinked} variant="ghost" testIdPrefix="report" />
    </div>
  )
}
