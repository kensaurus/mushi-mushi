import { describe, expect, it } from 'vitest'
import { orgPillLabel, type OrganizationSummary } from './OrgSwitcher'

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

  // Walk r8 #6: "Studio · free" read as two plans, Studio and Free.
  it('says a complimentary team costs nothing without naming a second plan', () => {
    expect(orgPillLabel(team({ billing_mode: 'complimentary', plan_id: 'pro' }), 'cloud')).toBe('Studio · no charge')
    expect(orgPillLabel(team({ billing_mode: 'complimentary', plan_id: 'pro' }), 'self-hosted')).toBe('Studio · no charge')
    expect(orgPillLabel(team({ billing_mode: 'complimentary', plan_id: 'pro' }), 'cloud')).not.toMatch(/\bfree\b/i)
  })
})

describe('orgPillLabel for a guest team (review r5)', () => {
  it('says Guest: a guest sees the team\'s name, not its plan', () => {
    const guest = team({ role: 'guest', slug: null, plan_id: null })
    expect(orgPillLabel(guest, 'cloud')).toBe('Guest')
    expect(orgPillLabel(guest, 'self-hosted')).toBe('Guest')
  })
})
