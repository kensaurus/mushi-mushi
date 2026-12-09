/**
 * FILE: apps/admin/src/components/TeamPlanNextStep.tsx
 * PURPOSE: What to do when the plan on screen is not the selected team's.
 *
 * The entitlements response can belong to another team, or fail to load.
 * SSO and the other gated Team views say which step comes next: switch to
 * the team the answer belongs to, or upgrade this one. A failed read offers
 * a retry.
 */

import { useSearchParams } from 'react-router-dom'
import { ACTIVE_ORG_QUERY_PARAM, isValidOrgId, setActiveOrgIdSnapshot } from '../lib/activeOrg'
import { ACTIVE_PROJECT_QUERY_PARAM } from '../lib/activeProject'
import { Btn } from './ui'
import { PageFirstStep } from './ui/page-first-step'

function upgradeHref(searchParams: URLSearchParams): string {
  const next = new URLSearchParams(searchParams)
  next.set('view', 'billing')
  next.set('tab', 'plans')
  return `/team?${next.toString()}`
}

export function TeamPlanNextStep({ organizationId }: { organizationId: string | null }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const canSwitch = Boolean(organizationId && isValidOrgId(organizationId))
  const upgradeTo = upgradeHref(searchParams)
  const switchTeam = () => {
    if (!organizationId || !isValidOrgId(organizationId)) return
    setActiveOrgIdSnapshot(organizationId)
    const next = new URLSearchParams(searchParams)
    next.set(ACTIVE_ORG_QUERY_PARAM, organizationId)
    next.delete(ACTIVE_PROJECT_QUERY_PARAM)
    setSearchParams(next, { replace: true })
  }
  return (
    <div data-testid="team-plan-next-step">
      <PageFirstStep
        title="This plan is for another team"
        sentence="Switch to that team, or upgrade this one."
        action={canSwitch ? { label: 'Switch team', onClick: switchTeam } : { label: 'Upgrade', to: upgradeTo }}
        learnMore={canSwitch ? { label: 'Upgrade', to: upgradeTo } : undefined}
        marksPageEmpty={false}
      />
    </div>
  )
}

export function TeamPlanError({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" data-testid="team-plan-error" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-edge-subtle px-3 py-2">
      <p className="text-xs text-fg">Could not load this team's plan.</p>
      <Btn kind="open" size="sm" variant="ghost" onClick={onRetry}>Retry</Btn>
    </div>
  )
}
