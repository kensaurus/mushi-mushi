// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/skill-audit-steps-db.ts
 * PURPOSE: Read-only skill-pipeline steps (skill-audit-steps.ts), reads and writes. The API only
 *          writes the run and its pending steps; agent-status-poll moves them on every tick
 *          (advanceAuditSteps):
 *            1. a running step: read its run; on an end, keep the answer on the step (output),
 *               close the router decision, then start the next step or close the pipeline;
 *            2. a pending read-only step whose turn has come: start it (startAuditStep).
 *
 *          Who pays: the pool account chosen on the run (skill_pipeline_runs.cursor_key_id,
 *          resolveChosenCursorKey), else the app's next pool account (cursorKeyForNewWork). Never
 *          the app's Integrations key: an audit is metered work and the router prices pool keys.
 *          The model: the role router's plan pick on that account (pickRoleModel, role 'plan'),
 *          recorded in model_router_decisions like any routed run. The agent: startReadOnlyAgent.
 *          What it reads: one linked repo (auditRepo), at one commit for every step of the run; the
 *          run keeps both, and the app's other linked repos, and each stored answer starts with them.
 */

import { noAgentStart } from './ai-scan/no-agent.ts'
import { safetyCheck } from './safety-stops.ts'
import { applyVerdicts } from './audit-verdicts.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { capsOf, storedUsage, type CursorUsage, type KeyCaps } from './cursor-usage.ts'
import { cancelCursorRun } from './cursor-cloud.ts'
import { cursorKeyById } from './cursor-key-by-id.ts'
import { cursorKeyForNewWork, markCursorKeyPaid } from './cursor-keys.ts'
import { INTEGRATIONS } from './cursor-payer.ts'
import { resolveChosenCursorKey } from './cursor-payer-db.ts'
import { readReadOnlyRun, startReadOnlyAgent, type ReadOnlyRun } from './cursor-readonly-agent.ts'
import { log } from './logger.ts'
import { pickRoleModel, recordRouterDecision, routerAccounts, type RolePick } from './model-router-db.ts'
import { isAgentAccount } from './fix-decisions.ts'
import { dispatchPluginEvent } from './plugins.ts'
import { projectOrgRow } from './project-org.ts'
import { parseGithubRepoUrl, resolveProjectGithubToken } from './github.ts'
import { fetchWithTimeout } from './http.ts'
import { findActiveSkillBySlug, skillScope } from './skill-catalog.ts'
import { packetForStep } from './skill-packet-handout.ts'
import { auditPoolHint, auditStepOutcome, buildAuditStepPrompt, buildVerifyStepPrompt, classifyAuditAnswer, sameRepo, withAuditCoverage, type AuditArmOutcome } from './skill-audit-steps.ts'

const alog = log.child('skill-audit-steps')
export const AUDIT_BATCH = 20
/** A step claimed but never given an agent (the start crashed) is failed after this long. */
const NO_AGENT_GRACE_MS = 5 * 60_000

export interface AuditRunRow {
  id: string
  project_id: string
  status: string
  mode: string
  context_packet: string | null
  cursor_key_id: string | null
  created_by: string | null
  /** A verification run: never a model of this family (the family of the answer it checks). */
  avoid_family?: string | null
  /** A verification run: the audit run whose answer it checks. */
  verifies_run_id?: string | null
  /** The repo and commit every step reads, and the app's other linked repos (null: not started yet). */
  audit_repo_url?: string | null
  audit_repo_sha?: string | null
  audit_uncovered_repos?: string[] | null
}

export interface AuditStepRow {
  id: string
  run_id: string
  step_index: number
  skill_slug: string
  status: string
  read_only: boolean
  agent_ref: string | null
  agent_run_id: string | null
  cursor_key_id: string | null
  router_decision_id: string | null
  started_at: string | null
}

