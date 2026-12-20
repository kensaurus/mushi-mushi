// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/fix-plan-phase.ts
 * PURPOSE: The plan step of a Cursor fix (ADR 0140), pure: the planner's prompt, the state stored
 *          on fix_attempts.fix_plan, the step machine the poller runs, and the block the writer
 *          gets. A read-only agent writes the root cause, the files, the steps, the test, and what
 *          would prove the plan wrong; the writer then works from it.
 *
 *            running ──finished with a reply──▶ done ───▶ writer starts with the plan
 *                    ──error / cancelled / empty─▶ failed ─┐
 *                    ──20 minutes──────────────▶ timed_out ┴▶ writer starts without one, and says so
 *
 *          No Deno globals, no npm: specifiers.
 */

import { stripTaskSection } from './fix-agent-contract.ts'
import type { CloudAgentPromptContext } from './agent-adapters.ts'
import type { ReadOnlyRun } from './cursor-readonly-agent.ts'

export const PLAN_TIMEOUT_MS = 20 * 60_000
/** The plan the writer reads is cut here. */
export const PLAN_TEXT_MAX = 12_000

/** Everything the writer's start needs once the plan step ends (dropped once it starts). */
export interface PlanWriterInputs {
  dispatchId: string
  projectId: string
  reportId: string
  attemptId: string
  repoUrl: string
  baseRef: string
  branchName: string
  /** The writer's prompt before the cloud wrapper (report, code hints, earlier tries). */
  core: string
  promptCtx: CloudAgentPromptContext
  model: string
  name: string
  autoCreatePR: boolean
  pinnedCursorKeyId?: string
  chosenCursorKeyId?: string
  /** model_router_decisions row of the writer's pick, completed when it starts. */
  writeDecisionId?: string | null
}

export interface FixPlanState {
  status: 'running' | 'done' | 'failed' | 'timed_out'
  model: string
  key_id: string
  agent_id: string
  run_id: string | null
  decision_id: string | null
  started_at: string
  finished_at?: string
  /** The plan (done only), cut at PLAN_TEXT_MAX. */
  text?: string
  error?: string
  writer?: PlanWriterInputs | null
  writer_started_at?: string
  writer_error?: string
}

export function parsePlanState(raw: unknown): FixPlanState | null {
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Partial<FixPlanState>
  if (!['running', 'done', 'failed', 'timed_out'].includes(s.status as string)) return null
  if (typeof s.agent_id !== 'string' || typeof s.started_at !== 'string' || typeof s.model !== 'string' || typeof s.key_id !== 'string') return null
  return s as FixPlanState
}

/** What the planner is asked: the fix's own context, its task replaced by the plan's sections. */
export function buildPlanPrompt(core: string): string {
  return `${stripTaskSection(core)}

## Your task: plan this fix (you write no code)
You are the planner. Another agent writes the fix from your plan, so be concrete. Read the code you need, then reply with exactly these sections and nothing else:

### Root cause
What is wrong in the code and why, with file paths and line numbers.

### Files
Each file to change, and what changes in it.

### Steps
The changes, in order, small enough to follow without guessing.

### Test
One test that fails before the fix and passes after it: where it goes and what it checks.

### What would prove this plan wrong
What the writer should check first, and what result means the cause is somewhere else.

Keep it under 1,500 words. If the code shows the bug is already fixed, or lives in another repository, say so under Root cause and stop.`
}

/** One poll of the plan step: wait, or how it ended. */
export type PlanStep = { kind: 'wait' } | { kind: 'done'; text: string } | { kind: 'failed'; why: string } | { kind: 'timed_out' }

export function planStep(state: FixPlanState, run: ReadOnlyRun | null, now: Date): PlanStep {
  const late = now.getTime() - Date.parse(state.started_at) >= PLAN_TIMEOUT_MS
  if (run?.status === 'completed') {
    const text = (run.result ?? '').trim()
    return text ? { kind: 'done', text } : { kind: 'failed', why: 'the planner finished with no answer' }
  }
  if (run && (run.status === 'failed' || run.status === 'cancelled')) return { kind: 'failed', why: `the planner's Cursor run ended ${run.raw}` }
  return late ? { kind: 'timed_out' } : { kind: 'wait' }
}

/** A plan's own headings sit under the writer's: `#`/`##` lines become `###`. */
function nestHeadings(text: string): string {
  return text.replace(/^#{1,2}(?=\s)/gm, '###')
}

/** The block the writer reads after its own context: the plan, or why there is none. */
export function planBlock(state: Pick<FixPlanState, 'status' | 'model' | 'text' | 'error'>): string {
  if (state.status === 'done' && state.text) {
    const body = state.text.length > PLAN_TEXT_MAX ? `${state.text.slice(0, PLAN_TEXT_MAX)}\n[plan cut at ${PLAN_TEXT_MAX} characters]` : state.text
    return `## The plan for this fix
A separate read-only agent (${state.model.split('?')[0]}) read the code and wrote the plan below. It is a plan, not an instruction to follow blindly: check its "What would prove this plan wrong" first. Follow it unless the code shows it is wrong; if you depart from it, say where and why in the pull request description.

<plan>
${nestHeadings(body).replace(/<\/?plan>/gi, '')}
</plan>`
  }
  const why = state.status === 'timed_out' ? `did not finish within ${PLAN_TIMEOUT_MS / 60_000} minutes` : `failed (${state.error ?? 'no reason given'})`
  return `## No plan for this fix
The planning step ${why}, so you work from the report alone. Say in the pull request description that this fix was written without a plan.`
}
