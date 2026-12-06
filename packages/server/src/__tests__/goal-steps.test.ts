/**
 * FILE: packages/server/src/__tests__/goal-steps.test.ts
 * PURPOSE: First steps per starting point (ADR 0128): each goal's rows in order, "next" is the
 *          first open required row, optional rows never pin the card, A1-A3 come from the
 *          account's activation steps, and an unknown goal is never trusted.
 */
import { describe, expect, it } from 'vitest'
import { computeGoalSteps, GOAL_IDS, parseGoal, type GoalSignals } from '../../supabase/functions/_shared/goal-steps.ts'
import type { ActivationSteps } from '../../supabase/functions/_shared/activation-steps.ts'

const T = '2026-12-07T09:00:00.000Z'
const open = { done: false, at: null }
const done = { done: true, at: T }

const activation = (a1: boolean, a2: boolean, a3: boolean): ActivationSteps => ({
  a1: a1 ? done : open,
  a2: a2 ? done : open,
  a3: a3 ? done : open,
  complete: a1 && a2 && a3,
  next: !a1 ? 'a1' : !a2 ? 'a2' : !a3 ? 'a3' : null,
})

const none: GoalSignals = {
  activation: activation(false, false, false),
  sdkInstalled: false,
  githubConnected: false,
  prCheckOn: false,
  prCheckPostedAt: null,
  prCheckScreens: false,
  prCheckBlock: false,
  nativeOriginAt: null,
  mcpOkAt: null,
  mcpFixContextAt: null,
  byokKey: false,
  workerSeenAt: null,
}
const ids = (goal: Parameters<typeof computeGoalSteps>[0], s: GoalSignals = none) => computeGoalSteps(goal, s).rows.map((r) => r.id)

describe('parseGoal', () => {
  it('keeps the six goals and drops anything else', () => {
    for (const g of GOAL_IDS) expect(parseGoal(g)).toBe(g)
    for (const bad of ['', 'Web', 'admin', 'pr-check', null, undefined, 1, { id: 'web' }]) expect(parseGoal(bad)).toBeNull()
  })
})

describe('computeGoalSteps', () => {
  it('lists each goal\'s rows in order, at most five', () => {
    expect(ids('web')).toEqual(['sdk', 'a1', 'github', 'a2', 'a3'])
    expect(ids('pr_check')).toEqual(['github', 'check_on', 'check_posted', 'check_screens', 'check_block'])
    expect(ids('mobile')).toEqual(['sdk', 'a1', 'native', 'a2', 'a3'])
    expect(ids('agent')).toEqual(['editor', 'sdk', 'a1', 'fix_context', 'a3'])
    expect(ids('self_host')).toEqual(['model_key', 'worker', 'a1', 'a3'])
    expect(ids('explore')).toEqual(['a1', 'a2', 'a3'])
    for (const g of GOAL_IDS) expect(ids(g).length).toBeLessThanOrEqual(5)
  })

  it('next is the first open required row; done rows carry their time', () => {
    const s = { ...none, sdkInstalled: true, activation: activation(true, false, false) }
    const web = computeGoalSteps('web', s)
    expect(web.next).toBe('github')
    expect(web.rows.find((r) => r.id === 'a1')).toEqual({ id: 'a1', done: true, at: T })
    expect(web.complete).toBe(false)
    const agent = computeGoalSteps('agent', { ...none, mcpOkAt: T })
    expect(agent.rows[0]).toEqual({ id: 'editor', done: true, at: T })
    expect(agent.next).toBe('sdk')
  })

  it('pr_check: the optional rows stay open while the goal is complete', () => {
    const s = { ...none, githubConnected: true, prCheckOn: true, prCheckPostedAt: T }
    const r = computeGoalSteps('pr_check', s)
    expect(r.complete).toBe(true)
    expect(r.next).toBeNull()
    expect(r.rows.filter((x) => x.optional).map((x) => [x.id, x.done])).toEqual([['check_screens', false], ['check_block', false]])
  })

  it('a failed activation read leaves A1-A3 open, never done', () => {
    const r = computeGoalSteps('explore', { ...none, activation: null })
    expect(r.rows.every((x) => !x.done)).toBe(true)
    expect(r.next).toBe('a1')
  })

  it('each goal completes on its own signals only', () => {
    const all = activation(true, true, true)
    expect(computeGoalSteps('self_host', { ...none, activation: all, byokKey: true, workerSeenAt: T }).complete).toBe(true)
    expect(computeGoalSteps('mobile', { ...none, activation: all, sdkInstalled: true }).next).toBe('native')
    expect(computeGoalSteps('agent', { ...none, activation: all, sdkInstalled: true, mcpOkAt: T }).next).toBe('fix_context')
  })
})