const STEP_COLUMNS = 'id, run_id, step_index, skill_slug, status, read_only, agent_ref, agent_run_id, cursor_key_id, router_decision_id, started_at'
const RUN_COLUMNS = 'id, project_id, status, mode, context_packet, cursor_key_id, created_by, avoid_family, verifies_run_id, audit_repo_url, audit_repo_sha, audit_uncovered_repos'

export type AuditPayer = { ok: true; keyId: string; apiKey: string } | { ok: false; message: string }

/** An audit payer's state: a Cursor pool row that is active, and whether spend-down is on. Throws when unreadable. */
export async function auditKeyState(db: SupabaseClient, keyId: string): Promise<{ active: boolean; spendDown: boolean }> {
  const { data, error } = await db.from('byok_keys').select('id, provider_slug, status, spend_down_enabled').eq('id', keyId).maybeSingle()
  if (error) throw new Error(`Cursor account read failed: ${error.message}`)
  const r = data as { provider_slug?: string; status?: string; spend_down_enabled?: boolean | null } | null
  const active = !!r && r.provider_slug === 'cursor' && r.status === 'active'
  return { active, spendDown: active && r!.spend_down_enabled === true }
}

/**
 * The pool account that pays for an audit: the chosen one (never another), else the app's next
 * account that may pay. The Integrations key is refused: audits are routed and metered on the pool.
 * Left to Mushi Mushi, only an active account with spend-down on pays. A named account must be active;
 * one with spend-down off (a key kept for its owner's own use) pays only when a person named it, never
 * when an agent account did (isAgentAccount).
 */
export async function resolveAuditPayer(
  db: SupabaseClient,
  projectId: string,
  chosenKeyId: string | null,
  q: { repoUrl: string | null; viewerId?: string | null },
): Promise<AuditPayer> {
  if (chosenKeyId === INTEGRATIONS) return { ok: false, message: "Audits are paid from the app's saved Cursor accounts, not its Integrations key. Choose a saved account." }
  if (chosenKeyId) {
    const r = await resolveChosenCursorKey(db, projectId, chosenKeyId, { repoUrl: q.repoUrl, model: null, viewerId: q.viewerId ?? null })
    if (!r.ok) return { ok: false, message: r.message }
    if (!r.key.keyId || r.key.keyId !== chosenKeyId) return { ok: false, message: 'The chosen account is not a saved Cursor account.' }
    const st = await auditKeyState(db, r.key.keyId)
    if (!st.active) return { ok: false, message: 'The chosen account is not active, so it does not pay for audits.' }
    const person = !!q.viewerId && !isAgentAccount(q.viewerId)
    if (!st.spendDown && !person) return { ok: false, message: 'The chosen account has spend-down turned off; only a person can name it to pay for an audit.' }
    return { ok: true, keyId: r.key.keyId, apiKey: r.key.key }
  }
  const pick = await cursorKeyForNewWork(db, projectId, { repoUrl: q.repoUrl, skipLegacy: true }).catch(() => null)
  if (pick?.keyId && (await auditKeyState(db, pick.keyId)).spendDown) return { ok: true, keyId: pick.keyId, apiKey: pick.key }
  // The app's next account may not pay for audits (cursorKeyForNewWork can fall back to any pool key
  // that reaches the repo): the first router account instead (active, spend-down on, not used up).
  for (const acct of await routerAccounts(db, projectId).catch(() => [])) {
    if ((await auditKeyState(db, acct.keyId)).spendDown) return { ok: true, keyId: acct.keyId, apiKey: acct.key }
  }
  return { ok: false, message: 'No saved Cursor account of this app with spend-down on can pay for an audit now.' }
}

/** The repo an audit reads, and the app's other linked repos, which it does not. */
interface AuditRepo {
  url: string
  installationId: number | null
  uncovered: string[]
}

/**
 * The repo an app's pipeline reads: the linked repo asked for (by project_repos id, or by address for a
 * run that already chose), else the primary linked repo, else the repo in its settings. Null: none, or
 * the one asked for is not linked to THIS app. Throws when the links cannot be read.
 */
