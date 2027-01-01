/**
 * FILE: apps/admin/src/components/fixes/FixesStartCard.tsx
 * PURPOSE: The Fixes page before the first fix (console audit 2026-11-11,
 *          finding 7). Every empty fix surface said "Connect GitHub", while the
 *          path that needs no setup, and works today, is the fix prompt on
 *          each bug. So that comes first; GitHub is the optional second way.
 *
 *          Owner's walkthrough, 2026-11-17: "0 attempts, No fixes in the last
 *          30 days" read as a dead end. The card now says how a fix starts,
 *          opens the worst open bug, and offers to turn Autofix on in place
 *          when GitHub is ready and Autofix is off.
 */

import type { ReactNode } from 'react'
import { Btn, Card } from '../ui'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { useDispatchPreflight } from '../../lib/useDispatchPreflight'
import { useTurnOnAutofix } from '../../lib/useTurnOnAutofix'
import { HelpNote } from '../ui/HelpNote'

/** The Bugs list, worst first (severity_rank: critical=4 … low=1). @internal Exported for unit tests only. */
export const WORST_BUG_HREF = '/reports?sort=severity&dir=desc'

export function FixesStartCard({
  githubConnected,
  projectId = null,
  autofixGuide = null,
}: {
  githubConnected: boolean
  projectId?: string | null
  /** How Autofix works, as a disclosure under step 2: the page's one Autofix explainer (round-2 review). */
  autofixGuide?: ReactNode
}) {
  const { canEditProject, projectRole } = useEntitlements()
  const preflight = useDispatchPreflight(projectId)
  const autofix = useTurnOnAutofix(projectId, preflight.reload)
  const autofixCheck = preflight.checks.find((c) => c.key === 'autofix')
  const githubReady = preflight.checks.find((c) => c.key === 'github')?.ready ?? githubConnected
  const offerAutofix = mayManageActiveOrg(projectRole) && Boolean(projectId) && githubReady && autofixCheck?.ready === false
  return (
    <Card className="p-4 space-y-3" data-testid="fixes-start">
      <div>
        <h2 className="text-sm font-semibold text-fg">How a fix starts</h2>
        {/* Two short steps, not two paragraphs (fresh-eyes sweep 2026-11-18). */}
        <ol className="mt-1 space-y-0.5 text-xs text-fg-secondary" data-testid="fixes-start-steps">
          <li>
            <strong>1. You:</strong> open a bug, press <strong>Copy the fix prompt</strong>, paste it into your editor.
          </li>
          <li>
            <strong>2. Or Autofix:</strong> Mushi Mushi opens a draft pull request for you to review.
          </li>
        </ol>
        {autofixGuide ? <div className="mt-2">{autofixGuide}</div> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Btn kind="open" size="sm" variant="primary" to={WORST_BUG_HREF}>
          Open the worst open bug
        </Btn>
        {offerAutofix && (
          <Btn kind="fix" size="sm" variant="ghost" onClick={() => void autofix.turnOn()} loading={autofix.saving} data-testid="fixes-turn-on-autofix">
            Turn on Autofix
          </Btn>
        )}
      </div>
      {canEditProject && !githubReady && (
        <div className="border-t border-edge-subtle pt-3">
          <p className="text-xs font-medium text-fg">Optional: let Mushi Mushi make the change for you</p>
          {/* The setup step stays on screen; the why sits in the (i) (text walls round 3, regression fix). */}
          <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-fg-secondary">
            <span>Connect the GitHub repository your app&apos;s code lives in.</span>
            <HelpNote>
              Mushi Mushi then writes the change and opens it as a pull request for you to review. Your app changes only when it is merged.
            </HelpNote>
          </div>
          <Btn kind="open" size="sm" variant="ghost" to="/connect#connect-github" className="mt-2">
            Connect GitHub
          </Btn>
        </div>
      )}
    </Card>
  )
}
