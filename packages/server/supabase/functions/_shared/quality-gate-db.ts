/**
 * FILE: packages/server/supabase/functions/_shared/quality-gate-db.ts
 * PURPOSE: The database and GitHub side of the quality gate (ADR 0102):
 *          gather what a fix PR head changed, which model wrote it, its screen
 *          scores and first-time user tests, run `evaluateQuality`, and store
 *          the verdict in fix_quality_checks (one row per head; a person's
 *          approval of that head is kept). Used by "Decide for me" before it
 *          queues a PR, and by the console's "Check again".
 *
 * GitHub is injected (`files`), so tests run without a token.
 */

import { scopeIsOnlyObjection } from './scope-decision.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import {
  evaluateQuality,
  MODEL_RECORD_DAYS,
  qualityAllows,
  qualityPolicyFromRow,
  QUALITY_POLICY_COLUMNS,
  PR_CHECK_POLICY_COLUMNS,
  type ChangedFile,
  type JourneyRun,
  type ModelRecord,
  type QualityMode,
  type QualityPolicy,
  type QualityResult,
  type QualityVerdict,
} from './quality-gate.ts'
import { screenPairFor } from './screen-pair-db.ts'
import { pagesAwaitingLook, PAIRWISE_WAIT_MS } from './screen-pairwise.ts'
import { releaseFlagOn } from './rollout.ts'
import { guardCheckFor } from './bug-guards-db.ts'
import { fixAboutAreas } from './fix-about-db.ts'
import { queueBranchCapture } from './branch-capture-queue.ts'

/** A stored verdict for a head is reused for this long; a newer score or test may change it after. */
export const QUALITY_RECHECK_MS = 30 * 60_000

export interface QualityAttempt {
  id: string
  project_id: string
  branch: string | null
  /** The attempt's own model; left out when the caller did not read it (fixMadeBy then does). */
  llm_model?: string | null
}

export interface QualityFilesFn {
  (): Promise<{ files: ChangedFile[]; complete: boolean } | null>
}

export interface StoredQuality {
  verdict: QualityVerdict
  reasons: string[]
  checks: QualityResult['checks']
  notChecked: string[]
  uiTouched: boolean
  model: string | null
  agent: string | null
  headSha: string
  approvedAt: string | null
  approvedBy: string | null
  evaluatedAt: string
}

const ROW_COLUMNS = 'verdict, reasons, checks, ui_touched, model, agent, head_sha, approved_at, approved_by, evaluated_at'

function isMissingRelation(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42P01' || error?.code === '42703' || error?.code === 'PGRST204' || error?.code === 'PGRST205'
}

/** The app's policy; null when the policy columns are not there yet (migration not applied): the gate is then off. */
export async function loadQualityPolicy(db: SupabaseClient, projectId: string): Promise<QualityPolicy | null> {
  const { data, error } = await db.from('project_settings').select(QUALITY_POLICY_COLUMNS).eq('project_id', projectId).maybeSingle()
  if (error) {
    if (isMissingRelation(error as { code?: string })) return null
    throw new Error(`quality policy read failed: ${error.message}`)
  }
  // ADR 0116's columns on their own: missing (before their migration) they read as their defaults
  // (Mushi check off), and the fix gate above stays on. Never a reason to turn the gate off.
  const { data: pr, error: prErr } = await db.from('project_settings').select(PR_CHECK_POLICY_COLUMNS).eq('project_id', projectId).maybeSingle()
  if (prErr && !isMissingRelation(prErr as { code?: string })) throw new Error(`quality policy read failed: ${prErr.message}`)
  return qualityPolicyFromRow({ ...((data ?? {}) as Record<string, unknown>), ...(prErr ? {} : ((pr ?? {}) as Record<string, unknown>)) })
}

/**
 * The model and coding agent behind a fix: the attempt's own model, else the claim that produced it.
 * A caller that did not read the attempt's model gets it read here: "Decide for me" and the verified
 * merge left it out, so every cloud fix they judged said "does not know which model wrote it" and
 * went to a person (2026-12-16).
 */