export async function auditRepo(db: SupabaseClient, projectId: string, ask: { id?: string; url?: string } = {}): Promise<AuditRepo | null> {
  const [repos, st] = await Promise.all([
    db.from('project_repos').select('id, repo_url, is_primary, github_app_installation_id').eq('project_id', projectId),
    db.from('project_settings').select('github_repo_url, codebase_repo_url').eq('project_id', projectId).maybeSingle(),
  ])
  if (repos.error) throw new Error(`linked repos not read: ${repos.error.message}`)
  type Row = { id: string; repo_url: string | null; is_primary: boolean | null; github_app_installation_id?: number | string | null }
  const linked = ((repos.data ?? []) as Row[]).filter((r): r is Row & { repo_url: string } => !!r.repo_url)
  const s = (st.data ?? {}) as { github_repo_url?: string | null; codebase_repo_url?: string | null }
  const fromSettings = s.github_repo_url ?? s.codebase_repo_url ?? null
  const row = ask.id ? linked.find((r) => r.id === ask.id) : ask.url ? linked.find((r) => sameRepo(r.repo_url, ask.url!)) : linked.find((r) => r.is_primary) ?? linked[0]
  const url = row?.repo_url ?? (ask.id || !fromSettings || (ask.url && !sameRepo(fromSettings, ask.url)) ? null : fromSettings)
  if (!url) return null
  const installation = Number(row?.github_app_installation_id)
  return { url, installationId: installation > 0 ? installation : null, uncovered: linked.map((r) => r.repo_url).filter((u) => !sameRepo(u, url)) }
}

/** The commit at the head of the repo's default branch, or null when GitHub does not give it. */
export async function auditHeadSha(db: SupabaseClient, projectId: string, repo: AuditRepo): Promise<string | null> {
  const ref = parseGithubRepoUrl(repo.url)
  if (!ref) return null
  const token = await resolveProjectGithubToken(db as never, projectId, repo.installationId, { allowEnvFallback: false })
  if (!token) return null
  const res = await fetchWithTimeout(`https://api.github.com/repos/${ref.owner}/${ref.repo}/commits/HEAD`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.sha', 'User-Agent': 'mushi-mushi' },
  })
  const sha = res.ok ? (await res.text()).trim().toLowerCase() : ''
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null
}

export interface AuditStepDeps {
  /** The paying key's meter reading and caps, for the pool hint. */
  keyUsage: (db: SupabaseClient, keyId: string) => Promise<{ usage: CursorUsage | null; caps: KeyCaps }>
  payer: typeof resolveAuditPayer
  repo: typeof auditRepo
  headSha: typeof auditHeadSha
  pick: typeof pickRoleModel
  start: typeof startReadOnlyAgent
  record: typeof recordRouterDecision
  markPaid: typeof markCursorKeyPaid
  readRun: (apiKey: string, agentId: string, runId: string | null) => Promise<ReadOnlyRun>
  keyFor: (db: SupabaseClient, projectId: string, keyId: string) => Promise<string | null>
  cancel: (apiKey: string, agentId: string, runId: string) => Promise<unknown>
  dispatchWriteStep: (db: SupabaseClient, run: AuditRunRow, stepIndex: number, skillSlug: string) => Promise<void>
}

async function keyForPoll(db: SupabaseClient, projectId: string, keyId: string): Promise<string | null> {
  const { data } = await projectOrgRow(db as never, projectId)
  const org = data?.organization_id
  if (!org) return null
  const k = await cursorKeyById(db, keyId, org, { requireActive: false, projectId })
  return k.ok ? k.apiKey : null
}

