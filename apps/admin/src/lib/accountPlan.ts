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
  /** The read failed and there is no answer to keep. */
  failed?: boolean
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
  /**
   * `server` is this team's entitlements. `loading` is the stored plan, including
   * its guessed feature flags. `other` and `error` keep the stored name as a
   * label only: the flags stay unknown until this team's answer arrives.
   */
  source: 'server' | 'loading' | 'other' | 'error'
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

function fromStored(stored: TeamPlanInput['stored'], source: 'loading'): TeamPlan {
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

/** The stored name, with no feature guess. A mismatch or a failed read must not unlock Teams. */
function labelOnly(stored: TeamPlanInput['stored'], source: 'other' | 'error'): TeamPlan {
  return {
    displayName: stored?.displayName ?? null,
    planId: stored?.planId ?? null,
    teams: null,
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
  if (!ent?.ready) {
    return ent?.failed ? labelOnly(input.stored, 'error') : fromStored(input.stored, 'loading')
  }

  if (input.teamId && ent.organizationId && !sameId(ent.organizationId, input.teamId)) {
    return labelOnly(input.stored, 'other')
  }

  // Hobby placeholder: no team id on the response and no app. The stored name
  // can stay on the chip. It is not this team's feature answer. A real team
  // with no app still sends organizationId.
  if (input.teamId && !ent.organizationId && ent.hasProject === false) {
    return labelOnly(input.stored, 'error')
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

export type TeamEntitlementAgreement = 'match' | 'pending' | 'other' | 'error'

/**
 * Whether the entitlements response is the team on screen.
 * A response for another team does not lock or unlock this team.
 * While that response is still being replaced, the state is `pending`.
 */
export function selectedTeamEntitlement(
  ent: {
    loaded?: boolean
    loading: boolean
    validating?: boolean
    error?: string | null
    organizationId?: string | null
    hasProject?: boolean
  },
  teamId: string | null,
): TeamEntitlementAgreement {
  if (!teamId) return ent.loading && ent.loaded !== true ? 'pending' : 'match'
  if (ent.organizationId && sameId(ent.organizationId, teamId)) return 'match'
  if (ent.loading || ent.validating) return 'pending'
  if (ent.loaded !== true) return ent.error ? 'error' : 'pending'
  if (!ent.organizationId && ent.hasProject === false) return 'error'
  return 'other'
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
    error?: string | null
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
      failed: Boolean(ent.error) && !ent.loaded,
      hasProject: ent.hasProject,
    },
  })
}
