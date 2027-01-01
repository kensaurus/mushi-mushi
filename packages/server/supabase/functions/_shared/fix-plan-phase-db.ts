// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/fix-plan-phase-db.ts
 * PURPOSE: The plan step's reads and writes (ADR 0140). fix-worker starts the planner
 *          (startPlanStep) and returns; agent-status-poll moves it on every tick
 *          (advancePlanSteps): it reads the planner's run, stores the plan or why there is none,
 *          and starts the writer with startCloudWriter, the same start fix-worker uses.
 *
 *          While the plan runs the attempt is open with no cursor_agent_id; the poller's own scan
 *          skips it (fix_plan.status running), so it is never read as a writer run with no id.
 *          The claim from running to an end state is one conditional update, so two ticks never
 *          start two writers.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { applyCloudAgentOutcome, buildCloudAgentPrompt } from './agent-adapters.ts'
import { noAgentStart } from './ai-scan/no-agent.ts'
import { startCloudWriter } from './cloud-writer-start.ts'
import { cancelCursorRun } from './cursor-cloud.ts'
import { cursorKeyById } from './cursor-key-by-id.ts'
import { markCursorKeyPaid } from './cursor-keys.ts'
import { readReadOnlyRun, startReadOnlyAgent, type ReadOnlyRun } from './cursor-readonly-agent.ts'
import { buildPlanPrompt, parsePlanState, planBlock, planStep, PLAN_TEXT_MAX, type FixPlanState, type PlanWriterInputs } from './fix-plan-phase.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { markRouterRunFinished, markRouterRunStarted, recordRouterDecision, type RolePick } from './model-router-db.ts'
import { projectOrgRow } from './project-org.ts'
import { safetyCheck } from './safety-stops.ts'

const plog = log.child('fix-plan')
export const PLAN_BATCH = 20

/** Start the planner for one fix and store the step on the attempt. Throws when Cursor refuses. */
export async function startPlanStep(
  db: SupabaseClient,
  input: {
    writer: PlanWriterInputs
    pick: Extract<RolePick, { ok: true }> & { apiKey: string | null; keyId: string | null }
    /** The plan bandit's decision, stored on the plan's decision row. */
    decision?: { reportKind: string; plan: { ran: boolean; uplift: number; threshold: number } }
  },
): Promise<FixPlanState> {
  const { writer, pick } = input
  if (!pick.apiKey || !pick.keyId) throw new Error('no Cursor account may pay for the plan step')
  const started = await startReadOnlyAgent({
    apiKey: pick.apiKey,
    seed: `${writer.dispatchId}:plan`,
    repoUrl: writer.repoUrl,
    startingRef: writer.baseRef,
    prompt: buildPlanPrompt(writer.core),
    model: pick.spec,
    name: `Mushi Mushi plan ${writer.reportId.slice(0, 8)}`,
  })
  await markCursorKeyPaid(db, pick.keyId)
  const decisionId = await recordRouterDecision(db, { projectId: writer.projectId, attemptId: writer.attemptId, pick, keyId: pick.keyId, runAgentId: started.agentId, ...(input.decision ? { reportKind: input.decision.reportKind, plan: input.decision.plan } : {}) })
  const state: FixPlanState = {
    status: 'running',
    model: pick.spec,
    key_id: pick.keyId,
    agent_id: started.agentId,
    run_id: started.runId,
    decision_id: decisionId,
    started_at: new Date().toISOString(),
    writer,
  }
  const { error } = await db.from('fix_attempts').update({ fix_plan: state }).eq('id', writer.attemptId)
  if (error) throw new Error(`plan step started (${started.agentId}) but not stored: ${error.message}`)
  return state
}

interface PlanRow {
  id: string
  project_id: string
  report_id: string
  agent: string
  fix_plan: unknown
}

async function planKey(db: SupabaseClient, projectId: string, keyId: string): Promise<string | null> {
  const { data } = await projectOrgRow(db as never, projectId)
  const org = data?.organization_id
  if (!org) return null
  const k = await cursorKeyById(db, keyId, org, { requireActive: false, projectId })
  return k.ok ? k.apiKey : null
}

