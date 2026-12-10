/**
 * FILE: apps/admin/src/lib/useNextStep.ts
 * PURPOSE: The one source of "what should I do next?" behind <NextStep>.
 *
 *          Plan 021 Phase 3 replaced seven separate nudges (NextBestAction,
 *          QuickstartMegaCta, SetupNudge, the dashboard checklist banner, the
 *          onboarding lanes' top-priority link, …) with one component fed by
 *          this hook. It invents no rules. It picks between three existing
 *          sources:
 *            - `loop`: computeNextAction (lib/nextBestAction.ts): real work
 *              first, then setup gaps, then "all clear". Drives the layout
 *              banner and the dashboard card.
 *            - `prerequisites`: the per-page blocker check SetupNudge did: no
 *              project, else the first incomplete step the page needs.
 *            - `setup`: nextSetupStepId (lib/setupGuideSteps.ts), the step a
 *              setup list marks "Do this next".
 *
 *          One voice per screen. A surface that is showing a next step claims
 *          the slot in a small refcounted store, and the layout banner stands
 *          down:
 *            - `page`: an inline blocker or the dashboard card is on screen.
 *            - `overlay`: the first-run tour is running.
 *            - `setup`: a setup checklist with a "Do this next" row is on
 *              screen. The loop sources then name real work only
 *              (NbaOptions.setupGuideOpen).
 *          A running tour is a guided flow: while it is open the banner and
 *          the card stand down entirely. Inline blockers stay: they are the
 *          page's empty state, not chrome.
 *          Refcounted because one page can mount several inline slots
 *          (Releases and Storage mount three).
 */

import { useLayoutEffect, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { computeNextAction, type NbaAction, type NbaTone } from './nextBestAction'
import { usePostureHasStatusBanner } from './postureChromeStore'
import { nextSetupStepId } from './setupGuideSteps'
import { plainSetupSteps } from './setupStepWords'
import { useNavCounts } from './useNavCounts'
import { useSetupStatus, type SetupProject, type SetupStepId, type UseSetupStatusResult } from './useSetupStatus'
import { ADD_FIRST_APP_LABEL, ADD_FIRST_APP_TO } from './noAppCopy'

/**
 * What a page needs before it can show data. `project` is a virtual blocker:
 * the page itself checked "no active project selected in the header" and wrote
 * its own empty copy, so it never maps to a setup step.
 */
export type SetupBlocker = SetupStepId | 'project'

export interface NextStepModel {
  tone: NbaTone
  /** Verb-led headline. */
  title: string
  /** One sentence on why it matters now. */
  why?: string
  cta: NbaAction['cta']
}

export type NextStepSource =
  | { kind: 'loop'; placement: 'layout' | 'page' }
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

/* ── single-voice slot ─────────────────────────────────────────────────── */

type Claim = 'page' | 'overlay' | 'setup'

const claimCounts: Record<Claim, number> = { page: 0, overlay: 0, setup: 0 }
let claimSnapshot: Readonly<Record<Claim, boolean>> = { page: false, overlay: false, setup: false }
const claimListeners = new Set<() => void>()

function adjustClaim(kind: Claim, delta: 1 | -1) {
  claimCounts[kind] = Math.max(0, claimCounts[kind] + delta)
  const held = claimCounts[kind] > 0
  if (claimSnapshot[kind] === held) return
  claimSnapshot = { ...claimSnapshot, [kind]: held }
  for (const listener of claimListeners) listener()
}

function subscribeClaims(listener: () => void) {
  claimListeners.add(listener)
  return () => {
    claimListeners.delete(listener)
  }
}

const getClaims = () => claimSnapshot

/**
 * Hold the "next step" slot while `active`. Released on unmount. A layout
 * effect, so the banner yields in the same frame instead of flashing first.
 */
export function useClaimNextStep(kind: Claim, active: boolean): void {
  useLayoutEffect(() => {
    if (!active) return
    adjustClaim(kind, 1)
    return () => adjustClaim(kind, -1)
  }, [kind, active])
}

/* ── derivation ────────────────────────────────────────────────────────── */

const SIGNED_OUT_PREFIXES = ['/login', '/recovery', '/reset-password']

function prerequisiteStep(setup: UseSetupStatusResult, requires: readonly SetupBlocker[]): NextStepModel | null {
  if ((setup.resolved ?? true) && !setup.hasAnyProject) {
    // The same words and place as the shared no-app state (lib/noAppCopy.ts, review r4).
    return {
      tone: 'plan',
      title: 'No apps yet',
      why: 'Add your first app. Its bug reports, fixes and checks all live under it.',
      cta: { kind: 'link', to: ADD_FIRST_APP_TO, label: ADD_FIRST_APP_LABEL },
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
      tone: 'plan',
      title: step.label,
      why: step.description,
      cta: { kind: 'link', to: step.cta_to, label: step.cta_label || raw.cta_label },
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
      tone: 'plan',
      title: step.label,
      why: step.description,
      cta: { kind: 'link', to: step.cta_to, label: step.cta_label },
    },
  }
}

/**
 * The next step for one surface. Every hook runs on every render; the source
 * only picks which result is returned.
 */
export function useNextStep(source: NextStepSource): UseNextStepResult {
  const { pathname } = useLocation()
  const postureHasStatusBanner = usePostureHasStatusBanner()
  const claims = useSyncExternalStore(subscribeClaims, getClaims, getClaims)
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const work = useNavCounts()

  const projectId = setup.activeProject?.project_id ?? null

  if (source.kind === 'setup') {
    return { ...setupListStep(source.project), projectId: source.project?.project_id ?? projectId, loading: false }
  }

  const none: UseNextStepResult = { step: null, stepId: null, projectId, loading: setup.loading }
  if (setup.loading) return none

  if (source.kind === 'prerequisites') {
    return { ...none, step: prerequisiteStep(setup, source.requires) }
  }

  // Every mode gets the one "do this next" line. Advanced used to show a
  // Plan/Do/Check/Act ribbon instead, which owners could not act on
  // (2026-10-16): it named stages, not the next thing to do.
  if (SIGNED_OUT_PREFIXES.some((p) => pathname.startsWith(p))) return none
  // A status banner on PagePosture already carries this route's next step.
  if (postureHasStatusBanner) return none
  if (claims.overlay) return none
  if (source.placement === 'layout' && claims.page) return none

  // A setup checklist on the page lists the setup steps: name real work only.
  const action = computeNextAction(setup, work, pathname, { setupGuideOpen: claims.setup })
  return { ...none, step: action }
}
