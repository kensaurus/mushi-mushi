// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cloud-writer-start.ts
 * PURPOSE: Start the coding agent that writes one fix, and record it: the vendor call, the
 *          vendor ids on the attempt (status running), the pointer on the dispatch job, and the
 *          `dispatched` timeline event. fix-worker calls it for every cloud fix; agent-status-poll
 *          calls it once a fix's plan step ends (ADR 0140), so both paths write the same rows.
 *
 *          Throws on a vendor refusal: the caller fails the attempt (fix-worker's catch, or
 *          failPlannedFix in fix-plan-phase-db.ts).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { getCloudAgentAdapter, recordCloudAgentDispatched, type CloudDispatchResult } from './agent-adapters.ts'
import { cursorKeyForRun, OPEN_ATTEMPT_STATUSES } from './cloud-agent-stop.ts'
import { cancelCursorRun } from './cursor-cloud.ts'

/** The fix was stopped while this bug's agent was starting; the agent is cancelled. */
export class FixStoppedError extends Error {}

export interface CloudWriterStart {
  projectId: string
  reportId: string
  dispatchId: string
  attemptId: string
  agent: 'cursor_cloud' | 'github_cloud_agent'
  repoUrl: string
  baseRef: string
  /** The whole prompt, cloud wrapper included (buildCloudAgentPrompt). */
  prompt: string
  branchName: string
  model?: string
  name: string
  autoCreatePR: boolean
  pinnedCursorKeyId?: string
  chosenCursorKeyId?: string
  /** One bug's run of a combined fix (fix-per-bug-db.ts): on Mushi's branch, and never on a fix that was stopped meanwhile. */
  perBug?: { seed: string; n: number; of: number; summary: string | null }
}

export async function startCloudWriter(db: SupabaseClient, input: CloudWriterStart): Promise<{ result: CloudDispatchResult; dispatchedAt: string }> {
  const now = new Date().toISOString()
  const adapter = getCloudAgentAdapter(input.agent)
  const result = await adapter.dispatch({
    db,
    projectId: input.projectId,
    reportId: input.reportId,
    dispatchId: input.dispatchId,
    attemptId: input.attemptId,
    repoUrl: input.repoUrl,
    baseRef: input.baseRef,
    prompt: input.prompt,
    branchName: input.branchName,
    model: input.model,
    name: input.name,
    autoCreatePR: input.autoCreatePR,
    ...(input.pinnedCursorKeyId ? { pinnedCursorKeyId: input.pinnedCursorKeyId } : {}),
    ...(input.chosenCursorKeyId ? { chosenCursorKeyId: input.chosenCursorKeyId } : {}),
    ...(input.perBug ? { onBranch: { seed: input.perBug.seed } } : {}),
  })

  const attemptUpdate: Record<string, unknown> = {
    status: 'running',
    branch_name: input.branchName,
    external_agent_ref: {
      ...(result.ref ?? {}),
      kind: input.agent,
      external_agent_id: result.externalAgentId,
      external_run_id: result.externalRunId ?? null,
      status_url: result.statusUrl ?? null,
      branch_name: input.branchName,
      dispatched_at: now,
    },
  }
  // The model the agent was asked to run (Cursor model id plus params), so
  // the Fix card says what ran instead of leaving it blank.
  // GitHub's agent picks its own model: name the agent, so the record never reads as blank.
  if (input.model) attemptUpdate.llm_model = input.model.slice(0, 200)
  else if (input.agent === 'github_cloud_agent') attemptUpdate.llm_model = 'github-copilot-agent'
  if (input.agent === 'cursor_cloud') {
    attemptUpdate.cursor_agent_id = result.externalAgentId
    if (result.externalRunId) attemptUpdate.cursor_run_id = result.externalRunId
  } else {
    attemptUpdate.github_task_id = result.externalAgentId
    attemptUpdate.github_task_url = result.statusUrl ?? null
  }
  const write = db.from('fix_attempts').update(attemptUpdate).eq('id', input.attemptId)
  const { data: open, error: attemptUpdateErr } = input.perBug ? await write.in('status', OPEN_ATTEMPT_STATUSES).select('id') : await write
  if (input.perBug && !attemptUpdateErr && !open?.length) {
    const apiKey = await cursorKeyForRun(db, input.projectId, result.ref).catch(() => null)
    if (apiKey && result.externalRunId) await cancelCursorRun({ apiKey }, result.externalAgentId, result.externalRunId).catch(() => null)
    throw new FixStoppedError('The fix was stopped.')
  }
  if (attemptUpdateErr) {
    // The vendor agent is already running; losing its id would orphan it.
    throw new Error(`Cloud agent dispatched (${result.externalAgentId}) but fix_attempts update failed: ${attemptUpdateErr.message}`)
  }

  // Keep the job 'running' (sweeper-safe) and expose the vendor pointer to
  // the console / A2A GET without a join. Read fresh: the plan step may have run in between.
  const { data: job } = await db.from('fix_dispatch_jobs').select('dispatch_metadata').eq('id', input.dispatchId).maybeSingle()
  const dispatchMeta = ((job as { dispatch_metadata?: unknown } | null)?.dispatch_metadata as Record<string, unknown> | null) ?? {}
  await db
    .from('fix_dispatch_jobs')
    .update({
      dispatch_metadata: {
        ...dispatchMeta,
        cloud_agent: {
          kind: input.agent,
          externalAgentId: result.externalAgentId,
          externalRunId: result.externalRunId ?? null,
          statusUrl: result.statusUrl ?? null,
          branchName: input.branchName,
          // Which key paid (Cursor): its byok_keys id, or null for the Integrations / env key.
          ...(result.ref && 'key_source' in result.ref
            ? { keyId: result.ref.key_id ?? null, keySource: result.ref.key_source }
            : {}),
        },
      },
    })
    .eq('id', input.dispatchId)

  await recordCloudAgentDispatched(db, { attemptId: input.attemptId, projectId: input.projectId, reportId: input.reportId, agent: input.agent }, result, input.perBug)
  return { result, dispatchedAt: now }
}
