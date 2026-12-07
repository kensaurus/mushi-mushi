/**
 * One sentence on three empty pages, worded for the starting point (ADR 0128 decision 3), and
 * nothing where the goal has nothing to add or the starting point does not apply.
 */
import { describe, expect, it } from 'vitest'
import { startingPointHint } from './StartingPointHint'

describe('startingPointHint', () => {
  it('words the empty Bugs page for the goal', () => {
    expect(startingPointHint('agent', 'bugs')!.action.to).toBe('/connect#connect-studio')
    expect(startingPointHint('mobile', 'bugs')!.action.label).toBe('Add the SDK')
    expect(startingPointHint('pr_check', 'bugs')!.text).toContain('optional')
    expect(startingPointHint('web', 'bugs')!.action.to).toBe('/onboarding?tab=sdk')
  })

  it('speaks on Pull requests only for the pull request goal, and on Editor agents only for the agent goal', () => {
    expect(startingPointHint('pr_check', 'pull_requests')!.action.to).toBe('/fixes?view=prs#mushi-check')
    expect(startingPointHint('web', 'pull_requests')).toBeNull()
    expect(startingPointHint('agent', 'editor_agents')!.action.label).toBe('Connect your editor')
    expect(startingPointHint('mobile', 'editor_agents')).toBeNull()
  })

  it('says nothing without a goal or for just looking', () => {
    expect(startingPointHint(null, 'bugs')).toBeNull()
    expect(startingPointHint('explore', 'bugs')).toBeNull()
    expect(startingPointHint('self_host', 'bugs')).toBeNull()
  })
})