export async function fixMadeBy(
  db: SupabaseClient,
  attempt: QualityAttempt,
): Promise<{ model: string | null; agent: string | null; lane: string | null; asked?: { model: string | null; agent: string | null } | null }> {
  const read = (cols: string) => db.from('work_claims').select(cols).eq('fix_attempt_id', attempt.id).order('claimed_at', { ascending: true }).limit(1)
  // ADR 0121: asked_* is the lane's ask when the worker ran something else (missing before migration 20261205815200).
  let { data, error } = await read('model, agent, lane_id, claimed_at, asked_model, asked_agent')
  if (error && (error.code === '42703' || error.code === 'PGRST204')) ({ data } = await read('model, agent, lane_id, claimed_at'))
  const claim = ((data ?? []) as Array<{ model?: string | null; agent?: string | null; lane_id?: string | null; asked_model?: string | null; asked_agent?: string | null }>)[0] ?? null
  let lane: string | null = null
  if (claim?.lane_id) {
    const { data: l } = await db.from('work_lanes').select('name').eq('id', claim.lane_id).maybeSingle()
    lane = (l as { name?: string } | null)?.name ?? null
  }
  const asked = claim && (claim.asked_model || claim.asked_agent) ? { model: claim.asked_model ?? null, agent: claim.asked_agent ?? null } : null
  let own = attempt.llm_model
  if (own === undefined) {
    const { data: a } = await db.from('fix_attempts').select('llm_model').eq('id', attempt.id).maybeSingle()
    own = (a as { llm_model?: string | null } | null)?.llm_model ?? null
  }
  return { model: own?.trim() || claim?.model?.trim() || null, agent: claim?.agent ?? null, lane, asked }
}

async function runsFor(db: SupabaseClient, projectId: string, kind: 'scorecard' | 'fresh_eyes', headSha: string, branch: string | null) {
  const or = branch ? `commit_sha.eq.${headSha},branch.eq.${branch}` : `commit_sha.eq.${headSha}`
  const { data, error } = await db
    .from('ux_runs')
    .select('id, goal, reached, stalled_at, status, started_at')
    .eq('project_id', projectId)
    .eq('kind', kind)
    .or(or)
    .order('started_at', { ascending: false })
    .limit(10)
  if (error) return []
  return (data ?? []) as Array<{ id: string; goal: string | null; reached: boolean | null; stalled_at: string | null; status: string; started_at: string }>
}

export async function journeysFor(db: SupabaseClient, projectId: string, headSha: string, branch: string | null): Promise<JourneyRun[]> {
  const safeBranch = branch && /^[A-Za-z0-9._/-]{1,200}$/.test(branch) ? branch : null
  const runs = await runsFor(db, projectId, 'fresh_eyes', headSha, safeBranch)
  return runs.map((r) => ({ goal: r.goal ?? 'reach the goal', reached: r.status === 'done' || r.status === 'failed' ? r.reached ?? null : null, stalledAt: r.stalled_at }))
}

/**
 * A model's record on this app over the last MODEL_RECORD_DAYS (ADR 0102):
 * the fixes the gate checked, the ones it held, and the ones reverted or
 * caught regressing after merge. Null when it cannot be read (no demotion).
 * Before 2026-12-04 no fix named its model, so every record starts empty.
 */
export async function modelRecordFor(db: SupabaseClient, projectId: string, model: string, now: Date): Promise<ModelRecord | null> {
  const since = new Date(now.getTime() - MODEL_RECORD_DAYS * 24 * 3600_000).toISOString()
  const { data: checks, error } = await db
    .from('fix_quality_checks')
    .select('fix_attempt_id, verdict')
    .eq('project_id', projectId)
    .eq('model', model)
    .gte('evaluated_at', since)
    .limit(1000)
  if (error) return null
  const fixes = new Set<string>()
  const holds = new Set<string>()
  for (const r of (checks ?? []) as Array<{ fix_attempt_id: string; verdict: string }>) {
    fixes.add(r.fix_attempt_id)
    if (r.verdict === 'hold') holds.add(r.fix_attempt_id)
  }
  const { data: regs } = await db.from('fix_regressions').select('fix_attempt_id').eq('project_id', projectId).gte('created_at', since).limit(300)
  const regIds = [...new Set(((regs ?? []) as Array<{ fix_attempt_id: string }>).map((r) => r.fix_attempt_id))]
  let reverts = 0
  if (regIds.length) {
    // A regression counts against the model only where its own diff shipped: its own merge, or a
    // batch that carried it unchanged (ADR 0119). The watch also covers batch-shipped fixes (ADR 0116).
    const { data: atts } = await db.from('fix_attempts').select('id').in('id', regIds).eq('llm_model', model).or('merged_at.not.is.null,shipped_as_is.eq.true')
    for (const a of (atts ?? []) as Array<{ id: string }>) {
      reverts++
      fixes.add(a.id)
    }
  }
  return { fixes: fixes.size, holds: holds.size, reverts }
}

