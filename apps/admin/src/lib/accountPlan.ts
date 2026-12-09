/**
 * FILE: apps/admin/src/lib/accountPlan.ts
 * PURPOSE: One plan name for the header chip, the sidebar card and Team pages.
 *
 * The team's billing read (live subscription, else the stored plan) is the
 * name. An entitlements read for a different team must not be printed beside it.
 */

const TEAMS_PLANS = new Set(['pro', 'enterprise'])
const SOLO_PLANS = new Set(['free_cloud', 'hobby', 'indie', 'starter'])

/** "Studio" or "Studio · free" for a complimentary team. */
export function accountPlanChipLabel(displayName: string, complimentary: boolean): string {
  return complimentary ? `${displayName} · free` : displayName
}

export interface TeamPlanInput {
  teamId: string | null
  /** Billing read for the active app, when it belongs to `teamId`. */
  billing: { organizationId: string | null; displayName: string; planId: string; teams: boolean } | null
  /** Members stats: resolveOrgPlan for this team. */
  stored: { planId: string | null; displayName: string | null } | null
  /** Entitlements. Ignored while that read is for another team or still the Free placeholder. */
  entitlement: { displayName: string; planId: string; teams: boolean } | null
}

export interface TeamPlan {
  displayName: string | null
  planId: string | null
  teams: boolean | null
}

/** The plan Team pages may name, and whether that plan includes teams. */
export function teamAccountPlan(input: TeamPlanInput): TeamPlan {
  if (input.billing && input.teamId && input.billing.organizationId === input.teamId) {
    return {
      displayName: input.billing.displayName,
      planId: input.billing.planId,
      teams: input.billing.teams,
    }
  }
  if (input.stored && (input.stored.displayName || input.stored.planId)) {
    const planId = input.stored.planId
    const teams = planId && TEAMS_PLANS.has(planId)
      ? true
      : planId && SOLO_PLANS.has(planId)
        ? false
        : input.entitlement?.teams ?? null
    return { displayName: input.stored.displayName, planId, teams }
  }
  if (input.entitlement) {
    return {
      displayName: input.entitlement.displayName,
      planId: input.entitlement.planId,
      teams: input.entitlement.teams,
    }
  }
  return { displayName: null, planId: null, teams: null }
}
