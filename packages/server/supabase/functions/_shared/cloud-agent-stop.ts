// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cloud-agent-stop.ts
 * PURPOSE: The parts of the cloud agents that the api functions need: check an agent's name, find
 *          the key a run was started with, stop a run. Apart from agent-adapters.ts, which starts
 *          agents and records what they did, so `api` and `api-ext` do not upload that module and
 *          what it imports (edge-accidental-imports.test.ts). agent-adapters.ts passes these on.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { resolveCursorApiKey, resolveCursorApiKeyWithSource, resolveVaultRef } from './cursor-keys.ts'
import { cancelCursorRun, CursorApiError, getCursorAgent } from './cursor-cloud.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { markRouterRunFinished } from './model-router-run.ts'

const slog = log.child('cloud-agent-stop')

/**
 * Agent overrides accepted by POST /v1/admin/fixes/dispatch (`agent` /
 * `agentOverride`). Runnable in the edge fix-worker: claude_code (default LLM
 * path), rest_worker / rest_fix_worker / llm (aliases of it), cursor_cloud,
 * github_cloud_agent. Orchestrator-only (codex, mcp) are accepted so the
 * worker can stamp an actionable `skipped_unsupported_agent` receipt instead
 * of the route silently swapping the choice. 'auto' = project default.
 */
export const ALLOWED_AGENT_OVERRIDES = [
  'claude_code',
  'codex',
  'auto',
  'rest_worker',
  'rest_fix_worker',
  'llm',
  'mcp',
  'cursor_cloud',
  'github_cloud_agent',
] as const

export type AllowedAgentOverride = (typeof ALLOWED_AGENT_OVERRIDES)[number]

export type AgentOverrideValidation =
  | { ok: true; agent: AllowedAgentOverride | null }
  | { ok: false; code: 'UNSUPPORTED_AGENT'; message: string }

/**
 * Validate the caller's agent choice. Absent ⇒ `{ ok: true, agent: null }`
 * (project default). Unknown ⇒ a 400-shaped error instead of the old silent
 * null (which downgraded `mushi fix --agent cursor_cloud` without a word).
 */
export function validateAgentOverride(raw: unknown): AgentOverrideValidation {
  if (raw === undefined || raw === null || raw === '') return { ok: true, agent: null }
  if (typeof raw !== 'string') {
    return { ok: false, code: 'UNSUPPORTED_AGENT', message: 'agent must be a string' }
  }
  if ((ALLOWED_AGENT_OVERRIDES as readonly string[]).includes(raw)) {
    return { ok: true, agent: raw as AllowedAgentOverride }
  }
  return {
    ok: false,
    code: 'UNSUPPORTED_AGENT',
    message: `agent "${raw}" is not supported. Allowed: ${ALLOWED_AGENT_OVERRIDES.join(', ')}.`,
  }
}

/**
 * The key a run was started with (recorded on the attempt), else the
 * resolver's pick. A run that recorded Cursor refusing the app's Integrations
 * key (`legacy_key_refused`), or that ran on a pool or server key, is never
 * read back with the Integrations key: that key cannot see the run, and a
 * refused one answers 401 on every poll.
 * @internal Exported for tests.
 */
export async function cursorKeyForRun(db: SupabaseClient, projectId: string, ref: unknown): Promise<string | null> {
  const r = (ref ?? {}) as { key_id?: unknown; key_source?: unknown; legacy_key_refused?: unknown }
  if (typeof r.key_id === 'string' && r.key_id) {
    const { data } = await db.from('byok_keys').select('vault_secret_id, provider_slug').eq('id', r.key_id).maybeSingle()
    const row = data as { vault_secret_id?: string | null; provider_slug?: string } | null
    if (row?.provider_slug === 'cursor' && row.vault_secret_id) {
      const key = await resolveVaultRef(db, `vault://${row.vault_secret_id}`)
      if (key) return key
    }
  }
  const skipLegacy = r.legacy_key_refused === true || r.key_source === 'pool' || r.key_source === 'env'
  return (await resolveCursorApiKeyWithSource(db, projectId, { skipLegacy }))?.key ?? null
}

/** A fix attempt that has not ended. */
export const OPEN_ATTEMPT_STATUSES = ['running', 'queued', 'dispatched', 'pending']

