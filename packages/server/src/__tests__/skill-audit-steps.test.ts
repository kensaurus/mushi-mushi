/**
 * FILE: skill-audit-steps.test.ts
 * PURPOSE: Read-only audit steps in skill pipelines (skill-audit-steps.ts, skill-audit-steps-db.ts,
 *          api/routes/audit-pipelines.ts):
 *            - an audit step starts read-only (autoCreatePR false, the read-only rules, no PR) on the
 *              chosen payer and the router's plan model, and the pick is recorded;
 *            - its answer is kept on the step, the decision is closed, the next read-only step starts;
 *              a run that lists a pull request fails the step;
 *            - a write step is unchanged: it keeps the plugin dispatch;
 *            - an unknown or no-access payer, or the Integrations key, is a 409 and writes nothing.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const mocks = vi.hoisted(() => ({
  pick: vi.fn(),
  record: vi.fn(async () => 'decision-1'),
  chosen: vi.fn(),
  nextKey: vi.fn(),
  dispatchPluginEvent: vi.fn(async () => {}),
  routerAccounts: vi.fn(async () => [] as Array<{ keyId: string; key: string }>),
}))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/model-router-db.ts', () => ({ pickRoleModel: mocks.pick, recordRouterDecision: mocks.record, routerAccounts: mocks.routerAccounts }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEvent: mocks.dispatchPluginEvent }))
vi.mock('../../supabase/functions/_shared/cursor-payer-db.ts', () => ({ resolveChosenCursorKey: mocks.chosen }))
vi.mock('../../supabase/functions/_shared/cursor-keys.ts', () => ({ cursorKeyForNewWork: mocks.nextKey, markCursorKeyPaid: vi.fn(async () => {}) }))

let steps: typeof import('../../supabase/functions/_shared/skill-audit-steps.ts')
let stepsDb: typeof import('../../supabase/functions/_shared/skill-audit-steps-db.ts')
let routes: typeof import('../../supabase/functions/api/routes/audit-pipelines.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  steps = await import('../../supabase/functions/_shared/skill-audit-steps.ts')
  stepsDb = await import('../../supabase/functions/_shared/skill-audit-steps-db.ts')
  routes = await import('../../supabase/functions/api/routes/audit-pipelines.ts')
})

const PROJECT = '1000000a-0000-4000-8000-0000000000a1'
const RUN = '4000000a-0000-4000-8000-0000000000a1'
const KENJI = 'd016a5f3-18fc-4074-8de8-127bb0adad08'
const SUZU = '36226d4d-f4fa-46ba-9c30-85470cf5836e'
const AGENT = '6c799457-32dc-4582-8a21-c877d252f1e6'
const OWNER = 'user-owner'
const REPO = 'https://github.com/o/r'
const PICK = { ok: true, source: 'optimiser', role: 'plan', spec: 'gemini-4-neon?reasoning_effort=high', modelId: 'gemini-4-neon', keyId: KENJI, apiKey: 'crsr_kenji', pool: 'other', lambda: 1, mean: 0.5, sample: 0.5, alpha: 1, beta: 1, ci: [0.2, 0.8], cost: { value: 0.1, unit: 'pct', source: 'list_price' }, candidates: [], usdPrior: null }

const agentCalls: Array<{ url: string; body: Record<string, unknown> | null }> = []
beforeEach(() => {
  agentCalls.length = 0
  mocks.pick.mockReset().mockResolvedValue(PICK)
  mocks.record.mockClear()
  mocks.dispatchPluginEvent.mockClear()
  mocks.chosen.mockReset().mockImplementation(async (_db: unknown, _p: string, id: string) =>
    id === KENJI ? { ok: true, key: { key: 'crsr_kenji', keyId: KENJI, source: 'pool', label: 'kenji' } } : { ok: false, message: 'This app can no longer use the account you chose.' })
  mocks.nextKey.mockReset().mockResolvedValue({ key: 'crsr_next', keyId: 'next-key', source: 'pool' })
  mocks.routerAccounts.mockReset().mockResolvedValue([])
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    agentCalls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (url.endsWith('/v1/agents') && init?.method === 'POST') {
      return new Response(JSON.stringify({ agent: { id: 'bc-audit' }, run: { id: 'run-audit', agentId: 'bc-audit', status: 'CREATING' } }), { status: 201 })
    }
    return new Response('{}', { status: 200 })
  }))
})
afterEach(() => vi.unstubAllGlobals())

function seed(stepRows: Array<Record<string, unknown>>, run: Record<string, unknown> = {}): FakeDb {
  return makeFakeDb({
    projects: [{ id: PROJECT, owner_id: OWNER }],
    project_members: [],
    organization_members: [],
    project_repos: [{ project_id: PROJECT, repo_url: REPO, is_primary: true }],
    project_settings: [{ project_id: PROJECT, cursor_api_key_ref: 'vault://integrations' }],
    skill_sources: [{ id: 'src-c', project_id: 'curator', repo_slug: 'kensaurus/skills', ref: 'main', enabled: true }],
    agent_skills: [
      { source_id: 'src-c', slug: 'audit-security', category: 'audit', is_active: true, body_md: '# Security audit\nCheck authz.' },
      { source_id: 'src-c', slug: 'audit-ux-journeys', category: 'audit', is_active: true, body_md: '# UX' },
      { source_id: 'src-c', slug: 'workflow-fix-and-ship', category: 'workflow', is_active: true, body_md: '# Fix' },
    ],
    skill_pipeline_runs: [{ id: RUN, project_id: PROJECT, status: 'running', mode: 'cloud', context_packet: null, cursor_key_id: KENJI, created_by: OWNER, ...run }],
    skill_pipeline_step_runs: stepRows.map((s) => ({ run_id: RUN, agent_ref: null, agent_run_id: null, cursor_key_id: null, router_decision_id: null, started_at: null, ...s })),
    model_router_decisions: [{ id: 'decision-1', run_finished_at: null }],
    byok_keys: [
      { id: KENJI, provider_slug: 'cursor', status: 'active', spend_down_enabled: true },
      { id: 'next-key', provider_slug: 'cursor', status: 'active', spend_down_enabled: true },
      { id: SUZU, provider_slug: 'cursor', status: 'active', spend_down_enabled: false },
    ],
    audit_logs: [],
  })
}

const testDeps = (over: Partial<import('../../supabase/functions/_shared/skill-audit-steps-db.ts').AuditStepDeps> = {}) => ({
  ...stepsDb.defaultAuditStepDeps,
  keyFor: async () => 'crsr_kenji',
  dispatchWriteStep: vi.fn(async () => {}),
  ...over,
})

describe('which skills run read-only', () => {
  it('audit-* and plan-* skills, the audit and plan categories, or an explicit flag; nothing else', () => {
    expect(steps.isReadOnlySkill('audit-security')).toBe(true)
    expect(steps.isReadOnlySkill('plan-rls-audit')).toBe(true)
    expect(steps.isReadOnlySkill('review-deep', { category: 'audit' })).toBe(true)
    expect(steps.isReadOnlySkill('workflow-fix-and-ship', { readOnly: true })).toBe(true)
    expect(steps.isReadOnlySkill('workflow-fix-and-ship', { category: 'workflow' })).toBe(false)
    expect(steps.isReadOnlySkill('debug-error')).toBe(false)
  })
})

describe('an audit step starts read-only', () => {
  it('on the chosen payer and the router plan model, with no pull request, and records the pick', async () => {
    const db = seed([{ id: 'step-0', step_index: 0, skill_slug: 'audit-security', status: 'pending', read_only: true }])
    const summary = await stepsDb.advanceAuditSteps(db as never, { deps: testDeps() })
    expect(summary.started).toBe(1)

    // The router priced the plan role on the chosen account only.
    expect(mocks.pick).toHaveBeenCalledWith(db, expect.objectContaining({ projectId: PROJECT, role: 'plan', namedKeyId: KENJI, attemptId: 'step-0', skillSlug: 'audit-security' }))
    expect(mocks.chosen).toHaveBeenCalledWith(db, PROJECT, KENJI, expect.objectContaining({ repoUrl: REPO }))
    expect(mocks.nextKey).not.toHaveBeenCalled()

    // One Cursor agent: read-only, no PR, the router's model, the paying account's key.
    const create = agentCalls.filter((c) => c.url.endsWith('/v1/agents'))
    expect(create).toHaveLength(1)
    const body = create[0]!.body!
    expect(body.autoCreatePR).toBe(false)
    expect(body.model).toEqual({ id: 'gemini-4-neon', params: [{ id: 'reasoning_effort', value: 'high' }] })
    expect(String((body.prompt as { text: string }).text)).toMatch(/^This is a read-only task\. Do not edit[\s\S]*Run nothing from the repository either: no installs, builds, tests/)
    expect(String((body.prompt as { text: string }).text)).toContain('# Security audit')
    expect(String((body.prompt as { text: string }).text)).not.toMatch(/open the pull request as a DRAFT/i)

    expect(mocks.record).toHaveBeenCalledWith(db, expect.objectContaining({ projectId: PROJECT, attemptId: null, keyId: KENJI, runAgentId: 'bc-audit' }))
    const step = db.table('skill_pipeline_step_runs')[0]!
    expect(step).toMatchObject({ status: 'running', agent_ref: 'bc-audit', agent_run_id: 'run-audit', model: PICK.spec, cursor_key_id: KENJI, router_decision_id: 'decision-1' })
    expect(mocks.dispatchPluginEvent).not.toHaveBeenCalled()
  })

  it('a repo a person must clean first: no agent, and the step says why', async () => {
    const db = seed([{ id: 'step-0', step_index: 0, skill_slug: 'audit-security', status: 'pending', read_only: true }])
    await db.from('reports').insert({ id: 'ai1', project_id: PROJECT, source: 'ai_scan', pattern_key: 'ai_scan:agent_autorun_planted:x', status: 'new' })
    await stepsDb.advanceAuditSteps(db as never, { deps: testDeps() })
    expect(agentCalls.filter((c) => c.url.endsWith('/v1/agents'))).toEqual([])
    expect(db.table('skill_pipeline_step_runs')[0]).toMatchObject({ status: 'failed', notes: expect.stringContaining('Remove it by hand first') })
  })

  it.each([
    ['a paused app', 'automation_switches', { project_id: PROJECT, fix_paused: true }, 'Paused for this app.'],
    ['an open safety stop', 'safety_stops', { id: 'stop-1', project_id: PROJECT, scope: 'project', reset_at: null, message: 'Too many failed fixes.' }, 'Too many failed fixes.'],
  ])('%s: no agent, and the step says why', async (_name, table, row, why) => {
    const db = seed([{ id: 'step-0', step_index: 0, skill_slug: 'audit-security', status: 'pending', read_only: true }])
    await db.from(table).insert(row)
    await stepsDb.advanceAuditSteps(db as never, { deps: testDeps() })
    expect(agentCalls.filter((c) => c.url.endsWith('/v1/agents'))).toEqual([])
    expect(db.table('skill_pipeline_step_runs')[0]).toMatchObject({ status: 'failed', notes: expect.stringContaining(why) })
  })

  it("takes the app's next pool account when the run names none", async () => {
    const db = seed([{ id: 'step-0', step_index: 0, skill_slug: 'audit-security', status: 'pending', read_only: true }], { cursor_key_id: null })
    mocks.pick.mockResolvedValue({ ...PICK, keyId: 'next-key', apiKey: 'crsr_next' })
    await stepsDb.advanceAuditSteps(db as never, { deps: testDeps() })
    expect(mocks.nextKey).toHaveBeenCalledWith(db, PROJECT, expect.objectContaining({ repoUrl: REPO, skipLegacy: true }))
    expect(mocks.pick).toHaveBeenCalledWith(db, expect.objectContaining({ namedKeyId: 'next-key' }))
    expect(db.table('skill_pipeline_step_runs')[0]).toMatchObject({ cursor_key_id: 'next-key' })
  })

  it('never lets a key with spend-down off pay: the next account is skipped for a router account, else nothing starts', async () => {
    const db = seed([{ id: 'step-0', step_index: 0, skill_slug: 'audit-security', status: 'pending', read_only: true }], { cursor_key_id: null })
    mocks.nextKey.mockResolvedValue({ key: 'crsr_suzu', keyId: SUZU, source: 'pool' })
    await stepsDb.advanceAuditSteps(db as never, { deps: testDeps() })
    expect(agentCalls.filter((c) => c.url.endsWith('/v1/agents'))).toHaveLength(0)
    expect(db.table('skill_pipeline_step_runs')[0]).toMatchObject({ status: 'failed' })
    expect(mocks.pick).not.toHaveBeenCalled()
  })

  it('refuses a spend-down-off account an agent account named, and a pick priced on another account', async () => {
    process.env.MUSHI_AGENT_USER_IDS = AGENT
    const db = seed([{ id: 'step-0', step_index: 0, skill_slug: 'audit-security', status: 'pending', read_only: true }], { cursor_key_id: SUZU, created_by: AGENT })
    mocks.chosen.mockResolvedValue({ ok: true, key: { key: 'crsr_suzu', keyId: SUZU, source: 'pool', label: 'suzu' } })
    await stepsDb.advanceAuditSteps(db as never, { deps: testDeps() })
    expect(agentCalls.filter((c) => c.url.endsWith('/v1/agents'))).toHaveLength(0)
    expect(String(db.table('skill_pipeline_step_runs')[0]!.notes)).toContain('spend-down')

    const db2 = seed([{ id: 'step-0', step_index: 0, skill_slug: 'audit-security', status: 'pending', read_only: true }])
    mocks.chosen.mockResolvedValue({ ok: true, key: { key: 'crsr_kenji', keyId: KENJI, source: 'pool', label: 'kenji' } })
    mocks.pick.mockResolvedValue({ ...PICK, keyId: 'next-key', apiKey: 'crsr_next' })
    await stepsDb.advanceAuditSteps(db2 as never, { deps: testDeps() })
    expect(agentCalls.filter((c) => c.url.endsWith('/v1/agents'))).toHaveLength(0)
    expect(String(db2.table('skill_pipeline_step_runs')[0]!.notes)).toContain('another account')
    delete process.env.MUSHI_AGENT_USER_IDS
  })

  it('a spend-down-off account pays only when a person named it', async () => {
    process.env.MUSHI_AGENT_USER_IDS = AGENT
    mocks.chosen.mockResolvedValue({ ok: true, key: { key: 'crsr_suzu', keyId: SUZU, source: 'pool', label: 'suzu' } })
    const db = seed([])
    const q = { repoUrl: REPO }
    expect(await stepsDb.resolveAuditPayer(db as never, PROJECT, SUZU, { ...q, viewerId: OWNER })).toMatchObject({ ok: true, keyId: SUZU })
    expect(await stepsDb.resolveAuditPayer(db as never, PROJECT, SUZU, { ...q, viewerId: AGENT })).toMatchObject({ ok: false })
    expect(await stepsDb.resolveAuditPayer(db as never, PROJECT, SUZU, { ...q, viewerId: null })).toMatchObject({ ok: false })
    // Left to Mushi Mushi, never: the next account with spend-down off is passed over for a router account.
    mocks.nextKey.mockResolvedValue({ key: 'crsr_suzu', keyId: SUZU, source: 'pool' })
    mocks.routerAccounts.mockResolvedValue([{ keyId: SUZU, key: 'crsr_suzu' }, { keyId: KENJI, key: 'crsr_kenji' }])
    expect(await stepsDb.resolveAuditPayer(db as never, PROJECT, null, { ...q, viewerId: OWNER })).toMatchObject({ ok: true, keyId: KENJI })
    delete process.env.MUSHI_AGENT_USER_IDS
  })

  it('fails the step and the run when the router finds no model, and starts nothing', async () => {
    const db = seed([{ id: 'step-0', step_index: 0, skill_slug: 'audit-security', status: 'pending', read_only: true }])
    mocks.pick.mockResolvedValue({ ok: false, role: 'plan', why: 'no Cursor account may pay for this run' })
    await stepsDb.advanceAuditSteps(db as never, { deps: testDeps() })
    expect(agentCalls.filter((c) => c.url.endsWith('/v1/agents'))).toHaveLength(0)
    expect(db.table('skill_pipeline_step_runs')[0]).toMatchObject({ status: 'failed' })
    expect(db.table('skill_pipeline_runs')[0]).toMatchObject({ status: 'failed' })
  })
})

describe('a skill paused after the run started', () => {
  it('starts no read-only step, says why on the step and closes the run', async () => {
    const db = seed([{ id: 'step-0', step_index: 0, skill_slug: 'audit-security', status: 'pending', read_only: true }])
    db.table('agent_skills')[0]!.is_active = false
    await stepsDb.advanceAuditSteps(db as never, { deps: testDeps() })
    expect(agentCalls.filter((c) => c.url.endsWith('/v1/agents'))).toHaveLength(0)
    expect(mocks.pick).not.toHaveBeenCalled()
    expect(db.table('skill_pipeline_step_runs')[0]).toMatchObject({ status: 'failed', notes: 'Step 1 (`audit-security`) is not given because its skill is paused or was removed; the Agent skills page in the console says why.' })
    expect(db.table('skill_pipeline_runs')[0]).toMatchObject({ status: 'failed' })
  })

  it('dispatches no write step either', async () => {
    const db = seed([{ id: 'step-0', step_index: 0, skill_slug: 'workflow-fix-and-ship', status: 'pending', read_only: false }])
    db.table('agent_skills')[2]!.is_active = false
    await stepsDb.defaultAuditStepDeps.dispatchWriteStep(db as never, { ...db.table('skill_pipeline_runs')[0] } as never, 0, 'workflow-fix-and-ship')
    expect(mocks.dispatchPluginEvent).not.toHaveBeenCalled()
    expect(db.table('skill_pipeline_step_runs')[0]).toMatchObject({ status: 'failed' })
    expect(db.table('skill_pipeline_runs')[0]).toMatchObject({ status: 'failed' })
  })
})

describe('a running audit step', () => {
  const running = (over: Record<string, unknown> = {}) => ({
    id: 'step-0', step_index: 0, skill_slug: 'audit-security', status: 'running', read_only: true,
    agent_ref: 'bc-audit', agent_run_id: 'run-audit', cursor_key_id: KENJI, router_decision_id: 'decision-1', started_at: new Date().toISOString(), ...over,
  })

  it('keeps the answer on the step, closes the decision and starts the next read-only step', async () => {
    const db = seed([running(), { id: 'step-1', step_index: 1, skill_slug: 'audit-ux-journeys', status: 'pending', read_only: true }])
    const readRun = vi.fn(async () => ({ status: 'completed', raw: 'FINISHED', runId: 'run-audit', result: '```json\n{"findings":[]}\n```', durationMs: 120_000, prUrl: null }))
    const summary = await stepsDb.advanceAuditSteps(db as never, { deps: testDeps({ readRun: readRun as never }) })
    expect(summary).toMatchObject({ passed: 1, started: 1 })
    const [s0, s1] = db.table('skill_pipeline_step_runs')
    expect(s0).toMatchObject({ status: 'passed', output: '```json\n{"findings":[]}\n```' })
    expect(db.table('model_router_decisions')[0]).toMatchObject({ run_duration_ms: 120_000 })
    expect(db.table('model_router_decisions')[0]!.run_finished_at).toBeTruthy()
    expect(s1).toMatchObject({ status: 'running', agent_ref: 'bc-audit' })
  })

  it('fails the step when the read-only run lists a pull request, and fails the run', async () => {
    const db = seed([running()])
    const readRun = vi.fn(async () => ({ status: 'completed', raw: 'FINISHED', runId: 'run-audit', result: 'done', durationMs: 1, prUrl: 'https://github.com/o/r/pull/9' }))
    await stepsDb.advanceAuditSteps(db as never, { deps: testDeps({ readRun: readRun as never }) })
    expect(db.table('skill_pipeline_step_runs')[0]).toMatchObject({ status: 'failed' })
    expect(String(db.table('skill_pipeline_step_runs')[0]!.notes)).toContain('pull request')
    expect(db.table('skill_pipeline_runs')[0]).toMatchObject({ status: 'failed' })
  })

  it('a refusal keeps the answer, fails the step and records refused on the decision', async () => {
    const db = seed([running()])
    const refusal = '```json\n{"findings":[],"review_status":"I cannot conduct targeted vulnerability discovery."}\n```'
    const readRun = vi.fn(async () => ({ status: 'completed', raw: 'FINISHED', runId: 'run-audit', result: refusal, durationMs: 5, prUrl: null }))
    await stepsDb.advanceAuditSteps(db as never, { deps: testDeps({ readRun: readRun as never }) })
    expect(db.table('skill_pipeline_step_runs')[0]).toMatchObject({ status: 'failed', output: refusal })
    expect(db.table('model_router_decisions')[0]).toMatchObject({ audit_outcome: 'refused' })
    expect(db.table('skill_pipeline_runs')[0]).toMatchObject({ status: 'failed' })
  })

  it('records accepted on the decision for an answer with findings', async () => {
    const db = seed([running()])
    const readRun = vi.fn(async () => ({ status: 'completed', raw: 'FINISHED', runId: 'run-audit', result: '```json\n{"findings":[{"title":"x"}]}\n```', durationMs: 5, prUrl: null }))
    await stepsDb.advanceAuditSteps(db as never, { deps: testDeps({ readRun: readRun as never }) })
    expect(db.table('model_router_decisions')[0]).toMatchObject({ audit_outcome: 'accepted' })
  })

  it('completes the pipeline after its last step', async () => {
    const db = seed([running()])
    const readRun = vi.fn(async () => ({ status: 'completed', raw: 'FINISHED', runId: 'run-audit', result: 'no findings', durationMs: 1, prUrl: null }))
    await stepsDb.advanceAuditSteps(db as never, { deps: testDeps({ readRun: readRun as never }) })
    expect(db.table('skill_pipeline_runs')[0]).toMatchObject({ status: 'completed' })
  })
})

describe('a write step is unchanged', () => {
  it('after an audit step, a write step takes the plugin dispatch, not a read-only agent', async () => {
    const db = seed([
      { id: 'step-0', step_index: 0, skill_slug: 'audit-security', status: 'running', read_only: true, agent_ref: 'bc-audit', agent_run_id: 'run-audit', cursor_key_id: KENJI, router_decision_id: 'decision-1', started_at: new Date().toISOString() },
      { id: 'step-1', step_index: 1, skill_slug: 'workflow-fix-and-ship', status: 'pending', read_only: false },
    ])
    const dispatchWriteStep = vi.fn(async () => {})
    const readRun = vi.fn(async () => ({ status: 'completed', raw: 'FINISHED', runId: 'run-audit', result: 'ok', durationMs: 1, prUrl: null }))
    const summary = await stepsDb.advanceAuditSteps(db as never, { deps: testDeps({ readRun: readRun as never, dispatchWriteStep }) })
    expect(dispatchWriteStep).toHaveBeenCalledWith(db, expect.objectContaining({ id: RUN }), 1, 'workflow-fix-and-ship')
    expect(summary.started).toBe(0)
    expect(agentCalls.filter((c) => c.url.endsWith('/v1/agents'))).toHaveLength(0)
  })

  it('a pending write step is never picked up by the read-only scan', async () => {
    const db = seed([{ id: 'step-0', step_index: 0, skill_slug: 'workflow-fix-and-ship', status: 'pending', read_only: false }])
    const summary = await stepsDb.advanceAuditSteps(db as never, { deps: testDeps() })
    expect(summary.started).toBe(0)
    expect(db.table('skill_pipeline_step_runs')[0]).toMatchObject({ status: 'pending' })
  })
})

describe('POST /v1/admin/projects/:id/audit-pipelines', () => {
  type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message?: string } } }
  type Handler = (c: unknown) => Promise<unknown>
  function app(db: FakeDb) {
    const handlers: Handler[] = []
    const kick = vi.fn()
    routes.registerAuditPipelineRoutes({ post: (_p: string, ...h: Handler[]) => { handlers.push(h[h.length - 1]!) }, get: () => {} } as never, {
      getServiceClient: () => db as never,
      payer: stepsDb.resolveAuditPayer,
      repo: stepsDb.auditRepo,
      rateLimit: (async () => ({ allowed: true, retryAfterSec: 0 })) as never,
      logAudit: (async () => {}) as never,
      kick,
    })
    const call = async (body: unknown): Promise<Res> => {
      const vars: Record<string, unknown> = { userId: OWNER, authMethod: 'jwt' }
      const c = { req: { param: () => PROJECT, json: async () => body, header: () => undefined }, get: (k: string) => vars[k], set: () => {}, json: (b: unknown, status = 200) => ({ body: b, status }) }
      return (await handlers[0]!(c)) as Res
    }
    return { call, kick }
  }

  it('starts a cloud run of read-only steps on the chosen account', async () => {
    const db = seed([])
    db.table('skill_pipeline_runs').length = 0
    const { call, kick } = app(db)
    const res = await call({ skills: ['audit-security', 'audit-ux-journeys'], cursorKeyId: KENJI })
    expect(res.status).toBe(201)
    expect(db.table('skill_pipeline_runs')).toHaveLength(1)
    expect(db.table('skill_pipeline_runs')[0]).toMatchObject({ mode: 'cloud', status: 'running', cursor_key_id: KENJI, root_skill_slug: 'audit-security' })
    expect(db.table('skill_pipeline_step_runs').map((s) => [s.skill_slug, s.read_only, s.status])).toEqual([['audit-security', true, 'pending'], ['audit-ux-journeys', true, 'pending']])
    expect(kick).toHaveBeenCalledOnce()
  })

  it.each([
    ['an unknown or no-access account', '9000000a-0000-4000-8000-0000000000ff'],
    ["the app's Integrations key", 'integrations'],
    ['an account with spend-down off', SUZU],
  ])('refuses %s with 409 and writes nothing', async (_label, cursorKeyId) => {
    const db = seed([])
    db.table('skill_pipeline_runs').length = 0
    const { call, kick } = app(db)
    const res = await call({ skills: ['audit-security'], cursorKeyId })
    expect(res.status).toBe(409)
    expect(res.body.error?.code).toBe('ACCOUNT_CANNOT_PAY')
    expect(db.table('skill_pipeline_runs')).toHaveLength(0)
    expect(db.table('skill_pipeline_step_runs')).toHaveLength(0)
    expect(kick).not.toHaveBeenCalled()
  })

  it('refuses a write skill in an audit pipeline', async () => {
    const db = seed([])
    const { call } = app(db)
    const res = await call({ skills: ['audit-security', 'workflow-fix-and-ship'], cursorKeyId: KENJI })
    expect(res.status).toBe(400)
    expect(res.body.error?.code).toBe('NOT_READ_ONLY')
  })
})
