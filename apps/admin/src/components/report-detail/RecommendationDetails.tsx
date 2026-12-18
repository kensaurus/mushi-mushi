/**
 * FILE: apps/admin/src/components/report-detail/RecommendationDetails.tsx
 * PURPOSE: The bug page's quiet extras when the server's one status
 *          (bug_state, BugStateBar) owns the status line and the main button.
 *
 * Live walk 2026-12-01 (W6/U3/U9): one bug page said "Fix failed", "Stuck:
 * the review asked for changes" and "A fix is in progress · 2326m elapsed"
 * at once, offered three buttons for one retry, showed the raw error three
 * times, and drew a green Merge inside a red "Stuck · Failing" block.
 *
 *   - RecommendationDetails: the recommendation card's detail, closed under
 *     "Details". No title (that is a status) and no dispatch buttons (the bar
 *     has the one); the raw text and the quiet links stay. It keeps the
 *     #report-next-step anchor the bar's "See why" jumps to.
 *   - MergeHoldNote: Merge, disabled, with the reason the PR is not ready.
 */

import { Btn } from '../ui'
import type { Recommendation } from './deriveRecommendation'

export function RecommendationDetails({ recommendation, dispatchAction }: { recommendation: Recommendation; dispatchAction: () => void }) {
  // A card that only repeats the triage row (or the bar's own no-code line) adds nothing here either.
  if (recommendation.repeatsTriageBar) return null
  const actions = (recommendation.actions ?? []).filter((a) => a.onClick !== dispatchAction)
  if (!recommendation.description && actions.length === 0) return null
  return (
    <details id="report-next-step" className="layout-section group/next scroll-mt-20 text-xs" data-testid="report-next-step-details">
      <summary className="cursor-pointer list-none font-medium text-fg-secondary hover:text-fg">
        <span className="inline-block transition-transform group-open/next:rotate-90" aria-hidden="true">▸</span> Details
      </summary>
      {recommendation.description ? (
        <p className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap text-xs text-fg-secondary wrap-anywhere" data-testid="report-next-step-detail-text">
          {recommendation.description}
        </p>
      ) : null}
      {actions.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {actions.map((a) => (
            <Btn kind={a.to || a.href ? 'open' : (a.kind ?? 'fix')} key={a.label} size="sm" variant="ghost" to={a.to} href={a.href} onClick={a.onClick} disabled={a.disabled}>
              {a.label}
            </Btn>
          ))}
        </div>
      ) : null}
    </details>
  )
}

export function MergeHoldNote({ reason }: { reason: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="report-merge-held">
      <Btn kind="send" glyph="merge" size="sm" variant="ghost" disabled title={reason}>
        Merge PR
      </Btn>
      <span className="text-2xs text-fg-muted">{reason}</span>
    </span>
  )
}
