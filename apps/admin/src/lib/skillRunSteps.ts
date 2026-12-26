/**
 * The steps of an agent's work on Agent skills as marks on a line (components/signal/StepLine):
 * the skills of a pipeline, or the rounds of a skill run. Only what the server stored: a step nobody
 * has started says so, and the step a person's own editor works on says that it waits for them.
 */

import type { LineStep } from '../components/signal/StepLine'
import type { SkillRun } from './skillRuns'

export interface StoredStep {
  step_index: number
  skill_slug?: string
  status: string
}

const OPEN = new Set(['pending', 'running'])

/** Whether a pipeline still has work to do. */
export const pipelineIsOpen = (status: string): boolean => OPEN.has(status)

/** The step a pipeline is on: the first one that is not over. */
function currentIndex(steps: readonly StoredStep[]): number {
  return steps.findIndex((s) => OPEN.has(s.status))
}

export function pipelineLineSteps(run: { status: string; mode: string; steps: readonly StoredStep[] }, nameOf: (slug: string) => string): LineStep[] {
  const steps = [...run.steps].sort((a, b) => a.step_index - b.step_index)
  const at = pipelineIsOpen(run.status) ? currentIndex(steps) : -1
  return steps.map((s, i) => {
    const base = { id: String(s.step_index), label: s.skill_slug ? nameOf(s.skill_slug) : `Step ${s.step_index + 1}` }
    if (s.status === 'passed') return { ...base, status: 'passed', word: 'Done' }
    if (s.status === 'failed') return { ...base, status: 'failed' }
    if (s.status === 'skipped') return { ...base, status: 'cancelled', word: 'Skipped' }
    if (i !== at) return { ...base, status: 'idle', word: 'Not started' }
    if (run.mode === 'handoff') return { ...base, status: 'waiting', word: 'Waits for you' }
    return s.status === 'running' ? { ...base, status: 'running' } : { ...base, status: 'waiting', word: 'Starting' }
  })
}

/** The rounds of a skill run: merged ones done, the one at work, and those that are left. */
export function skillRunLineSteps(run: Pick<SkillRun, 'status' | 'round' | 'rounds_max' | 'history'>): LineStep[] {
  const total = Math.max(run.rounds_max, run.round, 1)
  return Array.from({ length: total }, (_, i): LineStep => {
    const round = i + 1
    const base = { id: String(round), label: `Round ${round}` }
    const past = run.history.find((h) => h.round === round)
    if (past) return past.outcome === 'merged' ? { ...base, status: 'passed', word: 'Merged' } : { ...base, status: 'cancelled', word: 'Ended without a merge' }
    if (run.status === 'active' && round === Math.max(run.round, 1)) return { ...base, status: 'running', word: run.round === 0 ? 'Starting' : 'Running' }
    return { ...base, status: 'idle', word: 'Not started' }
  })
}
