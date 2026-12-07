/**
 * FILE: apps/admin/src/lib/connectSteps.ts
 * PURPOSE: Connect's three steps (ADR 0069: one at a time) and their order for the person's
 *          starting point (ADR 0128 decision 3). Each id is the anchor other pages link to.
 */

import type { GoalId } from './startingPoint'

export type StepKey = 'sdk' | 'editor' | 'github'

/** The three steps, in the order a new app needs them. Each id is the anchor other pages link to. */
export const CONNECT_STEPS: ReadonlyArray<{ key: StepKey; id: string; label: string; verbObject: string }> = [
  { key: 'sdk', id: 'connect-sdk', label: 'Report button', verbObject: 'app key' },
  { key: 'editor', id: 'connect-studio', label: 'Editor', verbObject: 'editor' },
  { key: 'github', id: 'connect-github', label: 'GitHub', verbObject: 'repo' },
]

/**
 * Pure: the three steps in the order this person's starting point needs them (ADR 0128 decision
 * 3). A coding agent starts with the editor, checking pull requests with GitHub; every other goal
 * keeps the order a new app needs. Anchors never change.
 */
export function connectStepsFor(goal: GoalId | null): typeof CONNECT_STEPS {
  const first: StepKey | null = goal === 'agent' ? 'editor' : goal === 'pr_check' ? 'github' : null
  if (!first) return CONNECT_STEPS
  return [...CONNECT_STEPS.filter((s) => s.key === first), ...CONNECT_STEPS.filter((s) => s.key !== first)]
}
