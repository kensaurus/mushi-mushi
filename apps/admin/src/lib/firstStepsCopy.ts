/**
 * FILE: apps/admin/src/lib/firstStepsCopy.ts
 * PURPOSE: First steps that follow the person's starting point (ADR 0128 decision 4). The
 *          server says which steps are done (`firstSteps` on /home, _shared/goal-steps.ts); this
 *          table holds each step's words, the one action that opens its control, and the goal's
 *          guide. One table, so every goal's copy is checked in one place.
 */

import type { ActivationStepsPayload } from './activationChecklist'
import type { GoalId } from './startingPoint'

/** `firstSteps` on /home (server: computeGoalSteps). */
export interface FirstStepsPayload {
  goal: GoalId
  rows: Array<{ id: string; done: boolean; at: string | null; optional?: true }>
  next: string | null
  complete: boolean
}

interface StepCopy {
  label: string
  action: { label: string; to: string }
}

const A1: StepCopy = { label: 'Get a bug in your own app diagnosed', action: { label: 'Send a bug from your app', to: '/onboarding?tab=verify' } }
const A2: StepCopy = { label: 'Get a bug report from one of your users', action: { label: 'Check the bug button is live', to: '/connect#connect-sdk-health' } }
const A3: StepCopy = { label: 'Merge your first fix', action: { label: 'Fix a bug', to: '/reports' } }
const SDK: StepCopy = { label: 'Add the report button', action: { label: 'Add the report button', to: '/onboarding?tab=sdk' } }
const GITHUB: StepCopy = { label: 'Connect GitHub', action: { label: 'Connect GitHub', to: '/connect#connect-github' } }

/** @internal Exported for tests too. Each goal's steps, keyed by the server's row ids. */
export const FIRST_STEPS_COPY: Record<GoalId, Record<string, StepCopy>> = {
  web: { sdk: SDK, a1: A1, github: GITHUB, a2: A2, a3: A3 },
  pr_check: {
    github: { label: 'Connect GitHub with the Mushi Mushi app', action: { label: 'Connect GitHub', to: '/connect#connect-github' } },
    check_on: { label: 'Turn on Mushi check (Report only)', action: { label: 'Turn on Mushi check', to: '/fixes?view=prs#mushi-check' } },
    check_posted: { label: 'Open a pull request and see the check', action: { label: 'See pull requests', to: '/fixes?view=prs' } },
    check_screens: { label: 'Add screens to the check (optional)', action: { label: 'Add screens', to: '/fixes?view=prs#mushi-check' } },
    check_block: { label: 'Block merges on a failed check (optional)', action: { label: 'Choose Block', to: '/fixes?view=prs#mushi-check' } },
  },
  mobile: {
    sdk: { label: 'Add the SDK to your app', action: { label: 'Add the SDK', to: '/onboarding?tab=sdk' } },
    a1: { label: 'Get a bug from a dev build diagnosed', action: { label: 'Send a bug from your app', to: '/onboarding?tab=verify' } },
    // origin_kind 'native' cannot tell a dev build from a store build: the row says no more than that.
    native: { label: 'Get a report from the app on a phone', action: { label: 'Set up phone builds', to: '/connect#connect-native-ci' } },
    a2: A2,
    a3: A3,
  },
  agent: {
    editor: { label: 'Connect your editor', action: { label: 'Connect your editor', to: '/connect#connect-studio' } },
    sdk: SDK,
    a1: A1,
    fix_context: { label: 'Ask your agent to fix a bug', action: { label: 'Pick a bug for your agent', to: '/reports' } },
    a3: A3,
  },
  self_host: {
    model_key: { label: 'Add your model key or local model URL', action: { label: 'Add a model', to: '/settings?tab=byok' } },
    worker: { label: 'Run a worker on your machine', action: { label: 'See local workers', to: '/credits' } },
    a1: A1,
    a3: { label: 'Merge a fix your worker wrote', action: { label: 'See fixes', to: '/fixes' } },
  },
  explore: { a1: { ...A1, action: { label: 'Add the report button', to: '/onboarding?tab=sdk' } }, a2: A2, a3: A3 },
}

/** @internal Exported for tests too. Each goal's guide in the docs, one link under its steps. */
export const GOAL_GUIDE: Record<GoalId, { label: string; path: string }> = {
  web: { label: 'Web quickstart', path: '/quickstart/web' },
  pr_check: { label: 'Mushi check guide', path: '/admin/fixes#mushi-check-on-every-pull-request' },
  mobile: { label: 'Mobile quickstart', path: '/quickstart/mobile' },
  agent: { label: 'MCP quickstart', path: '/quickstart/mcp' },
  self_host: { label: 'Run your own server', path: '/self-hosting/docker-compose' },
  explore: { label: 'Quickstart', path: '/quickstart' },
}

export interface FirstStepsView {
  goal: GoalId
  rows: Array<{ id: string; label: string; done: boolean; optional: boolean; why?: string }>
  /** Required rows only: optional ones never count (ADR 0128 decision 4). */
  doneCount: number
  total: number
  next: { id: string; label: string; to: string }
  guide: { label: string; path: string }
}

function a2Why(activation: ActivationStepsPayload | null | undefined): string | undefined {
  const n = activation?.a2OwnReports
  if (!n || activation?.a2?.done) return undefined
  return `Your ${n === 1 ? 'report' : `${n} reports`} came from you or from localhost, so ${n === 1 ? 'it does not' : "they don't"} count. Share the app and ask someone to tap the bug button.`
}

/**
 * Pure: the goal's checklist, or null to show nothing: no rows read, every required step done,
 * another "do this next" on the page, or a row this console has no words for (a newer server).
 */
export function firstStepsChecklist(
  steps: FirstStepsPayload | null | undefined,
  activation: ActivationStepsPayload | null | undefined,
  opts: { otherNextStepShown: boolean },
): FirstStepsView | null {
  if (!steps || steps.complete || opts.otherNextStepShown) return null
  const copy = FIRST_STEPS_COPY[steps.goal]
  if (!copy || steps.rows.some((r) => !copy[r.id])) return null
  const rows = steps.rows.map((r) => ({
    id: r.id,
    label: copy[r.id]!.label,
    done: r.done,
    optional: r.optional === true,
    why: r.id === 'a2' ? a2Why(activation) : undefined,
  }))
  const nextId = steps.next ?? rows.find((r) => !r.done && !r.optional)?.id
  if (!nextId || !copy[nextId]) return null
  const required = rows.filter((r) => !r.optional)
  return {
    goal: steps.goal,
    rows,
    doneCount: required.filter((r) => r.done).length,
    total: required.length,
    next: { id: nextId, label: copy[nextId]!.action.label, to: copy[nextId]!.action.to },
    guide: GOAL_GUIDE[steps.goal],
  }
}