/** The latest finished AI review verdict on this exact head, or null. */
export async function aiReviewFor(db: SupabaseClient, fixAttemptId: string, headSha: string): Promise<{ verdict: string | null; personDecides: boolean }> {
  const { data } = await db
    .from('fix_reviews')
    .select('verdict, completed_at, needs_human_decision')
    .eq('fix_attempt_id', fixAttemptId)
    .eq('head_sha', headSha)
    .eq('status', 'completed')
    .order('completed_at', { ascending: false })
    .limit(1)
  const row = ((data ?? []) as Array<{ verdict: string | null; needs_human_decision: string | null }>)[0]
  return { verdict: row?.verdict ?? null, personDecides: scopeIsOnlyObjection(row) }
}

function rowToStored(row: Record<string, unknown>, notChecked: string[] = []): StoredQuality {
  const checks = Array.isArray(row.checks) ? (row.checks as QualityResult['checks']) : []
  return {
    verdict: row.verdict as QualityVerdict,
    reasons: Array.isArray(row.reasons) ? (row.reasons as string[]) : [],
    checks,
    notChecked: notChecked.length ? notChecked : checks.filter((c) => c.status === 'not_checked').map((c) => c.detail),
    uiTouched: row.ui_touched === true,
    model: (row.model as string | null) ?? null,
    agent: (row.agent as string | null) ?? null,
    headSha: row.head_sha as string,
    approvedAt: (row.approved_at as string | null) ?? null,
    approvedBy: (row.approved_by as string | null) ?? null,
    evaluatedAt: row.evaluated_at as string,
  }
}

/** The stored verdict of this head, or null. */
export async function readQuality(db: SupabaseClient, fixAttemptId: string, headSha: string): Promise<StoredQuality | null> {
  const { data, error } = await db.from('fix_quality_checks').select(ROW_COLUMNS).eq('fix_attempt_id', fixAttemptId).eq('head_sha', headSha).maybeSingle()
  if (error || !data) return null
  return rowToStored(data as Record<string, unknown>)
}

/** A branch capture of this head ended after the stored verdict (ADR 0112): check again now, not in 30 minutes. */
async function capturedSince(db: SupabaseClient, attempt: QualityAttempt, headSha: string, since: string): Promise<boolean> {
  const { data } = await db
    .from('ux_runs')
    .select('id')
    .eq('project_id', attempt.project_id)
    .eq('kind', 'scorecard')
    .eq('current_progress->>kind', 'branch_capture')
    .eq('current_progress->>fix_attempt_id', attempt.id)
    .eq('current_progress->>head_sha', headSha)
    .gt('finished_at', since)
    .limit(1)
  return !!data && (data as unknown[]).length > 0
}

/** The newest finished branch capture of this head ended more than `ms` ago (ADR 0122's look wait). */
async function captureOlderThan(db: SupabaseClient, attempt: QualityAttempt, headSha: string, now: Date, ms: number): Promise<boolean> {
  const { data } = await db
    .from('ux_runs')
    .select('finished_at')
    .eq('project_id', attempt.project_id)
    .eq('kind', 'scorecard')
    .eq('current_progress->>kind', 'branch_capture')
    .eq('current_progress->>fix_attempt_id', attempt.id)
    .eq('current_progress->>head_sha', headSha)
    .not('finished_at', 'is', null)
    .order('finished_at', { ascending: false })
    .limit(1)
  const at = Date.parse(((data ?? []) as Array<{ finished_at?: string | null }>)[0]?.finished_at ?? '')
  return Number.isFinite(at) && now.getTime() - at >= ms
}

