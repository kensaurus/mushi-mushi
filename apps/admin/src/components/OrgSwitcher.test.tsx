import { describe, expect, it } from 'vitest'
import { headerTeamBadge, orgPillLabel, type OrganizationSummary } from './OrgSwitcher'

const team = (over: Partial<OrganizationSummary> = {}): OrganizationSummary => ({
  id: 'org-1',
  slug: 'personal',
  name: 'Personal workspace',
  plan_id: 'free_cloud',
  role: 'owner',
  ...over,
})

describe('orgPillLabel', () => {
  it('names the hosted plan on Mushi Mushi Cloud', () => {
    expect(orgPillLabel(team(), 'cloud')).toBe('Free')
    expect(orgPillLabel(team({ plan_id: 'pro' }), 'cloud')).toBe('Studio')
    expect(orgPillLabel(team({ plan_id: 'custom_x' }), 'cloud')).toBe('custom_x')
  })

  it('says Self-hosted on a self-hosted install, where no plan or limit applies', () => {
    expect(orgPillLabel(team(), 'self-hosted')).toBe('Self-hosted')
    expect(orgPillLabel(team({ plan_id: 'pro' }), 'self-hosted')).toBe('Self-hosted')
  })

  it('says a complimentary team is free, in words, either way', () => {
    expect(orgPillLabel(team({ billing_mode: 'complimentary', plan_id: 'pro' }), 'cloud')).toBe('Studio · free')
    expect(orgPillLabel(team({ billing_mode: 'complimentary', plan_id: 'pro' }), 'self-hosted')).toBe('Studio · free')
  })

  // mushi-report: 9db915d0-769f-4c33-9751-728515022d02
  it('names the resolved plan when the stored id still says Free', () => {
    expect(orgPillLabel(team({ plan_id: 'free_cloud', plan_display_name: 'Studio' }), 'cloud')).toBe('Studio')
    expect(orgPillLabel(team({ billing_mode: 'complimentary', plan_id: 'free_cloud', plan_display_name: 'Studio' }), 'cloud')).toBe('Studio · free')
  })
})

describe('headerTeamBadge', () => {
  const app = (over: { displayName?: string; complimentary?: boolean } = {}) => ({
    displayName: 'Studio',
    complimentary: false,
    ...over,
  })

  it('keeps Self-hosted when the app’s billing names a plan', () => {
    const chip = headerTeamBadge({
      org: team({ plan_id: 'free_cloud' }),
      mode: 'self-hosted',
      entitlement: { displayName: 'Studio', complimentary: false },
      app: app(),
    })
    expect(chip.badge).toBe('Self-hosted')
    expect(chip.appLabel).toBeNull()
    expect(chip.comparison).toBeNull()
  })

  it('uses the selected team’s entitlement, and labels a different app plan beside it', () => {
    const chip = headerTeamBadge({
      org: team({ plan_id: 'free_cloud' }),
      mode: 'cloud',
      entitlement: { displayName: 'Studio', complimentary: false },
      app: app({ displayName: 'Builder' }),
    })
    expect(chip.badge).toBe('Studio')
    expect(chip.appLabel).toBe('Builder')
    expect(chip.comparison).toBe('This team is on Studio. This app is on Builder.')
  })

  it('keeps the stored name until the team entitlement is for this team', () => {
    const chip = headerTeamBadge({
      org: team({ plan_id: 'free_cloud' }),
      mode: 'cloud',
      entitlement: null,
      app: app({ displayName: 'Studio' }),
    })
    expect(chip.badge).toBe('Free')
    expect(chip.appLabel).toBe('Studio')
  })

  it('names a team with no app from its entitlement, not from another app', () => {
    const chip = headerTeamBadge({
      org: team({ id: 'org-1', plan_id: 'free_cloud' }),
      mode: 'cloud',
      entitlement: { displayName: 'Studio', complimentary: false },
      app: app({ displayName: 'Free' }),
    })
    expect(chip.badge).toBe('Studio')
    expect(chip.appLabel).toBe('Free')
    expect(chip.comparison).toBe('This team is on Studio. This app is on Free.')
  })
})
