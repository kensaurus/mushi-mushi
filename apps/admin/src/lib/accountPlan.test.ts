/**
 * FILE: apps/admin/src/lib/accountPlan.test.ts
 * PURPOSE: The selected team's name and feature flags stay one answer.
 */
import { describe, expect, it } from 'vitest'
import { accountPlanChipLabel, selectedTeamEntitlement, teamAccountPlan } from './accountPlan'

const TEAM = '22222222-2222-4222-8222-222222222222'
const OTHER = '99999999-9999-4999-8999-999999999999'

const ready = {
  organizationId: TEAM,
  displayName: 'Free',
  planId: 'free_cloud',
  teams: false,
  sso: false,
  soc2: false,
  ready: true,
  hasProject: true,
}

describe('account plan labels', () => {
  it('keeps the complimentary marker beside the plan name', () => {
    expect(accountPlanChipLabel('Studio', true)).toBe('Studio · free')
    expect(accountPlanChipLabel('Studio', false)).toBe('Studio')
  })

  // mushi-report: 9db915d0-769f-4c33-9751-728515022d02
  it('uses the server Teams flag once this team has answered, not the stored plan id', () => {
    const locked = teamAccountPlan({
      teamId: TEAM,
      stored: { planId: 'pro', displayName: 'Studio' },
      entitlement: ready,
    })
    expect(locked.source).toBe('server')
    expect(locked.displayName).toBe('Free')
    expect(locked.teams).toBe(false)
    expect(locked.sso).toBe(false)

    const grandfathered = teamAccountPlan({
      teamId: TEAM,
      stored: { planId: 'hobby', displayName: 'Hobby' },
      entitlement: { ...ready, teams: true, displayName: 'Free', planId: 'free_cloud' },
    })
    expect(grandfathered.teams).toBe(true)
    expect(grandfathered.displayName).toBe('Free')
  })

  it('guesses Teams from the plan id only while the server flag is still loading', () => {
    const loading = teamAccountPlan({
      teamId: TEAM,
      stored: { planId: 'pro', displayName: 'Studio' },
      entitlement: { ...ready, ready: false, teams: false, displayName: 'Free' },
    })
    expect(loading.source).toBe('loading')
    expect(loading.displayName).toBe('Studio')
    expect(loading.teams).toBe(true)
  })

  it('keeps a team plan that has no project', () => {
    const plan = teamAccountPlan({
      teamId: TEAM,
      stored: null,
      entitlement: { ...ready, hasProject: false, displayName: 'Studio', planId: 'pro', teams: true },
    })
    expect(plan.source).toBe('server')
    expect(plan.displayName).toBe('Studio')
    expect(plan.teams).toBe(true)
  })

  it('does not take a different team’s entitlements, or a no-team placeholder', () => {
    const other = teamAccountPlan({
      teamId: TEAM,
      stored: { planId: 'pro', displayName: 'Studio' },
      entitlement: { ...ready, organizationId: OTHER, displayName: 'Free', teams: false },
    })
    expect(other.source).toBe('other')
    expect(other.displayName).toBe('Studio')
    expect(other.teams).toBeNull()

    const placeholder = teamAccountPlan({
      teamId: TEAM,
      stored: { planId: 'pro', displayName: 'Studio' },
      entitlement: { ...ready, organizationId: null, hasProject: false, displayName: 'Hobby', teams: false },
    })
    expect(placeholder.source).toBe('error')
    expect(placeholder.displayName).toBe('Studio')
    expect(placeholder.teams).toBeNull()

    const failed = teamAccountPlan({
      teamId: TEAM,
      stored: { planId: 'pro', displayName: 'Studio' },
      entitlement: { ...ready, ready: false, failed: true, teams: true, displayName: 'Studio' },
    })
    expect(failed.source).toBe('error')
    expect(failed.displayName).toBe('Studio')
    expect(failed.teams).toBeNull()
  })
})

describe('selected team entitlement', () => {
  const base = { loading: false, loaded: true, validating: false, error: null, hasProject: true }

  it('matches only the team on screen', () => {
    expect(selectedTeamEntitlement({ ...base, organizationId: TEAM }, TEAM)).toBe('match')
    expect(selectedTeamEntitlement({ ...base, organizationId: OTHER }, TEAM)).toBe('other')
  })

  it('waits while a different team’s answer is being replaced', () => {
    expect(selectedTeamEntitlement({ ...base, validating: true, organizationId: OTHER }, TEAM)).toBe('pending')
    expect(selectedTeamEntitlement({ ...base, loaded: false, loading: true, organizationId: null }, TEAM)).toBe('pending')
  })

  it('a team with no app still matches, and a placeholder does not', () => {
    expect(selectedTeamEntitlement({ ...base, organizationId: TEAM, hasProject: false }, TEAM)).toBe('match')
    expect(selectedTeamEntitlement({ ...base, organizationId: null, hasProject: false }, TEAM)).toBe('error')
  })

  it('a failed read with no answer is an error', () => {
    expect(selectedTeamEntitlement({ ...base, loaded: false, error: 'nope', organizationId: null }, TEAM)).toBe('error')
  })
})
