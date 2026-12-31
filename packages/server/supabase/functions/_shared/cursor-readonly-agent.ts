// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cursor-readonly-agent.ts
 * PURPOSE: A Cursor Cloud agent that reads and answers, for the role router's plan and review
 *          steps (ADR 0140). It opens no pull request (autoCreatePR false); on a pull request it
 *          checks out the head and never pushes to it (workOnCurrentBranch false), so a review can
 *          never set off GitHub's `synchronize` and queue another review. The prompt also forbids
 *          edits, commits, pushes and running anything from the repository (Cursor lets an agent rerun
 *          the install when a branch changes it): an instruction, not a sandbox. Cursor names any branch it makes `cursor/<name>-xxxx`, which
 *          the fix-branch matcher (MUSHI_CLOUD_BRANCH_RE) never adopts.
 *
 *          The id is derived from a seed (`<dispatch>:plan`, `<attempt>:review:<head>`), so a
 *          retried start finds the same agent (409 agent_id_conflict) instead of a second one.
 *          The answer is the run's final reply (`result`): verified 2026-12-15 to carry the whole
 *          reply (a 3,009-character answer came back whole).
 *
 *          Runtime-neutral: no Deno or Supabase imports.
 */

import {
  CursorApiError,
  createCursorAgentV1,
  deterministicCursorAgentId,
  extractCursorBranch,
  getCursorAgent,
  getCursorRun,
  mapCursorRunStatus,
  type CursorMappedStatus,
} from './cursor-cloud.ts'

export const READ_ONLY_RULES =
  'This is a read-only task. Do not edit, create or delete any file, do not commit, do not push, and do not open a pull request. Run nothing from the repository either: no installs, builds, tests, scripts or dev servers. Reading files and the git history (git show, git log, git blame) is fine. Read the code you need, then answer in your final message.'

export interface ReadOnlyAgentStart {
  apiKey: string
  /** Stable seed for the agent id. */
  seed: string
  repoUrl: string
  startingRef?: string
  /** Review: the pull request to check out (its head). */
  prUrl?: string
  prompt: string
  model: string
  name: string
  fetchImpl?: typeof fetch
}

export async function startReadOnlyAgent(input: ReadOnlyAgentStart): Promise<{ agentId: string; runId: string | null; reused: boolean }> {
  const agentId = await deterministicCursorAgentId(input.seed)
  const client = { apiKey: input.apiKey, ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}) }
  try {
    const created = await createCursorAgentV1(client, {
      prompt: `${READ_ONLY_RULES}\n\n${input.prompt}`,
      repoUrl: input.repoUrl,
      ...(input.prUrl ? { prUrl: input.prUrl, workOnCurrentBranch: false } : input.startingRef ? { startingRef: input.startingRef } : {}),
      agentId,
      name: input.name,
      model: input.model,
      autoCreatePR: false,
      skipReviewerRequest: true,
    })
    return { agentId: created.agent.id, runId: created.run.id, reused: false }
  } catch (err) {
    if (err instanceof CursorApiError && err.status === 409 && err.code === 'agent_id_conflict') {
      const existing = await getCursorAgent(client, agentId)
      return { agentId: existing.id, runId: existing.latestRunId ?? null, reused: true }
    }
    throw err
  }
}

export interface ReadOnlyRun {
  status: CursorMappedStatus
  /** Cursor's own status word (FINISHED, ERROR, …). */
  raw: string
  runId: string | null
  result: string | null
  durationMs: number | null
  /** The pull request the run lists: for a review, the one it checked out; any other one means it opened a PR. */
  prUrl: string | null
  /** The branch the run lists as its own, when Cursor names one. */
  branch?: string | null
}

/** The run's state and, once finished, its whole reply. A missing run id is read from the agent. */
export async function readReadOnlyRun(apiKey: string, agentId: string, runId: string | null, fetchImpl?: typeof fetch): Promise<ReadOnlyRun> {
  const client = { apiKey, ...(fetchImpl ? { fetchImpl } : {}) }
  let id = runId
  if (!id) {
    const agent = await getCursorAgent(client, agentId)
    id = agent.latestRunId ?? null
    if (!id) return { status: 'working', raw: 'CREATING', runId: null, result: null, durationMs: null, prUrl: null }
  }
  const run = await getCursorRun(client, agentId, id)
  const pr = (run.git?.branches ?? []).find((b) => typeof b.prUrl === 'string' && b.prUrl.startsWith('http'))?.prUrl ?? null
  return {
    status: mapCursorRunStatus(run.status),
    raw: String(run.status),
    runId: id,
    result: typeof run.result === 'string' ? run.result : null,
    durationMs: typeof run.durationMs === 'number' ? run.durationMs : null,
    prUrl: pr,
    branch: extractCursorBranch(run),
  }
}
