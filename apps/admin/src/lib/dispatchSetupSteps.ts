/**
 * FILE: apps/admin/src/lib/dispatchSetupSteps.ts
 * PURPOSE: What is left to set up before "Start a fix" works, in plain words,
 *          with a link for each step and an "X of Y done" count.
 *
 *          A new user's first report said "click Dispatch fix to start" over
 *          two disabled Dispatch fix buttons, and only one had a hover
 *          tooltip saying why (feedback 2026-11-22). Every place that shows a
 *          disabled Dispatch fix now shows this line instead. The steps are
 *          the preflight's own checks (GET /v1/admin/projects/:id/preflight),
 *          so the count follows the server's list, never a number written here.
 */

import type { PreflightCheck } from './useDispatchPreflight'

interface DispatchSetupStep {
  key: string
  /** What to do, as a short verb phrase: "Connect GitHub". */
  label: string
  /** Where to do it (the check's fixHref). */
  href: string
}

export interface DispatchSetupSteps {
  /** The steps still to do, in the server's order. */
  steps: DispatchSetupStep[]
  done: number
  total: number
}

/**
 * The `autofix` check is the dial's "Diagnose only" (ADR 0075 §5): it is about fixes a person asks
 * for, not about Mushi Mushi starting fixes on its own ("Draft fixes for confident diagnoses").
 * "Turn on Autofix" read as the second, so the owner thought a fix by hand needed automatic fixes
 * (live walk 2026-12-09, F29). It links to the dial itself.
 */
export const ALLOW_ASKED_FIXES_STEP = 'Allow fixes when you ask'
/** The check's name in "Set up first: …", whatever an older server calls it. */
export const ALLOW_ASKED_FIXES_CHECK = 'Fixes allowed when you ask'
const AUTOFIX_MODE_HREF = '/settings?tab=general#autofix-mode'

const STEP_LABELS: Record<string, string> = {
  github: 'Connect GitHub',
  codebase: 'Index your code',
  anthropic: 'Add an AI key',
  autofix: ALLOW_ASKED_FIXES_STEP,
}

/** The agent check is named after the agent that writes the fix (server `_shared/agent-credits.ts`). */
function agentStepLabel(check: Pick<PreflightCheck, 'label'>): string {
  const label = check.label.toLowerCase()
  if (label.includes('cursor') && label.includes('out of credits')) return 'Top up Cursor credits'
  if (label.includes('cursor')) return 'Add a Cursor key'
  if (label.includes('ai key')) return 'Add an AI key'
  return check.label
}

function dispatchSetupStepLabel(check: Pick<PreflightCheck, 'key' | 'label'>): string {
  if (check.key === 'agent') return agentStepLabel(check)
  return STEP_LABELS[check.key] ?? check.label
}

/** The steps left, or null when nothing is left (or the checks are unknown). */
export function dispatchSetupSteps(
  checks: ReadonlyArray<Pick<PreflightCheck, 'key' | 'label' | 'ready' | 'fixHref'>> | null | undefined,
): DispatchSetupSteps | null {
  if (!checks || checks.length === 0) return null
  const failing = checks.filter((c) => !c.ready)
  if (failing.length === 0) return null
  return {
    steps: failing.map((c) => ({ key: c.key, label: dispatchSetupStepLabel(c), href: c.key === 'autofix' ? AUTOFIX_MODE_HREF : c.fixHref })),
    done: checks.length - failing.length,
    total: checks.length,
  }
}

/** "Connect GitHub · Index your code · Allow fixes when you ask (1 of 4 done)", for titles and plain text. */
export function dispatchSetupSentence(setup: DispatchSetupSteps, lead = 'To start a fix:'): string {
  return `${lead} ${setup.steps.map((s) => s.label).join(' · ')} (${setup.done} of ${setup.total} done)`
}
