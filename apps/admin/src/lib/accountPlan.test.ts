/**
 * FILE: apps/admin/src/lib/accountPlan.test.ts
 * PURPOSE: Header, sidebar and Team pages name one plan.
 */
import { describe, expect, it } from 'vitest'
import { accountPlanChipLabel, teamAccountPlan } from './accountPlan'

const STUDIO = '22222222-2222-4222-8222-222222222222'

describe('account plan labels', () => {
  // mushi-report: 9db915d0-769f-4c33-9751-728515022d02
  it('keeps the team plan when entitlements still say Free', () => {
    const plan = teamAccountPlan({
      teamId: STUDIO,
      billing: null,
      stored: { planId: 'pro', displayName: 'Studio' },
      entitlement: { displayName: 'Free', planId: 'free_cloud', teams: false },
    })
    expect(plan.displayName).toBe('Studio')
    expect(plan.teams).toBe(true)
    expect(accountPlanChipLabel(plan.displayName ?? '', false)).toBe('Studio')
  })

  it('uses the active app billing name when that app is in this team', () => {
    const plan = teamAccountPlan({
      teamId: STUDIO,
      billing: { organizationId: STUDIO, displayName: 'Studio', planId: 'pro', teams: true },
      stored: { planId: 'free_cloud', displayName: 'Free' },
      entitlement: { displayName: 'Free', planId: 'free_cloud', teams: false },
    })
    expect(plan.displayName).toBe('Studio')
    expect(accountPlanChipLabel('Studio', true)).toBe('Studio · free')
  })
})
