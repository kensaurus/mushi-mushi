/**
 * FILE: apps/admin/src/components/onboarding/StartingPointHint.tsx
 * PURPOSE: One sentence and the next step's button on three empty pages, worded for the person's
 *          starting point (ADR 0128 decision 3): Bugs with no reports, Pull requests with none
 *          open, Editor agents with no editor connected. Nothing where the starting point does
 *          not apply or the goal has nothing to add on that page.
 */

import { Btn } from '../ui'
import { useActiveGoal, type GoalId } from '../../lib/startingPoint'

export type HintSurface = 'bugs' | 'pull_requests' | 'editor_agents'

interface Hint {
  text: string
  action: { label: string; to: string }
}

/** @internal Exported for tests too. Pure: the sentence for a goal on a page, or null. */
export function startingPointHint(goal: GoalId | null, surface: HintSurface): Hint | null {
  if (!goal) return null
  if (surface === 'bugs') {
    if (goal === 'agent') return { text: 'Your coding agent reads these bugs through Mushi Mushi once the first one arrives.', action: { label: 'Connect your editor', to: '/connect#connect-studio' } }
    if (goal === 'mobile') return { text: 'Bugs from your app land here once the SDK is in a build on a phone or simulator.', action: { label: 'Add the SDK', to: '/onboarding?tab=sdk' } }
    if (goal === 'pr_check') return { text: 'You started with pull request checks: bugs from your users are optional.', action: { label: 'See pull requests', to: '/fixes?view=prs' } }
    if (goal === 'web') return { text: 'Bugs land here once the report button is in your app. Tap it on localhost to try one.', action: { label: 'Add the report button', to: '/onboarding?tab=sdk' } }
    return null
  }
  if (surface === 'pull_requests') {
    if (goal === 'pr_check') return { text: 'Open a pull request on the connected repo: Mushi Mushi checks it and shows the result here.', action: { label: 'Turn on Mushi check', to: '/fixes?view=prs#mushi-check' } }
    return null
  }
  if (goal === 'agent') return { text: 'Connect Claude Code or Cursor, then ask it to use Mushi Mushi on a bug.', action: { label: 'Connect your editor', to: '/connect#connect-studio' } }
  return null
}

export function StartingPointHint({ projectId, surface }: { projectId: string | null | undefined; surface: HintSurface }) {
  const hint = startingPointHint(useActiveGoal(projectId), surface)
  if (!hint) return null
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary" data-testid={`starting-point-hint-${surface}`}>
      <span>{hint.text}</span>
      <Btn kind="open" size="sm" variant="ghost" to={hint.action.to}>
        {hint.action.label}
      </Btn>
    </p>
  )
}
