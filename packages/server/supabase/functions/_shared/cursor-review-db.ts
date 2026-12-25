// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cursor-review-db.ts
 * PURPOSE: One review tick's Cursor turn (ADR 0030 amendment 2026-12-15, ADR 0140). On an app
 *          with fix_role_router on, agent-pr-review asks here before it calls the API reviewer:
 *            off       the flag is off, or the database has no cursor_review column: API review;
 *            pending   a Cursor reviewer was started or is still working: the row goes back to
 *                      the queue (CURSOR_REVIEW_POLL_MS) without counting a try;
 *            answered  the reviewer's verdict object, saved by the normal path;
 *            fallback  why the API review answers instead (it runs in the same tick).
 *          The reviewer's model is the router's pick for the review role at the change's risk tier
 *          (θ − λ·c, recall weighed by tier), never of the writer's family; its account is one the
 *          router may spend (model-router-db.ts routerAccounts), the writer's payer first. Cursor
 *          credit is already paid and the API review is new money, so the API review answers only
 *          when no Cursor reviewer can be picked or the Cursor run fails.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { noAgentStart, type AgentHold } from './ai-scan/no-agent.ts'
import { cursorKeyById } from './cursor-key-by-id.ts'
import { markCursorKeyPaid } from './cursor-keys.ts'
import { cancelCursorRun } from './cursor-cloud.ts'
import { readReadOnlyRun, startReadOnlyAgent, type ReadOnlyRun } from './cursor-readonly-agent.ts'
import { buildCursorReviewPrompt, cursorReviewStep, parseCursorReviewState, type CursorReviewState } from './cursor-review.ts'
import type { AgentPrReviewRaw } from './fix-review.ts'
import { log } from './logger.ts'
import { pickRoleModel, recordRouterDecision, routerFlagOn } from './model-router-db.ts'
import { reviewTierValue } from './model-router-harm.ts'
import { markRouterRunFinished } from './model-router-run.ts'
import type { RiskTier } from './model-router.ts'
import { projectOrgRow } from './project-org.ts'
import { safetyCheck } from './safety-stops.ts'

const clog = log.child('cursor-review')

export type CursorReviewTurn =
  | { kind: 'off' }
  | { kind: 'pending'; state: CursorReviewState }
  | { kind: 'answered'; object: AgentPrReviewRaw; state: CursorReviewState; durationMs: number | null }
  /** `hold`: no agent may start here now (reviewerHold); without an API review the fix counts as not reviewed. */
  | { kind: 'fallback'; why: string; state: CursorReviewState | null; hold?: AgentHold }

export interface CursorReviewTurnInput {
  reviewId: string
  attemptId: string
  projectId: string
  prUrl: string
  repoUrl: string
  headSha: string
  /** The branch the pull request merges into: the review reads files there too. */
  baseRef: string | null
  system: string
  prompt: string
  now: Date
  /** The change's risk tier (quality-gate.ts riskSeverity; no high-risk area = 3). */
  tier?: RiskTier | null
}

export interface CursorReviewDeps {
  flagOn?: (db: SupabaseClient, projectId: string) => Promise<boolean>
  readRun?: (apiKey: string, state: CursorReviewState) => Promise<ReadOnlyRun>
  keyFor?: (projectId: string, keyId: string) => Promise<string | null>
  pick?: typeof pickRoleModel
  tierValue?: typeof reviewTierValue
  start?: typeof startReadOnlyAgent
  /** Stops a superseded run (tests). Defaults to Cursor's cancel. */
  cancel?: (apiKey: string, agentId: string, runId: string) => Promise<unknown>
  /** The app's safety stops (ADR 0121): a paused app starts no Cursor reviewer; the API review answers. */
  safety?: (db: SupabaseClient, projectId: string) => Promise<{ allowed: boolean; code?: string; reason?: string }>
}

/** Why no reviewer agent may start for this app now, or null: paused or stopped, a repo a person must clean, or neither could be read. */
export async function reviewerHold(db: SupabaseClient, projectId: string, ask?: CursorReviewDeps['safety']): Promise<AgentHold | null> {
  const safety = await (ask ?? ((d, p) => safetyCheck(d, p, 'fix', { log: clog, tryAgain: true })))(db, projectId)
  if (!safety.allowed) return { kind: safety.code === 'SAFETY_UNAVAILABLE' ? 'unread' : 'paused', reason: safety.reason ?? 'Coding agents are paused for this app.' }
  return noAgentStart(db, projectId)
}

