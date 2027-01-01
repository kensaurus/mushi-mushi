/**
 * FILE: apps/admin/src/lib/useNextStep.ts
 * PURPOSE: The step a page's empty place, or a setup list, asks for next (Plan 021 Phase 3). It invents no rules:
 *            - `prerequisites`: no project yet, else the first incomplete step the page needs.
 *            - `setup`: nextSetupStepId (lib/setupGuideSteps.ts), the step a setup list marks "Do this next".
 *          What needs you once an app is set up is Home's list and the menu's (lib/homeList.ts, ADR 0176).
 */

import { useActiveProjectId } from '../components/ProjectSwitcher'
import { nextSetupStepId } from './setupGuideSteps'
import { plainSetupSteps } from './setupStepWords'
import { useSetupStatus, type SetupProject, type SetupStepId, type UseSetupStatusResult } from './useSetupStatus'
import { ADD_FIRST_APP_LABEL, ADD_FIRST_APP_TO } from './noAppCopy'

/**
 * What a page needs before it can show data. `project` is a virtual blocker:
 * the page itself checked "no active project selected in the header" and wrote
 * its own empty copy, so it never maps to a setup step.
 */
export type SetupBlocker = SetupStepId | 'project'

export interface NextStepModel {
  /** Verb-led headline. */
  title: string
  /** One sentence on why it matters now. */
  why?: string
  cta: { to: string; label: string }
}

export type NextStepSource =
  | { kind: 'prerequisites'; requires: readonly SetupBlocker[] }
  | { kind: 'setup'; project: SetupProject | null }

export interface UseNextStepResult {
  step: NextStepModel | null
  /** Setup step id the step points at (setup source only). */
  stepId: string | null
  /** Project an inline "send test report" CTA fires against. */
  projectId: string | null
  /** Setup status has not loaded yet: render nothing rather than guess. */
  loading: boolean
}

/* ── derivation ────────────────────────────────────────────────────────── */

function prerequisiteStep(setup: UseSetupStatusResult, requires: readonly SetupBlocker[]): NextStepModel | null {
  if ((setup.resolved ?? true) && !setup.hasAnyProject) {
    // The same words and place as the shared no-app state (lib/noAppCopy.ts, review r4).
    return {
      title: 'No apps yet',
      why: 'Add your first app. Its bug reports, fixes and checks all live under it.',
      cta: { to: ADD_FIRST_APP_TO, label: ADD_FIRST_APP_LABEL },
    }
  }
  for (const id of requires) {
    // The page already evaluated `project` and wrote its own empty copy.
    if (id === 'project') continue
    const raw = setup.getStep(id)
    if (!raw || raw.complete) continue
    // The same step names as Home and Set up (setupStepWords.ts), not the server's raw labels.
    const step = plainSetupSteps([raw])[0] ?? raw
    return {
      title: step.label,
      why: step.description,
      cta: { to: step.cta_to, label: step.cta_label || raw.cta_label },
    }
  }
  return null
}

function setupListStep(project: SetupProject | null): { step: NextStepModel | null; stepId: string | null } {
  const stepId = nextSetupStepId(project)
  const step = stepId ? project?.steps.find((s) => s.id === stepId) ?? null : null
  if (!step) return { step: null, stepId: null }
  return {
    stepId,
    step: {
      title: step.label,
      why: step.description,
      cta: { to: step.cta_to, label: step.cta_label },
    },
  }
}

/**
 * The next step for one surface. Every hook runs on every render; the source
 * only picks which result is returned.
 */
export function useNextStep(source: NextStepSource): UseNextStepResult {
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)

  const projectId = setup.activeProject?.project_id ?? null

  if (source.kind === 'setup') {
    return { ...setupListStep(source.project), projectId: source.project?.project_id ?? projectId, loading: false }
  }

  const none: UseNextStepResult = { step: null, stepId: null, projectId, loading: setup.loading }
  if (setup.loading) return none

  return { ...none, step: prerequisiteStep(setup, source.requires) }
}
