/**
 * Connect's order follows the starting point (ADR 0128 decision 3): a coding agent starts with the
 * editor, pull request checks with GitHub; every other goal, and no goal, keeps report button →
 * editor → GitHub. Anchors never change.
 */
import { describe, expect, it } from 'vitest'
import { CONNECT_STEPS, connectStepsFor } from './connectSteps'

const keys = (goal: Parameters<typeof connectStepsFor>[0]) => connectStepsFor(goal).map((s) => s.key)

describe('connectStepsFor', () => {
  it('starts with the step the goal needs', () => {
    expect(keys('agent')).toEqual(['editor', 'sdk', 'github'])
    expect(keys('pr_check')).toEqual(['github', 'sdk', 'editor'])
  })

  it('keeps the new-app order for every other goal and for none', () => {
    for (const goal of ['web', 'mobile', 'self_host', 'explore', null] as const) expect(keys(goal)).toEqual(['sdk', 'editor', 'github'])
  })

  it('never changes an anchor', () => {
    expect(new Set(connectStepsFor('agent').map((s) => s.id))).toEqual(new Set(CONNECT_STEPS.map((s) => s.id)))
  })
})