/** A write step after a read-only one: today's dispatch (plugins.ts, the draft-PR prompt). */
async function dispatchWriteStepDefault(db: SupabaseClient, run: AuditRunRow, stepIndex: number, skillSlug: string): Promise<void> {
  const now = new Date().toISOString()
  // The skill can have been paused since the run started.
  const given = await packetForStep(db, { id: run.id, project_id: run.project_id, packet: run.context_packet }, stepIndex)
  await db.from('skill_pipeline_step_runs').update(given.ok ? { status: 'running', started_at: now, updated_at: now } : { status: 'failed', notes: given.why, finished_at: now, updated_at: now }).eq('run_id', run.id).eq('step_index', stepIndex).eq('status', 'pending')
  if (!given.ok) return failRun(db, run.id)
  await dispatchPluginEvent(db, run.project_id, 'skill_pipeline.step.dispatched', { runId: run.id, stepIndex, skillSlug, contextPacket: given.packet, projectId: run.project_id })
}

/** A key's stored meter reading and caps (byok_keys.usage_reading, usage_cap_*). */
async function readKeyUsage(db: SupabaseClient, keyId: string): Promise<{ usage: CursorUsage | null; caps: KeyCaps }> {
  const { data } = await db.from('byok_keys').select('usage_reading, usage_cap_first, usage_cap_other').eq('id', keyId).maybeSingle()
  const r = data as { usage_reading?: unknown; usage_cap_first?: unknown; usage_cap_other?: unknown } | null
  return { usage: storedUsage(r?.usage_reading), caps: capsOf(r) }
}

export const defaultAuditStepDeps: AuditStepDeps = {
  keyUsage: readKeyUsage,
  payer: resolveAuditPayer,
  repo: auditRepo,
  headSha: auditHeadSha,
  pick: pickRoleModel,
  start: startReadOnlyAgent,
  record: recordRouterDecision,
  markPaid: markCursorKeyPaid,
  readRun: (apiKey, agentId, runId) => readReadOnlyRun(apiKey, agentId, runId),
  keyFor: keyForPoll,
  cancel: (apiKey, agentId, runId) => cancelCursorRun({ apiKey }, agentId, runId),
  dispatchWriteStep: dispatchWriteStepDefault,
}

async function endStep(db: SupabaseClient, step: AuditStepRow, status: 'passed' | 'failed', fields: { output?: string; notes?: string }): Promise<boolean> {
  const now = new Date().toISOString()
  const { data, error } = await db
    .from('skill_pipeline_step_runs')
    .update({ status, finished_at: now, updated_at: now, ...(fields.output !== undefined ? { output: fields.output } : {}), ...(fields.notes ? { notes: fields.notes.slice(0, 1000) } : {}) })
    .eq('id', step.id)
    .eq('status', 'running')
    .select('id')
  return !error && !!data && data.length > 0
}

async function failRun(db: SupabaseClient, runId: string): Promise<void> {
  await db.from('skill_pipeline_runs').update({ status: 'failed', finished_at: new Date().toISOString() }).eq('id', runId).in('status', ['pending', 'running'])
}

/**
 * Start one pending read-only step. The claim (pending → running) is one conditional update, so two
 * ticks never start two agents. Returns what happened; never throws for a refusal (the step fails).
 */