/** Pure: add what happens to the screens check next to its detail and the not-checked list. */
export function noteOnScreens(result: QualityResult, note: string): void {
  const c = result.checks.find((x) => x.id === 'screens')
  if (!c) return
  c.detail = `${c.detail} ${note}`.trim()
  const i = result.notChecked.findIndex((d) => d.startsWith("This change's screens"))
  if (i >= 0) result.notChecked[i] = c.detail
}

/** Queue this head's branch capture; the sentence for the fix (queued, or why not), or null. Never throws. */
async function queueScreensFor(db: SupabaseClient, attempt: QualityAttempt, headSha: string, files: readonly ChangedFile[], now: Date): Promise<string | null> {
  try {
    const { data: a } = await db.from('fix_attempts').select('pr_url, branch').eq('id', attempt.id).maybeSingle()
    const fix = (a ?? {}) as { pr_url?: string | null; branch?: string | null }
    const q = await queueBranchCapture(db as never, {
      projectId: attempt.project_id,
      attempt: { id: attempt.id, branch: fix.branch ?? attempt.branch, pr_url: fix.pr_url ?? null },
      headSha,
      baseRef: null,
      files: files.map((f) => f.filename),
      requestedBy: null,
      now,
    })
    if (q.ok) return q.created ? 'A worker of this app will capture its base and head to compare.' : null
    return q.code === 'NO_SERVE_COMMAND' || q.code === 'NO_REPO' || q.code === 'BUDGET' ? q.message : null
  } catch {
    return null
  }
}

/**
 * Evaluate a fix PR head and store the verdict. Reuses a verdict younger than
 * QUALITY_RECHECK_MS unless `force`. Returns null when the gate is off for the
 * app or not installed yet (policy columns missing): the caller then decides
 * as before the gate.
 */
