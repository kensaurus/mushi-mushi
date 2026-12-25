import { describe, expect, it } from 'vitest'
import { ORG_ROLE_DEFINITIONS, orgRoleDefinition, seatBillingExplainer } from './orgRoleGuide'

describe('orgRoleGuide', () => {
  it('defines all four roles', () => {
    expect(orgRoleDefinition('admin').canDo.length).toBeGreaterThan(0)
    expect(orgRoleDefinition('viewer').cannotDo[0]).toMatch(/invite/i)
  })

  // Checkout, plan change, the Stripe page, the spend cap and the alert email all take an owner or an
  // admin (requireTeamAdmin). The guide told admins they may not change the subscription (2026-12-24).
  it('owners and admins change billing, members and viewers do not', () => {
    expect(orgRoleDefinition('admin').canDo.join(' ')).toMatch(/plan, payment method, spend cap and alert email/)
    expect(orgRoleDefinition('admin').cannotDo.join(' ')).not.toMatch(/billing|subscription|payment/i)
    expect(orgRoleDefinition('owner').canDo).toContain('Everything an Admin can do')
    expect(orgRoleDefinition('member').cannotDo.join(' ')).toMatch(/billing/)
  })

  // requireOrgRole / requireProjectAdmin guard settings, keys and people; denyViewerWrite stops a viewer.
  it('tells an invited person what the role allows, in the names the console uses', () => {
    expect(orgRoleDefinition('admin').invited).toMatch(/settings, keys, people and billing/)
    expect(orgRoleDefinition('member').invited).toMatch(/start fixes and merge them, but not change settings, people or billing/)
    expect(orgRoleDefinition('viewer').invited).toMatch(/cannot change anything/)
    for (const role of ORG_ROLE_DEFINITIONS) {
      const words = [role.tagline, role.invited, ...role.canDo, ...role.cannotDo].join(' ')
      expect(words).not.toMatch(/\b(project|organi[sz]ation|org)/i)
    }
  })

  it('unlimited seats copy says role does not affect price', () => {
    const copy = seatBillingExplainer({
      planDisplayName: 'Pro',
      planId: 'pro',
      seatLimit: null,
      seatsUsed: 3,
      teamsEnabled: true,
    })
    expect(copy.body).toMatch(/do not add to your bill/i)
  })

  it('capped plan mentions remaining seats', () => {
    const copy = seatBillingExplainer({
      planDisplayName: 'Hobby',
      planId: 'hobby',
      seatLimit: 3,
      seatsUsed: 2,
      teamsEnabled: true,
    })
    // Members shows "2/3" in its Seats tile; the card explains instead of
    // repeating the count (console sweep, 2026-10-28). Billing keeps it.
    expect(copy.headline).toBe('How seats work')
    expect(copy.body).toMatch(/1 seat left/)
    expect(seatBillingExplainer({ planDisplayName: 'Hobby', planId: 'hobby', seatLimit: 3, seatsUsed: 2, teamsEnabled: true, onBillingPage: true }).headline).toMatch(/2 of 3/)
  })

  // On Billing itself the card said "upgrade on Billing" and linked to Billing (2026-10-28).
  it('does not send someone on Billing to Billing', () => {
    const ctx = { planDisplayName: 'Pro', planId: 'pro', seatLimit: 5, seatsUsed: 4, teamsEnabled: true }
    expect(seatBillingExplainer(ctx).body).toMatch(/upgrade on Billing/)
    const onBilling = seatBillingExplainer({ ...ctx, onBillingPage: true })
    expect(onBilling.body).not.toMatch(/on Billing/)
    expect(onBilling.body).toMatch(/under Plans/)
    expect(onBilling.billingLink).toBe(false)
  })
})
