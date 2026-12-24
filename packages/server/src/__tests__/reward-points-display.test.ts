/**
 * The widget's "points per report" line reads the action ingest awards
 * (`report.submitted`) the same way the award path does: the project's
 * rule, else the built-in table. It used to read a `report_submit`
 * org rule and fall back to 50 while 10 was credited.
 */
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { basePointsFor } from '../../supabase/functions/_shared/reputation.ts'

function dbWithRules(project: string, rules: Array<{ action: string; base_points: number; enabled?: boolean }>) {
  return makeFakeDb({
    projects: [{ id: project, organization_id: 'team-1' }],
    reward_rules: rules.map((r) => ({ organization_id: 'team-1', project_id: project, enabled: true, ...r })),
  })
}

describe('basePointsFor', () => {
  it('reads the project rule for the awarded action', async () => {
    const db = dbWithRules('proj-points-1', [{ action: 'report.submitted', base_points: 25 }])
    expect(await basePointsFor(db as never, 'proj-points-1', 'report.submitted')).toBe(25)
  })

  it('is 0, not the built-in points, when the rule is off', async () => {
    const db = dbWithRules('proj-points-4', [{ action: 'report.submitted', base_points: 25, enabled: false }])
    expect(await basePointsFor(db as never, 'proj-points-4', 'report.submitted')).toBe(0)
  })

  it('ignores a rule for a different action name, as the award path does', async () => {
    const db = dbWithRules('proj-points-2', [{ action: 'report_submit', base_points: 50 }])
    expect(await basePointsFor(db as never, 'proj-points-2', 'report.submitted')).toBe(10)
  })

  it('returns null for an action with no rule and no built-in points', async () => {
    const db = dbWithRules('proj-points-3', [])
    expect(await basePointsFor(db as never, 'proj-points-3', 'no.such.action')).toBeNull()
  })
})