export async function startAuditStep(
  db: SupabaseClient,
  run: AuditRunRow,
  step: AuditStepRow,
  deps: AuditStepDeps = defaultAuditStepDeps,
  now = new Date(),
): Promise<'started' | 'failed' | 'skipped'> {
  const at = now.toISOString()
  const { data: claimed, error: claimErr } = await db
    .from('skill_pipeline_step_runs')
    .update({ status: 'running', started_at: at, updated_at: at })
    .eq('id', step.id)
    .eq('status', 'pending')
    .select('id')
  if (claimErr || !claimed || claimed.length === 0) return 'skipped'
  const running = { ...step, status: 'running', started_at: at }
  const fail = async (why: string, notes = `Not started: ${why}`) => {
    await endStep(db, running, 'failed', { notes })
    await failRun(db, run.id)
    return 'failed' as const
  }
  try {
    // A verification checks another run's stored answer and carries no skill text.
    const given = run.verifies_run_id ? null : await packetForStep(db, { id: run.id, project_id: run.project_id, packet: run.context_packet }, step.step_index)
    if (given && !given.ok) return await fail(given.why, given.why)
    // An agent opens the repo, if only to read it: "Pause: Coding agents" and the safety stops hold it too (ADR 0121).
    const safety = await safetyCheck(db, run.project_id, 'fix', { log: alog, tryAgain: true })
    if (!safety.allowed) return await fail(safety.reason)
    const noAgent = await noAgentStart(db, run.project_id)
    if (noAgent) return await fail(noAgent.reason)
    const repo = await deps.repo(db, run.project_id, run.audit_repo_url ? { url: run.audit_repo_url } : {})
    if (!repo) return await fail(run.audit_repo_url ? 'the repo chosen for this audit is no longer linked to the app.' : 'the app has no connected GitHub repo.')
    const repoUrl = repo.url
    const payer = await deps.payer(db, run.project_id, run.cursor_key_id, { repoUrl, viewerId: run.created_by })
    if (!payer.ok) return await fail(payer.message)
    // A verification checks another model's answer: its family is never picked, and its own arm is verify:<skill>.
    let source: { model: string; output: string } | null = null
    if (run.verifies_run_id) {
      const { data: src } = await db.from('skill_pipeline_step_runs').select('model, output').eq('run_id', run.verifies_run_id).order('step_index', { ascending: true }).limit(1).maybeSingle()
      const row = src as { model?: string | null; output?: string | null } | null
      if (!row?.output || !row.model) return await fail('the audit it verifies has no stored answer.')
      source = { model: row.model, output: row.output }
    }
    const arm = source ? `verify:${step.skill_slug}`.slice(0, 80) : step.skill_slug
    const avoidFamily = run.avoid_family ?? null
    if (source && !avoidFamily) return await fail('a verification needs the family to avoid.')
    // The pool furthest behind pace on the paying key (auditPoolHint); a pick with no model on it goes again without the hint.
    const { usage, caps } = await deps.keyUsage(db, payer.keyId).catch(() => ({ usage: null, caps: { first: 98, other: 98 } }))
    const poolHint = auditPoolHint(usage, caps, now)
    const base = { projectId: run.project_id, role: 'plan' as const, attemptId: step.id, namedKeyId: payer.keyId, skillSlug: arm, avoidFamily }
    let pick = await deps.pick(db, { ...base, poolHint })
    if (!pick.ok && poolHint) pick = await deps.pick(db, base)
    if (!pick.ok) return await fail(`the router found no model (${pick.why}).`)
    // Only the payer pays: a pick priced on any other account starts nothing.
    if (pick.keyId !== payer.keyId) return await fail('the router priced another account than the one that pays.')
    // One commit for the whole run, chosen and recorded before its first agent starts. A later step never
    // picks one: the run would then claim a commit that its earlier steps did not read.
    const sha = run.audit_repo_sha ?? (step.step_index === 0 ? await deps.headSha(db, run.project_id, repo).catch(() => null) : null)
    const uncovered = repo.uncovered
    const { error: covErr } = await db.from('skill_pipeline_runs').update({ audit_repo_url: repoUrl, audit_repo_sha: sha, audit_uncovered_repos: uncovered }).eq('id', run.id)
    if (covErr) return await fail('the repo and commit it reads could not be saved.')
    const { skill } = await findActiveSkillBySlug<{ slug: string; body_md?: string | null }>(db, step.skill_slug, 'body_md', await skillScope(db, [run.project_id]))
    const { count } = await db.from('skill_pipeline_step_runs').select('id', { count: 'exact', head: true }).eq('run_id', run.id)
    const started = await deps.start({
      apiKey: payer.apiKey,
      seed: `skill-step:${step.id}`,
      repoUrl,
      ...(sha ? { startingRef: sha } : {}),
      prompt: source
        ? buildVerifyStepPrompt({ skillSlug: step.skill_slug, sourceModel: source.model, sourceAnswer: source.output })
        : buildAuditStepPrompt({ skillSlug: step.skill_slug, skillBody: skill?.body_md ?? null, contextPacket: given?.packet ?? null, stepIndex: step.step_index, stepCount: count ?? step.step_index + 1, repoUrl, uncovered }),
      model: pick.spec,
      name: `Mushi Mushi ${source ? 'verify' : 'audit'} ${step.skill_slug.slice(0, 40)}`,
    })
    await deps.markPaid(db, payer.keyId)
    const decisionId = await deps.record(db, { projectId: run.project_id, attemptId: null, pick: pick as Exclude<RolePick, { ok: false }>, keyId: payer.keyId, runAgentId: started.agentId })
    // The skill's own arm (model-router-skill-arm.ts): its outcome is written when the step ends.
    if (decisionId) await db.from('model_router_decisions').update({ skill_slug: arm }).eq('id', decisionId)
    const { error } = await db
      .from('skill_pipeline_step_runs')
      .update({ agent_ref: started.agentId, agent_run_id: started.runId, model: pick.spec.slice(0, 200), cursor_key_id: payer.keyId, router_decision_id: decisionId, updated_at: new Date().toISOString() })
      .eq('id', step.id)
    if (error) alog.warn('audit step started but not stored', { stepId: step.id, agentId: started.agentId, err: error.message })
    return 'started'
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    alog.warn('audit step not started', { stepId: step.id, err: message })
    return await fail(message.slice(0, 300))
  }
}