export async function evaluateFixQuality(
  db: SupabaseClient,
  input: {
    attempt: QualityAttempt
    headSha: string
    files: QualityFilesFn
    now: Date
    force?: boolean
    /** The PR title as GitHub has it now; omitted = not checked. */
    title?: string | null
  },
): Promise<{ policy: QualityPolicy; quality: StoredQuality } | null> {
  const { attempt, headSha, now } = input
  // The head goes into a PostgREST or() filter: letters and digits only, so no
  // comma, dot or parenthesis can change the filter (a GitHub head is 40 hex).
  if (!/^[0-9A-Za-z]{1,64}$/.test(headSha)) throw new Error('not a commit sha')
  const policy = await loadQualityPolicy(db, attempt.project_id)
  if (!policy) return null
  const existing = await readQuality(db, attempt.id, headSha)
  // ADR 0122: a verdict still waiting for a side-by-side look is asked again, so the look counts once it lands.
  if (existing && !input.force && now.getTime() - Date.parse(existing.evaluatedAt) < QUALITY_RECHECK_MS && pagesAwaitingLook(existing.checks).length === 0 && !(await capturedSince(db, attempt, headSha, existing.evaluatedAt))) {
    return { policy, quality: existing }
  }

  const listed = await input.files()
  const madeBy = await fixMadeBy(db, attempt)
  const pairwise = await releaseFlagOn(db, attempt.project_id, 'pairwise_screen_hold')
  const [screenPair, journeys, modelRecord, aiReview, guard, about] = await Promise.all([
    screenPairFor(db, attempt.project_id, attempt.id, headSha),
    journeysFor(db, attempt.project_id, headSha, attempt.branch),
    madeBy.model ? modelRecordFor(db, attempt.project_id, madeBy.model, now) : Promise.resolve(null),
    aiReviewFor(db, attempt.id, headSha),
    // ADR 0129 §3 (flag fix_guard_gate): null when off; advisory in warn.
    guardCheckFor(db, attempt, headSha),
    fixAboutAreas(db, [attempt.id]),
  ])
  const result = evaluateQuality({
    // Mushi could not list the files: nothing is known, so treat it as an unread screen change.
    files: listed?.files ?? [],
    filesComplete: listed ? listed.complete : false,
    about,
    model: madeBy.model,
    screenPair,
    journeys,
    policy,
    title: input.title,
    modelRecord,
    aiReview: aiReview.verdict,
    aiReviewPersonDecides: aiReview.personDecides,
    // ADR 0122: a judge drop holds only when the side-by-side look agrees (ring 0 first).
    pairwise,
    // Past the wait a missing look is no longer awaited: the fix still waits for a person, and says why.
    pairwiseTimedOut: pairwise && screenPair !== null ? await captureOlderThan(db, attempt, headSha, now, PAIRWISE_WAIT_MS) : false,
    guard,
  })
  // A screen change with no capture of this head: queue one for a worker of the app (ADR 0112), and say
  // on the fix what happens next, or why it cannot (no serve command, no pull request).
  if (result.uiTouched && screenPair === null && policy.mode !== 'off') {
    const note = await queueScreensFor(db, attempt, headSha, listed?.files ?? [], now)
    if (note) noteOnScreens(result, note)
  }
  const row = {
    fix_attempt_id: attempt.id,
    project_id: attempt.project_id,
    head_sha: headSha,
    verdict: result.verdict,
    reasons: result.reasons.slice(0, 20),
    checks: result.checks.slice(0, 10),
    ui_touched: result.uiTouched,
    model: madeBy.model,
    agent: madeBy.agent,
    evaluated_at: now.toISOString(),
  }
  // Upsert keeps approved_by / approved_at: they are not in the row.
  const { data, error } = await db.from('fix_quality_checks').upsert(row, { onConflict: 'fix_attempt_id,head_sha' }).select(ROW_COLUMNS).maybeSingle()
  if (error) {
    if (isMissingRelation(error as { code?: string })) return null
    throw new Error(`quality verdict write failed: ${error.message}`)
  }
  // Backfill the attempt's model for every console view that shows it (ADR 0102), only where it is empty.
  if (madeBy.model && !attempt.llm_model) {
    await db.from('fix_attempts').update({ llm_model: madeBy.model }).eq('id', attempt.id).is('llm_model', null)
  }
  return { policy, quality: rowToStored((data ?? { ...row, approved_at: existing?.approvedAt ?? null, approved_by: existing?.approvedBy ?? null }) as Record<string, unknown>, result.notChecked) }
}

/** A person approves a held or needs-you head (owners and admins; the route checks). Only that head: a new commit is checked again. */
export async function approveQuality(db: SupabaseClient, fixAttemptId: string, headSha: string, userId: string, now: Date): Promise<boolean> {
  const { data, error } = await db
    .from('fix_quality_checks')
    .update({ approved_by: userId, approved_at: now.toISOString() })
    .eq('fix_attempt_id', fixAttemptId)
    .eq('head_sha', headSha)
    .select('id')
  if (error) throw new Error(`quality approval failed: ${error.message}`)
  return Array.isArray(data) && data.length > 0
}

/** What a merge path needs from the gate: may Mushi merge this head without a person, and if not, why. */
export interface QualityGateAnswer {
  allowed: boolean
  mode: QualityMode
  /** Why it waits, in one sentence; null when allowed. */
  reason: string | null
  quality: StoredQuality | null
}

/**
 * The one place every merge path asks the gate (ADR 0102): "Decide for me",
 * the verified merge, the release trains and the shared merge gate. A server
 * without the gate's tables answers allowed (mode off), as before the gate.
 */
export async function qualityDecision(db: SupabaseClient, input: Parameters<typeof evaluateFixQuality>[1]): Promise<QualityGateAnswer> {
  const out = await evaluateFixQuality(db, input)
  if (!out) return { allowed: true, mode: 'off', reason: null, quality: null }
  const allowed = qualityAllows(out.policy.mode, out.quality)
  if (allowed) return { allowed, mode: out.policy.mode, reason: null, quality: out.quality }
  const why = out.quality.reasons[0] ?? 'no reason recorded'
  return {
    allowed,
    mode: out.policy.mode,
    reason: out.quality.verdict === 'hold' ? `the quality gate holds it: ${why}` : `a person looks first: ${why}`,
    quality: out.quality,
  }
}
