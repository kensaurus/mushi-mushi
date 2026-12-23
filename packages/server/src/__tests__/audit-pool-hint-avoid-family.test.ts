/**
 * FILE: audit-pool-hint-avoid-family.test.ts
 * PURPOSE: Audit picks (skill-audit-steps-db.ts startAuditStep):
 *            - pass the pool furthest behind pace on the paying key (auditPoolHint, the screens loop's
 *              rule: need = (cap − used) ÷ hours to reset, a pool within 0.5 of its cap is out); no reading,
 *              no hint, and the pick is unchanged; a hint with no model on that pool goes again without it;
 *            - a verification run (verifyRunId) never picks the family that wrote the answer (avoidFamily):
 *              a Claude author is never verified by Claude, and with only that family on offer there is no
 *              pick and the step fails with that reason, never a same-family pick.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { chooseModel, type CostInput, type RouterInput, type RouterPriorRow } from '../../supabase/functions/_shared/model-router.ts'
import type { CursorModelInfo } from '../../supabase/functions/_shared/cursor-cloud.ts'
import type { CursorUsage } from '../../supabase/functions/_shared/cursor-usage.ts'

const mocks = vi.hoisted(() => ({
  pick: vi.fn(),
  record: vi.fn(async () => 'decision-1'),
  chosen: vi.fn(),
  routerAccounts: vi.fn(async () => [] as Array<{ keyId: string; key: string }>),
}))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/model-router-db.ts', () => ({ pickRoleModel: mocks.pick, recordRouterDecision: mocks.record, routerAccounts: mocks.routerAccounts }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEvent: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/cursor-payer-db.ts', () => ({ resolveChosenCursorKey: mocks.chosen }))
vi.mock('../../supabase/functions/_shared/cursor-keys.ts', () => ({ cursorKeyForNewWork: vi.fn(async () => null), markCursorKeyPaid: vi.fn(async () => {}) }))

let steps: typeof import('../../supabase/functions/_shared/skill-audit-steps.ts')
let stepsDb: typeof import('../../supabase/functions/_shared/skill-audit-steps-db.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  steps = await import('../../supabase/functions/_shared/skill-audit-steps.ts')
  stepsDb = await import('../../supabase/functions/_shared/skill-audit-steps-db.ts')
})

const NOW = new Date('2026-12-17T00:00:00Z')
const RESET = '2026-12-21T00:00:00Z' // 96 hours away
const caps = { first: 97, other: 98 }
const reading = (first: number | null, other: number | null, resetAt: string | null = RESET) => ({ first, other, resetAt })

describe('auditPoolHint (the screens loop rule)', () => {
  it('hints the pool that needs the most points an hour to reach its cap', () => {
    // Kenji on 2026-12-16: Cursor 30.6 used, Other 40.7 used: Cursor has more room left.
    expect(steps.auditPoolHint(reading(30.6, 40.7), caps, NOW)).toBe('first')
    // Cursor fed by the fix loop to 90, Other at 40: Other is furthest behind.
    expect(steps.auditPoolHint(reading(90, 40), caps, NOW)).toBe('other')
  })

  it('never hints a pool within 0.5 of its cap, and gives no hint when both are', () => {
    expect(steps.auditPoolHint(reading(96.6, 97.9), caps, NOW)).toBe(null)
    expect(steps.auditPoolHint(reading(96.6, 10), caps, NOW)).toBe('other')
    expect(steps.auditPoolHint(reading(5, 97.6), caps, NOW)).toBe('first')
  })

  it('gives no hint without a reading or a reset time, or after the reset', () => {
    expect(steps.auditPoolHint(null, caps, NOW)).toBe(null)
    expect(steps.auditPoolHint(reading(10, 10, null), caps, NOW)).toBe(null)
    expect(steps.auditPoolHint(reading(10, 10, '2026-12-16T00:00:00Z'), caps, NOW)).toBe(null)
    expect(steps.auditPoolHint(reading(null, 10), caps, NOW)).toBe('other')
  })
})

// ── The router: avoidFamily ─────────────────────────────────────────────────
const model = (id: string, pid: string): CursorModelInfo => ({ id, parameters: [{ id: pid, values: [{ value: 'high' }] }], variants: [{ params: [{ id: pid, value: 'high' }], isDefault: true }] })
const row = (model_id: string | null, metric: string, value: number, weight: number | null = 5): RouterPriorRow => ({ roles: ['plan', 'write'], model_id, metric, value, weight, params: null, source: 'test', source_url: null, observed_on: '2026-12-17' })
const usage: CursorUsage = { at: '2026-12-16T23:50:00Z', first: 30, other: 40, total: null, resetAt: RESET, onDemand: { enabled: false, spentCents: 0 }, firstModels: ['default'], plan: null }
const routerInput = (catalog: CursorModelInfo[], over: Partial<RouterInput> = {}): RouterInput => ({
  role: 'plan', catalog,
  priors: [row('claude-haiku-5-5', 'cursorbench', 70), row('gemini-4-neon', 'cursorbench', 60), row(null, 'quality_floor_ratio', 0.5, null)],
  outcomes: [], costs: new Map<string, CostInput>([['claude-haiku-5-5', { usd: 0.1, measured: null }], ['gemini-4-neon', { usd: 1, measured: null }]]),
  writeCosts: new Map<string, CostInput>([['claude-haiku-5-5', { usd: 0.1, measured: null }], ['gemini-4-neon', { usd: 1, measured: null }]]),
  k: { first: null, other: null }, accounts: [{ keyId: 'kenji', usage, caps }], now: NOW, seed: 3, draw: 'mean', ...over,
})
const CLAUDE = model('claude-haiku-5-5', 'reasoning_effort')
const GEMINI = model('gemini-4-neon', 'reasoning_effort')

describe('avoidFamily in the router', () => {
  it('picks the cheaper, stronger Claude model with no family to avoid', () => {
    const p = chooseModel(routerInput([CLAUDE, GEMINI]))
    expect(p.ok && p.modelId).toBe('claude-haiku-5-5')
  })

  it('never picks Claude to verify a Claude answer', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const p = chooseModel(routerInput([CLAUDE, GEMINI], { avoidFamily: 'claude', draw: 'thompson', seed }))
      expect(p.ok && p.modelId).toBe('gemini-4-neon')
    }
  })

  it('with only that family on offer, makes no pick and says why, never a same-family pick', () => {
    const p = chooseModel(routerInput([CLAUDE], { avoidFamily: 'claude' }))
    expect(p.ok).toBe(false)
    expect(!p.ok && p.why).toMatch(/same family as the answer it checks \(claude\)/)
  })
})

// ── startAuditStep: the hint and the verification ──────────────────────────
const PROJECT = '1000000a-0000-4000-8000-0000000000b1'
const KENJI = 'd016a5f3-18fc-4074-8de8-127bb0adad08'
const PICK = { ok: true, source: 'optimiser', role: 'plan', spec: 'gemini-4-neon?reasoning_effort=high', modelId: 'gemini-4-neon', keyId: KENJI, apiKey: 'crsr_kenji', pool: 'other', lambda: 1, mean: 0.5, sample: 0.5, alpha: 1, beta: 1, ci: [0.2, 0.8], cost: { value: 0.1, unit: 'pct', source: 'list_price' }, candidates: [], usdPrior: null }
const agentCalls: Array<{ url: string; body: Record<string, unknown> | null }> = []

beforeEach(() => {
  agentCalls.length = 0
  mocks.pick.mockReset().mockResolvedValue(PICK)
  mocks.record.mockClear()
  mocks.chosen.mockReset().mockResolvedValue({ ok: true, key: { key: 'crsr_kenji', keyId: KENJI, source: 'pool', label: 'kenji' } })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    agentCalls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (url.endsWith('/v1/agents') && init?.method === 'POST') return new Response(JSON.stringify({ agent: { id: 'bc-v' }, run: { id: 'run-v', agentId: 'bc-v', status: 'CREATING' } }), { status: 201 })
    return new Response('{}', { status: 200 })
  }))
})
afterEach(() => vi.unstubAllGlobals())

function seed(opts: { usageReading?: unknown; run?: Record<string, unknown>; source?: boolean } = {}): FakeDb {
  return makeFakeDb({
    projects: [{ id: PROJECT, owner_id: 'owner' }],
    project_repos: [{ project_id: PROJECT, repo_url: 'https://github.com/o/r', is_primary: true }],
    project_settings: [{ project_id: PROJECT }],
    skill_sources: [{ id: 'src-c', project_id: 'curator', repo_slug: 'kensaurus/skills', ref: 'main', enabled: true }],
    agent_skills: [{ source_id: 'src-c', slug: 'audit-ux-journeys', category: 'audit', is_active: true, body_md: '# UX' }],
    byok_keys: [{ id: KENJI, provider_slug: 'cursor', status: 'active', spend_down_enabled: true, usage_reading: opts.usageReading ?? null, usage_cap_first: null, usage_cap_other: null }],
    skill_pipeline_runs: [
      { id: 'run-1', project_id: PROJECT, status: 'running', mode: 'cloud', context_packet: null, cursor_key_id: KENJI, created_by: 'owner', avoid_family: null, verifies_run_id: null, ...opts.run },
      { id: 'src-run', project_id: PROJECT, status: 'completed', mode: 'cloud' },
    ],
    skill_pipeline_step_runs: [
      { id: 'step-1', run_id: 'run-1', step_index: 0, skill_slug: 'audit-ux-journeys', status: 'pending', read_only: true, agent_ref: null, agent_run_id: null, cursor_key_id: null, router_decision_id: null, started_at: null },
      ...(opts.source ? [{ id: 'src-step', run_id: 'src-run', step_index: 0, skill_slug: 'audit-ux-journeys', status: 'passed', read_only: true, model: 'claude-haiku-5-5?reasoning_effort=high', output: '1. Save & new makes the next entry shared (use-submit-new-transaction.ts:88)' }] : []),
    ],
    model_router_decisions: [{ id: 'decision-1', skill_slug: null }],
  })
}
const deps = () => ({ ...stepsDb.defaultAuditStepDeps, keyFor: async () => 'crsr_kenji', dispatchWriteStep: vi.fn(async () => {}) })
const stored = (first: number, other: number) => ({ at: '2026-12-16T23:50:00Z', first, other, total: null, resetAt: RESET, onDemand: { enabled: false, spentCents: 0 }, firstModels: [], plan: null })

describe('startAuditStep passes the pool hint', () => {
  it('hints the pool furthest behind pace on the paying key', async () => {
    const db = seed({ usageReading: stored(90, 40) })
    await stepsDb.advanceAuditSteps(db as never, { deps: deps(), now: NOW })
    expect(mocks.pick).toHaveBeenCalledTimes(1)
    expect(mocks.pick).toHaveBeenCalledWith(db, expect.objectContaining({ poolHint: 'other', namedKeyId: KENJI }))
  })

  it('with no reading, picks with no hint (unchanged)', async () => {
    const db = seed()
    await stepsDb.advanceAuditSteps(db as never, { deps: deps(), now: NOW })
    expect(mocks.pick).toHaveBeenCalledTimes(1)
    expect(mocks.pick.mock.calls[0]![1]).toMatchObject({ poolHint: null })
  })

  it('a hint with no model on that pool goes again without the hint', async () => {
    const db = seed({ usageReading: stored(90, 40) })
    mocks.pick.mockResolvedValueOnce({ ok: false, role: 'plan', why: 'not on the other pool' })
    await stepsDb.advanceAuditSteps(db as never, { deps: deps(), now: NOW })
    expect(mocks.pick).toHaveBeenCalledTimes(2)
    expect(mocks.pick.mock.calls[1]![1]).not.toHaveProperty('poolHint')
    expect(db.table('skill_pipeline_step_runs')[0]).toMatchObject({ status: 'running' })
  })
})

describe('a verification run', () => {
  it('passes avoidFamily, prompts to verify the stored answer and records its own arm', async () => {
    const db = seed({ source: true, run: { verifies_run_id: 'src-run', avoid_family: 'claude' } })
    await stepsDb.advanceAuditSteps(db as never, { deps: deps(), now: NOW })
    expect(mocks.pick).toHaveBeenCalledWith(db, expect.objectContaining({ avoidFamily: 'claude', skillSlug: 'verify:audit-ux-journeys' }))
    const text = String((agentCalls.find((c) => c.url.endsWith('/v1/agents'))!.body!.prompt as { text: string }).text)
    expect(text).toContain('read-only verification')
    expect(text).toContain('Save & new makes the next entry shared')
    expect(db.table('model_router_decisions')[0]).toMatchObject({ skill_slug: 'verify:audit-ux-journeys' })
  })

  it('fails with the router reason when only the avoided family could verify, starting nothing', async () => {
    const db = seed({ source: true, run: { verifies_run_id: 'src-run', avoid_family: 'claude' } })
    mocks.pick.mockResolvedValue({ ok: false, role: 'plan', why: 'same family as the answer it checks (claude)' })
    await stepsDb.advanceAuditSteps(db as never, { deps: deps(), now: NOW })
    expect(agentCalls.filter((c) => c.url.endsWith('/v1/agents'))).toHaveLength(0)
    expect(String(db.table('skill_pipeline_step_runs')[0]!.notes)).toContain('same family as the answer it checks (claude)')
  })
})