/** After a step ended: the next step, or the pipeline's end. */
async function afterStep(db: SupabaseClient, run: AuditRunRow, step: AuditStepRow, passed: boolean, deps: AuditStepDeps): Promise<void> {
  if (!passed) return failRun(db, run.id)
  const { data: next } = await db.from('skill_pipeline_step_runs').select(STEP_COLUMNS).eq('run_id', run.id).eq('step_index', step.step_index + 1).maybeSingle()
  const n = next as AuditStepRow | null
  if (n && n.status === 'pending') {
    // A read-only next step is started by the pending scan of this same tick.
    if (!n.read_only) await deps.dispatchWriteStep(db, run, n.step_index, n.skill_slug)
    return
  }
  const { data: all } = await db.from('skill_pipeline_step_runs').select('status').eq('run_id', run.id)
  if ((all ?? []).every((s) => ['passed', 'skipped'].includes((s as { status: string }).status))) {
    await db.from('skill_pipeline_runs').update({ status: 'completed', finished_at: new Date().toISOString() }).eq('id', run.id).in('status', ['pending', 'running'])
  }
}

export interface AuditAdvanceSummary {
  scanned: number
  waiting: number
  passed: number
  failed: number
  started: number
  errors: number
}

async function loadRun(db: SupabaseClient, runId: string): Promise<AuditRunRow | null> {
  const { data } = await db.from('skill_pipeline_runs').select(RUN_COLUMNS).eq('id', runId).maybeSingle()
  return (data as AuditRunRow | null) ?? null
}