async function keyForProject(db: SupabaseClient, projectId: string, keyId: string): Promise<string | null> {
  const { data } = await projectOrgRow(db as never, projectId)
  if (!data?.organization_id) return null
  const k = await cursorKeyById(db, keyId, data.organization_id, { requireActive: false, projectId })
  return k.ok ? k.apiKey : null
}

export async function cursorReviewTurn(db: SupabaseClient, input: CursorReviewTurnInput, deps: CursorReviewDeps = {}): Promise<CursorReviewTurn> {
  if (!(await (deps.flagOn ?? routerFlagOn)(db, input.projectId))) return { kind: 'off' }
  const { data: rowData, error: rowErr } = await db.from('fix_reviews').select('cursor_review').eq('id', input.reviewId).maybeSingle()
  // Before migration 20261217130000 there is nowhere to keep a running review: API review.
  if (rowErr) return { kind: 'off' }
  const prior = parseCursorReviewState((rowData as { cursor_review?: unknown } | null)?.cursor_review)

  if (prior && prior.head_sha === input.headSha) {
    if (prior.status === 'fallback') return { kind: 'fallback', why: prior.why ?? 'the Cursor review failed on this commit', state: prior }
    if (prior.status === 'running') {
      let run: ReadOnlyRun | null = null
      try {
        const apiKey = await (deps.keyFor ?? ((p, k) => keyForProject(db, p, k)))(input.projectId, prior.key_id)
        if (apiKey) run = await (deps.readRun ?? ((key, s) => readReadOnlyRun(key, s.agent_id, s.run_id)))(apiKey, prior)
      } catch (err) {
        clog.warn('Cursor review run not read (next tick, or the time limit)', { reviewId: input.reviewId, err: err instanceof Error ? err.message : String(err) })
      }
      const step = cursorReviewStep(prior, run, input.now, input.prUrl)
      const ended = { ...prior, run_id: run?.runId ?? prior.run_id, finished_at: input.now.toISOString() }
      if (step.kind === 'wait') return { kind: 'pending', state: { ...prior, run_id: run?.runId ?? prior.run_id } }
      await markRouterRunFinished(db, { attemptId: input.attemptId, role: 'review', reviewId: input.reviewId }, run?.durationMs ?? null, input.now)
      if (step.kind === 'answered') return { kind: 'answered', object: step.object, state: { ...ended, status: 'answered' }, durationMs: run?.durationMs ?? null }
      return { kind: 'fallback', why: step.why, state: { ...ended, status: 'fallback', why: step.why } }
    }
    // Answered on this head already: a person asked for a fresh review; a new Cursor run starts below.
  }

  // The pull request moved on while a review of an older head still runs: stop that run and close its
  // decision now, so it is charged only for the time it ran and never shares later meter rises with
  // the new review (judge 2026-12-15: 7758c4cf was charged 0.32% + 0.13% for one review).
  if (prior && prior.status === 'running' && prior.head_sha !== input.headSha) {
    await supersedeRun(db, input, prior, deps)
  }

  // A new Cursor review on this head: an agent start, so the app's safety stops are asked first.
  const hold = await reviewerHold(db, input.projectId, deps.safety)
  if (hold) return { kind: 'fallback', why: `no Cursor reviewer: ${hold.reason}`, state: null, hold }
  const { data: att } = await db.from('fix_attempts').select('llm_model, external_agent_ref').eq('id', input.attemptId).maybeSingle()
  const a = (att ?? null) as { llm_model?: string | null; external_agent_ref?: { key_id?: string | null } | null } | null
  const tier = input.tier ?? 3
  const pick = await (deps.pick ?? pickRoleModel)(db, {
    projectId: input.projectId,
    role: 'review',
    attemptId: input.attemptId,
    preferKeyId: a?.external_agent_ref?.key_id ?? null,
    writerModel: a?.llm_model ?? null,
    tier,
    // What a verdict on this tier is worth, from merged fixes that came back (ADR 0140).
    tierValue: await (deps.tierValue ?? reviewTierValue)(db, tier, input.now),
    now: input.now,
  })
  if (!pick.ok) return { kind: 'fallback', why: `no Cursor reviewer: ${pick.why}`, state: null }
  if (!pick.apiKey || !pick.keyId) return { kind: 'fallback', why: 'no Cursor account may pay for the review', state: null }
  const n = (prior?.head_sha === input.headSha ? Number(prior.n ?? 1) : 0) + 1
  try {
    const started = await (deps.start ?? startReadOnlyAgent)({
      apiKey: pick.apiKey,
      seed: `${input.reviewId}:review:${input.headSha}:${n}`,
      repoUrl: input.repoUrl,
      prUrl: input.prUrl,
      prompt: buildCursorReviewPrompt(input.system, input.prompt, input.baseRef),
      model: pick.spec,
      name: `Mushi Mushi review ${input.attemptId.slice(0, 8)}`,
    })
    await markCursorKeyPaid(db, pick.keyId)
    const decisionId = await recordRouterDecision(db, { projectId: input.projectId, attemptId: input.attemptId, reviewId: input.reviewId, pick, keyId: pick.keyId, runAgentId: started.agentId, tier: input.tier ?? 3 })
    const state: CursorReviewState = {
      status: 'running',
      model: pick.spec,
      key_id: pick.keyId,
      agent_id: started.agentId,
      run_id: started.runId,
      head_sha: input.headSha,
      started_at: input.now.toISOString(),
      decision_id: decisionId,
      n,
    }
    return { kind: 'pending', state }
  } catch (err) {
    const why = `the Cursor reviewer did not start (${(err instanceof Error ? err.message : String(err)).slice(0, 200)})`
    clog.warn('Cursor review not started; the API review answers', { reviewId: input.reviewId, why })
    return { kind: 'fallback', why, state: null }
  }
}