/**
 * Operator cancel (POST /v1/admin/fixes/dispatches/:id/cancel) for a cloud
 * attempt: best-effort vendor cancel (Cursor v1 has one; GitHub Agent Tasks
 * has no cancel endpoint) and close the attempt so the poller stops and the
 * report can be re-dispatched. No team notification — the operator did this.
 */
export async function cancelCloudAgentAttempt(
  db: SupabaseClient,
  input: { attemptId: string; projectId: string; kind: string; externalAgentId?: string | null; externalRunId?: string | null },
): Promise<{ vendorCancelled: boolean }> {
  let vendorCancelled = false
  if (input.kind === 'cursor_cloud' && input.externalAgentId && input.externalRunId) {
    try {
      // Cancel with the key that started the run (a used-up key may no longer be first).
      const { data: att } = await db.from('fix_attempts').select('external_agent_ref').eq('id', input.attemptId).maybeSingle()
      const apiKey = await cursorKeyForRun(db, input.projectId, (att as { external_agent_ref?: unknown } | null)?.external_agent_ref)
      if (apiKey) {
        await cancelCursorRun({ apiKey }, input.externalAgentId, input.externalRunId)
        vendorCancelled = true
      }
    } catch (err) {
      // 409 run_not_cancellable (already finished) is the common case.
      slog.info('Cursor run cancel skipped', { attemptId: input.attemptId, err: errorForLog(err) })
    }
  }
  if (input.kind === 'cursor_cloud') {
    // ADR 0140: a fix still in its plan step has no writer yet; stop its planner instead. Before
    // the router's migration the read fails and there is nothing to stop.
    try {
      const { data: planRow } = await db.from('fix_attempts').select('fix_plan').eq('id', input.attemptId).maybeSingle()
      const plan = (planRow as { fix_plan?: { status?: unknown; agent_id?: unknown; run_id?: unknown; key_id?: unknown } | null } | null)?.fix_plan
      if (plan?.status === 'running' && typeof plan.agent_id === 'string' && typeof plan.run_id === 'string') {
        const apiKey = await cursorKeyForRun(db, input.projectId, { key_id: typeof plan.key_id === 'string' ? plan.key_id : null, key_source: 'pool' })
        if (apiKey) {
          await cancelCursorRun({ apiKey }, plan.agent_id, plan.run_id)
          vendorCancelled = true
        }
      }
    } catch (err) {
      slog.info('Cursor plan run cancel skipped', { attemptId: input.attemptId, err: errorForLog(err) })
    }
  }
  await db
    .from('fix_attempts')
    .update({
      status: 'cancelled',
      error: 'Cancelled by operator.',
      completed_at: new Date().toISOString(),
    })
    .eq('id', input.attemptId)
    .in('status', OPEN_ATTEMPT_STATUSES)
  // The run is over for the meter too: a cancelled writer kept a share of every rise (ADR 0140, 2026-12-17).
  if (input.kind === 'cursor_cloud') for (const role of ['write', 'plan'] as const) await markRouterRunFinished(db, { attemptId: input.attemptId, role }, null)
  return { vendorCancelled }
}

/** Outcome of stopping one Cursor Cloud agent's current run. */
export type CursorStopOutcome = 'stopped' | 'already_finished' | 'no_key' | 'failed'

/**
 * Stop the latest run of a Cursor Cloud agent known only by its agent id
 * (skill pipeline steps store `agent_ref`, not the run id). Cursor v1 has a
 * run cancel; GET /v1/agents/{id} names the run. A 409 means the run already
 * ended, which is not a failure. GitHub Agent Tasks has no cancel endpoint,
 * so only Cursor agents can be stopped from Mushi.
 */
export async function stopCursorAgentLatestRun(
  db: SupabaseClient,
  projectId: string,
  agentId: string,
): Promise<CursorStopOutcome> {
  const apiKey = await resolveCursorApiKey(db, projectId)
  if (!apiKey) return 'no_key'
  try {
    const agent = await getCursorAgent({ apiKey }, agentId)
    if (!agent.latestRunId) return 'already_finished'
    await cancelCursorRun({ apiKey }, agentId, agent.latestRunId)
    return 'stopped'
  } catch (err) {
    if (err instanceof CursorApiError && err.status === 409) return 'already_finished'
    slog.warn('Cursor agent stop failed', { agentId, err: errorForLog(err) })
    return 'failed'
  }
}