/** One tick of every read-only step (agent-status-poll). */
export async function advanceAuditSteps(db: SupabaseClient, opts: { now?: Date; deps?: AuditStepDeps } = {}): Promise<AuditAdvanceSummary> {
  const now = opts.now ?? new Date()
  const deps = opts.deps ?? defaultAuditStepDeps
  const summary: AuditAdvanceSummary = { scanned: 0, waiting: 0, passed: 0, failed: 0, started: 0, errors: 0 }

  // 1. Running steps. Before migration 20261217150000 there is no read_only column: nothing to do.
  const { data: running, error } = await db.from('skill_pipeline_step_runs').select(STEP_COLUMNS).eq('read_only', true).eq('status', 'running').limit(AUDIT_BATCH)
  if (error) return summary
  for (const step of (running ?? []) as AuditStepRow[]) {
    summary.scanned++
    const run = await loadRun(db, step.run_id)
    if (!run) continue
    if (!step.agent_ref || !step.cursor_key_id) {
      const t = Date.parse(step.started_at ?? '')
      if (Number.isFinite(t) && now.getTime() - t >= NO_AGENT_GRACE_MS && (await endStep(db, step, 'failed', { notes: 'The read-only agent never started.' }))) {
        summary.failed++
        await failRun(db, run.id)
      } else summary.waiting++
      continue
    }
    let result: ReadOnlyRun | null = null
    let apiKey: string | null = null
    try {
      apiKey = await deps.keyFor(db, run.project_id, step.cursor_key_id)
      if (apiKey) result = await deps.readRun(apiKey, step.agent_ref, step.agent_run_id)
    } catch (err) {
      alog.warn('audit run not read (next tick, or the time limit)', { stepId: step.id, err: err instanceof Error ? err.message : String(err) })
    }
    const outcome = auditStepOutcome(result, step.started_at, now)
    if (outcome.kind === 'wait') {
      summary.waiting++
      continue
    }
    if (outcome.kind === 'timed_out' && apiKey && (result?.runId ?? step.agent_run_id)) {
      await deps.cancel(apiKey, step.agent_ref, (result?.runId ?? step.agent_run_id)!).catch(() => null)
    }
    // The arm's outcome: a refusal or a failed run is a failure for (skill, model); see AuditArmOutcome.
    const armOutcome: AuditArmOutcome = outcome.kind === 'done' ? classifyAuditAnswer(outcome.output) : 'failed'
    // A refusal keeps its answer for the reviewer but does not pass the step.
    const passed = outcome.kind === 'done' && armOutcome !== 'refused'
    const coverage = run.audit_repo_url ? { repoUrl: run.audit_repo_url, sha: run.audit_repo_sha ?? null, uncovered: run.audit_uncovered_repos ?? [] } : null
    const fields = outcome.kind === 'done'
      ? { output: withAuditCoverage(outcome.output, coverage), ...(passed ? {} : { notes: 'The model refused this skill; the router counts it against this model for this skill.' }) }
      : { notes: outcome.kind === 'failed' ? outcome.why : 'The read-only run did not finish in time and was stopped.' }
    const ended = await endStep(db, step, passed ? 'passed' : 'failed', fields)
    if (!ended) continue
    if (step.router_decision_id) {
      const ms = result?.durationMs
      await db.from('model_router_decisions').update({ run_finished_at: now.toISOString(), run_duration_ms: typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : null, audit_outcome: armOutcome }).eq('id', step.router_decision_id).is('run_finished_at', null)
    }
    if (passed) summary.passed++
    else summary.failed++
    // A finished verification settles the findings already filed from the audit it checked.
    if (passed && run.verifies_run_id) {
      await applyVerdicts(db, run).catch((err) => alog.warn('verdicts not put on the filed reports', { runId: run.id, err: err instanceof Error ? err.message : String(err) }))
    }
    try {
      await afterStep(db, run, step, passed, deps)
    } catch (err) {
      summary.errors++
      alog.warn('audit pipeline not moved on', { runId: run.id, err: err instanceof Error ? err.message : String(err) })
    }
  }

  // 2. Pending read-only steps whose turn has come: the run is a running cloud run and the step
  //    before it (if any) passed.
  const { data: pending } = await db.from('skill_pipeline_step_runs').select(STEP_COLUMNS).eq('read_only', true).eq('status', 'pending').order('step_index', { ascending: true }).limit(AUDIT_BATCH)
  for (const step of (pending ?? []) as AuditStepRow[]) {
    const run = await loadRun(db, step.run_id)
    if (!run || run.mode !== 'cloud' || run.status !== 'running') continue
    if (step.step_index > 0) {
      const { data: prev } = await db.from('skill_pipeline_step_runs').select('status').eq('run_id', run.id).eq('step_index', step.step_index - 1).maybeSingle()
      if ((prev as { status?: string } | null)?.status !== 'passed') continue
    }
    const r = await startAuditStep(db, run, step, deps, now)
    if (r === 'started') summary.started++
    else if (r === 'failed') summary.failed++
  }

  if (summary.scanned || summary.started) alog.info('audit-steps.advanced', { ...summary })
  return summary
}