/** Start the writer once the plan step ended; on a refusal, fail the fix as any dispatch would. */
async function startWriterAfterPlan(db: SupabaseClient, row: PlanRow, ended: FixPlanState): Promise<'started' | 'failed'> {
  const w = ended.writer!
  const prompt = buildCloudAgentPrompt(`${w.core.trimEnd()}\n\n${planBlock(ended)}`, w.promptCtx)
  const target = { attemptId: row.id, projectId: row.project_id, reportId: row.report_id, agent: 'cursor_cloud' }
  try {
    // The plan step can take minutes: the app's safety stops (ADR 0121) are asked again before the writer.
    const safety = await safetyCheck(db, w.projectId, 'fix', { tryAgain: true })
    if (!safety.allowed) throw new Error(safety.reason)
    const noAgent = await noAgentStart(db, w.projectId)
    if (noAgent) throw new Error(noAgent.reason)
    const { result } = await startCloudWriter(db, {
      projectId: w.projectId,
      reportId: w.reportId,
      dispatchId: w.dispatchId,
      attemptId: w.attemptId,
      agent: 'cursor_cloud',
      repoUrl: w.repoUrl,
      baseRef: w.baseRef,
      prompt,
      branchName: w.branchName,
      model: w.model,
      name: w.name,
      autoCreatePR: w.autoCreatePR,
      ...(w.pinnedCursorKeyId ? { pinnedCursorKeyId: w.pinnedCursorKeyId } : {}),
      ...(w.chosenCursorKeyId ? { chosenCursorKeyId: w.chosenCursorKeyId } : {}),
    })
    if (w.writeDecisionId) await markRouterRunStarted(db, w.writeDecisionId, result.externalAgentId, (result.ref as { key_id?: string | null } | undefined)?.key_id ?? null)
    // The writer's inputs (its whole prompt) are not kept once it runs.
    await db.from('fix_attempts').update({ fix_plan: { ...ended, writer: null, writer_started_at: new Date().toISOString() } }).eq('id', row.id)
    if (result.prUrl) await applyCloudAgentOutcome(db, target, { kind: 'pr_opened', prUrl: result.prUrl, branch: w.branchName })
    return 'started'
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    plog.warn('writer not started after the plan step', { attemptId: row.id, err: message })
    await db.from('fix_attempts').update({ fix_plan: { ...ended, writer: null, writer_error: message.slice(0, 500) } }).eq('id', row.id)
    await applyCloudAgentOutcome(db, target, { kind: 'failed', error: message })
    return 'failed'
  }
}

export interface PlanAdvanceSummary {
  scanned: number
  waiting: number
  planned: number
  withoutPlan: number
  writerFailed: number
  errors: number
}

/** One tick of every running plan step (agent-status-poll). */
export async function advancePlanSteps(
  db: SupabaseClient,
  opts: { now?: Date; readRun?: (apiKey: string, state: FixPlanState) => Promise<ReadOnlyRun>; keyFor?: (projectId: string, keyId: string) => Promise<string | null> } = {},
): Promise<PlanAdvanceSummary> {
  const now = opts.now ?? new Date()
  const summary: PlanAdvanceSummary = { scanned: 0, waiting: 0, planned: 0, withoutPlan: 0, writerFailed: 0, errors: 0 }
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, agent, fix_plan')
    .eq('agent', 'cursor_cloud')
    .in('status', ['running', 'queued'])
    .eq('fix_plan->>status', 'running')
    .limit(PLAN_BATCH)
  // Before migration 20261217130000 there is no fix_plan: nothing to advance.
  if (error) return summary
  const readRun = opts.readRun ?? ((apiKey: string, s: FixPlanState) => readReadOnlyRun(apiKey, s.agent_id, s.run_id))
  const keyFor = opts.keyFor ?? ((projectId: string, keyId: string) => planKey(db, projectId, keyId))
  for (const row of (data ?? []) as PlanRow[]) {
    summary.scanned++
    const state = parsePlanState(row.fix_plan)
    if (!state || state.status !== 'running' || !state.writer) {
      summary.errors++
      continue
    }
    let run: ReadOnlyRun | null = null
    let apiKey: string | null = null
    try {
      apiKey = await keyFor(row.project_id, state.key_id)
      if (apiKey) run = await readRun(apiKey, state)
    } catch (err) {
      plog.warn('plan run not read (next tick, or the time limit)', { attemptId: row.id, err: errorForLog(err) })
    }
    const step = planStep(state, run, now)
    if (step.kind === 'wait') {
      summary.waiting++
      continue
    }
    if (step.kind === 'timed_out' && apiKey && (run?.runId ?? state.run_id)) {
      await cancelCursorRun({ apiKey }, state.agent_id, (run?.runId ?? state.run_id)!).catch(() => null)
    }
    const ended: FixPlanState = {
      ...state,
      status: step.kind === 'done' ? 'done' : step.kind === 'failed' ? 'failed' : 'timed_out',
      finished_at: now.toISOString(),
      run_id: run?.runId ?? state.run_id,
      ...(step.kind === 'done' ? { text: step.text.slice(0, PLAN_TEXT_MAX) } : {}),
      ...(step.kind === 'failed' ? { error: step.why } : {}),
    }
    // Claim: only the tick that moves it off running starts the writer.
    const { data: claimed, error: claimErr } = await db.from('fix_attempts').update({ fix_plan: ended }).eq('id', row.id).eq('fix_plan->>status', 'running').select('id')
    if (claimErr || !claimed || claimed.length === 0) continue
    await markRouterRunFinished(db, { attemptId: row.id, role: 'plan' }, run?.durationMs ?? null, now)
    if (step.kind === 'done') summary.planned++
    else summary.withoutPlan++
    if ((await startWriterAfterPlan(db, row, ended)) === 'failed') summary.writerFailed++
  }
  if (summary.scanned) plog.info('plan-steps.advanced', { ...summary })
  return summary
}
