import { describe, expect, it } from 'vitest'
import { billingTeams } from './billingTeams'
import type { BillingProject } from '../components/billing/types'

const app = (project_id: string, organization_id: string | null) => ({ project_id, organization_id }) as BillingProject
const LIST = [app('a1', 'a'), app('b1', 'b'), app('a2', 'a'), app('b2', 'b')]

describe('billingTeams', () => {
  it('one entry per team, the open team first, and the open app stands for its team', () => {
    const teams = billingTeams(LIST, 'b2')
    expect(teams.map((t) => [t.key, t.app.project_id, t.apps.map((x) => x.project_id)])).toEqual([
      ['b', 'b2', ['b1', 'b2']],
      ['a', 'a1', ['a1', 'a2']],
    ])
  })

  it('apps with no team are never put together, and nothing open keeps the list order', () => {
    expect(billingTeams([app('x', null), app('y', null)], null).map((t) => t.key)).toEqual(['x', 'y'])
  })
})
