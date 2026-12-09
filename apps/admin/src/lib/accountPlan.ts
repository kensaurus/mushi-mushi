/**
 * FILE: apps/admin/src/lib/accountPlan.ts
 * PURPOSE: The selected team's plan name and feature flags, from one read.
 *
 * Once `/v1/admin/entitlements` has answered for this team, the name and the
 * flags (Teams, SSO, compliance) come from that response together. A plan-id
 * guess is only for the moment before that answer, so a grandfathered flag
 * is not replaced by the stored id. The active app's billing plan is not an
 * input: a different team's app must not name the lock.
 */

const TEAMS_PLANS = new Set(['pro', 'enterprise'])
const SOLO_PLANS = new Set(['free_cloud', 'hobby', 'indie', 'starter'])

/** "Studio" or "Studio · free" for a complimentary team chip. */
export function accountPlanChipLabel(displayName: string, complimentary: boolean): string {
  return complimentary ? `${displayName} · free` : displayName
}

export interface TeamEntitlementInput {
  organizationId: string | null
  displayName: string
  planId: string
  teams: boolean
  sso: boolean
  soc2: boolean
  /** The entitlements route has answered (a later refresh error does not clear it). */
  ready: boolean
  /** False when the team has a plan and no app. A missing project is not a missing plan. */
  hasProject: boolean
}

export interface TeamPlanInput {
  teamId: string | null
  entitlement: TeamEntitlementInput | null
  /** This team's members-stats plan. Used only while the server flag is not in yet. */
  stored: { planId: string | null; displayName: string | null } | null
}

export interface TeamPlan {
  displayName: string | null
  planId: string | null
  teams: boolean | null
  sso: boolean | null
  soc2: boolean | null
  /** `server` is this team's entitlements. `loading` is the stored plan. `other` is a different team's answer. */
  source: 'server' | 'loading' | 'other'
}

function sameId(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase())
}

/** Plan-id guess. Only while the server flag for this team has not arrived. */
function inferredTeams(planId: string | null): boolean | null {
  if (!planId) return null
  if (TEAMS_PLANS.has(planId)) return true
  if (SOLO_PLANS.has(planId)) return false
  return null
}

function fromStored(stored: TeamPlanInput['stored'], source: 'loading' | 'other'): TeamPlan {
  const planId = stored?.planId ?? null
  return {
    displayName: stored?.displayName ?? null,
    planId,
    teams: inferredTeams(planId),
    sso: null,
    soc2: null,
    source,
  }
}

/**
 * Name and flags for the team on screen.
 * A loaded server flag wins over the stored plan id, including grandfathered Teams.
 */
export function teamAccountPlan(input: TeamPlanInput): TeamPlan {
  const ent = input.entitlement
  if (!ent?.ready) return fromStored(input.stored, 'loading')

  if (input.teamId && ent.organizationId && !sameId(ent.organizationId, input.teamId)) {
    return fromStored(input.stored, 'other')
  }

  // Hobby placeholder: no team id on the response and no app. Do not let it
  // replace this team's stored plan. A real team with no app still sends organizationId.
  if (input.teamId && !ent.organizationId && ent.hasProject === false) {
    return fromStored(input.stored, 'loading')
  }

  return {
    displayName: ent.displayName,
    planId: ent.planId,
    teams: ent.teams,
    sso: ent.sso,
    soc2: ent.soc2,
    source: 'server',
  }
}

/** Map the entitlements hook onto `teamAccountPlan` for one team. */
export function teamPlanFromEntitlements(
  ent: {
    planId: string
    planName: string
    organizationId: string | null
    hasProject: boolean
    loading: boolean
    loaded: boolean
    has: (flag: 'teams' | 'sso' | 'soc2') => boolean
  },
  teamId: string | null,
  stored: TeamPlanInput['stored'],
): TeamPlan {
  return teamAccountPlan({
    teamId,
    stored,
    entitlement: {
      organizationId: ent.organizationId,
      displayName: ent.planName,
      planId: ent.planId,
      teams: ent.has('teams'),
      sso: ent.has('sso'),
      soc2: ent.has('soc2'),
      ready: ent.loaded && !ent.loading,
      hasProject: ent.hasProject,
    },
  })
}