/**
 * The review was skipped (its pull request closed, a limit was reached): stop the Cursor run it still
 * has and close its decision, so it takes no share of later meter rises. Best effort, never throws.
 */
export async function endCursorReview(db: SupabaseClient, input: Pick<CursorReviewTurnInput, 'reviewId' | 'attemptId' | 'projectId' | 'now'>, deps: CursorReviewDeps = {}): Promise<void> {
  try {
    const { data, error } = await db.from('fix_reviews').select('cursor_review').eq('id', input.reviewId).maybeSingle()
    if (error) return
    const prior = parseCursorReviewState((data as { cursor_review?: unknown } | null)?.cursor_review)
    if (prior?.status !== 'running') return
    await supersedeRun(db, input, prior, deps)
    await db.from('fix_reviews').update({ cursor_review: { ...prior, status: 'fallback', why: 'the review was skipped', finished_at: input.now.toISOString() } }).eq('id', input.reviewId)
  } catch (err) {
    clog.warn('Cursor run of a skipped review not stopped (it ends on its own)', { reviewId: input.reviewId, err: err instanceof Error ? err.message : String(err) })
  }
}

/** Cancels a superseded Cursor review run (best effort) and closes its router decision at this moment. */
async function supersedeRun(db: SupabaseClient, input: Pick<CursorReviewTurnInput, 'reviewId' | 'attemptId' | 'projectId' | 'now'>, prior: CursorReviewState, deps: CursorReviewDeps): Promise<void> {
  try {
    const apiKey = prior.key_id ? await (deps.keyFor ?? ((p, k) => keyForProject(db, p, k)))(input.projectId, prior.key_id) : null
    if (apiKey && prior.agent_id && prior.run_id) {
      await (deps.cancel ?? ((key, agentId, runId) => cancelCursorRun({ apiKey: key }, agentId, runId)))(apiKey, prior.agent_id, prior.run_id)
    }
  } catch (err) {
    clog.warn('Superseded Cursor review run not cancelled (it ends on its own)', { reviewId: input.reviewId, err: err instanceof Error ? err.message : String(err) })
  }
  if (!prior.decision_id) return markRouterRunFinished(db, { attemptId: input.attemptId, role: 'review', reviewId: input.reviewId }, null, input.now)
  const { error } = await db
    .from('model_router_decisions')
    .update({ run_finished_at: input.now.toISOString() })
    .eq('id', prior.decision_id)
    .is('run_finished_at', null)
  if (error) clog.warn('Superseded review decision not closed', { reviewId: input.reviewId, err: error.message })
}
