/**
 * FILE: model-router-db.test.ts
 * PURPOSE: ADR 0140's reads and writes: which accounts the router may spend (never a key whose
 *          owner left spend-down off, the suzu.haruka case; a person's named payer obeyed), the
 *          live model list cached a day, a published per-run cost before tokens × catalog price
 *          and "unpriced" never made up, the pick order override → setting → optimiser, and the
 *          meter's rise shared among routed runs by run time.
 */
import { describe, expect, it, vi } from 'vitest'
import { createFakeDb, findQueries } from './__stubs__/fake-query-recorder.ts'

const mocks = vi.hoisted(() => ({
  resolveLlmKeys: vi.fn(),
  priceLlmCall: vi.fn(),
  releaseFlagOn: vi.fn(async () => true),
}))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error']) l[k] = () => {}
  l.child = () => l
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({ resolveLlmKeys: mocks.resolveLlmKeys }))
vi.mock('../../supabase/functions/_shared/llm-cost.ts', () => ({ priceLlmCall: mocks.priceLlmCall }))
vi.mock('../../supabase/functions/_shared/rollout.ts', () => ({ releaseFlagOn: mocks.releaseFlagOn }))

const { routerAccounts, loadRouterCatalog, listPriceUsd, pickRoleModel, writerModelAhead, decidePlanStep, CATALOG_TTL_MS } = await import('../../supabase/functions/_shared/model-router-db.ts')
const { apportionMeterDelta } = await import('../../supabase/functions/_shared/model-router-meter.ts')
const { countTierHarm, mergedFixTier } = await import('../../supabase/functions/_shared/model-router-harm.ts')

const NOW = new Date('2026-12-15T12:00:00Z')
const reading = (first: number, other: number) => ({ at: '2026-12-15T11:50:00Z', first, other, total: null, resetAt: '2026-12-21T10:03:41Z', onDemand: { enabled: false, spentCents: 0 }, firstModels: ['grok-4.7', 'composer-2.5'], plan: null })
const KEYS = [
  { id: 'kenji', status: 'active', spend_down_enabled: true, exhausted_until: '2026-11-21T23:59:59Z', usage_reading: reading(7.5, 1.7), usage_cap_first: 97, usage_cap_other: 98 },
  { id: 'kensaurus', status: 'active', spend_down_enabled: true, exhausted_until: null, usage_reading: reading(76.2, 26.1), usage_cap_first: 97, usage_cap_other: 98 },
  { id: 'suzu', status: 'active', spend_down_enabled: false, exhausted_until: null, usage_reading: reading(0.1, 1.3), usage_cap_first: null, usage_cap_other: null },
  { id: 'spent', status: 'active', spend_down_enabled: true, exhausted_until: '2026-12-20T00:00:00Z', usage_reading: null, usage_cap_first: null, usage_cap_other: null },
]
const CATALOG = [
  { id: 'gpt-6.3-astra', parameters: [{ id: 'reasoning', values: [{ value: 'high' }, { value: 'xhigh' }] }], variants: [{ params: [{ id: 'reasoning', value: 'high' }], isDefault: true }] },
  { id: 'claude-opus-5-5', parameters: [{ id: 'effort', values: [{ value: 'medium' }, { value: 'high' }] }], variants: [{ params: [{ id: 'effort', value: 'medium' }], isDefault: true }] },
  { id: 'grok-4.7', parameters: [{ id: 'reasoning_effort', values: [{ value: 'high' }, { value: 'xhigh' }] }], variants: [{ params: [{ id: 'reasoning_effort', value: 'high' }], isDefault: true }] },
]
const PRIORS = [
  { roles: ['plan', 'write'], model_id: 'gpt-6.3-astra', metric: 'cursorbench', value: 67.7, weight: 10, params: null, source: 's', source_url: null, observed_on: '2026-12-15' },
  { roles: ['plan', 'write'], model_id: 'claude-opus-5-5', metric: 'cursorbench', value: 58.1, weight: 10, params: null, source: 's', source_url: null, observed_on: '2026-12-15' },
  { roles: ['plan', 'write'], model_id: 'grok-4.7', metric: 'cursorbench', value: 48.6, weight: 10, params: null, source: 's', source_url: null, observed_on: '2026-12-15' },
  { roles: ['review'], model_id: 'claude-opus-5-5', metric: 'usd_per_run', value: 0.72, weight: null, params: null, source: 'Kodus', source_url: null, observed_on: '2026-12-14' },
  { roles: ['write'], model_id: null, metric: 'tokens_in', value: 1_000_000, weight: null, params: null, source: 'e', source_url: null, observed_on: '2026-12-15' },
  { roles: ['write'], model_id: null, metric: 'tokens_out', value: 10_000, weight: null, params: null, source: 'e', source_url: null, observed_on: '2026-12-15' },
]

function routerDb(over: { settings?: Record<string, unknown> | null; catalogAt?: string; outcomes?: unknown[]; reach?: Record<string, unknown>; repos?: string[] } = {}) {
  return createFakeDb((q) => {
    if (q.table === 'byok_keys') return { data: KEYS.map((k) => ({ ...k, repo_reach: over.reach?.[k.id] ?? null })) }
    if (q.table === 'project_repos') return { data: (over.repos ?? []).map((repo_url) => ({ repo_url })) }
    if (q.table === 'model_router_catalog' && q.op === 'select') return { data: CATALOG.map((info) => ({ model_id: info.id, info, fetched_at: over.catalogAt ?? '2026-12-15T06:00:00Z' })) }
    if (q.table === 'model_router_priors') return { data: PRIORS }
    if (q.table === 'model_router_outcomes') return { data: over.outcomes ?? [] }
    if (q.table === 'model_router_decisions') return { data: [] }
    if (q.table === 'project_settings') return { data: over.settings ?? null }
    return { data: null }
  })
}

const pool = () => mocks.resolveLlmKeys.mockResolvedValue(['kenji', 'kensaurus', 'suzu', 'spent'].map((id) => ({ keyId: id, key: `crsr_${id}`, source: 'byok', hint: 'x' })))

describe('routerAccounts', () => {
  it('never spends a key whose owner left spend-down off, nor one used up', async () => {
    pool()
    const { db } = routerDb()
    const accts = await routerAccounts(db, 'p1', { now: NOW })
    expect(accts.map((a) => a.keyId)).toEqual(['kenji', 'kensaurus'])
  })

  it("puts the writer's payer first, prices every active key for the writer, and obeys a named payer", async () => {
    pool()
    const { db } = routerDb()
    expect((await routerAccounts(db, 'p1', { prefer: 'kensaurus', now: NOW })).map((a) => a.keyId)).toEqual(['kensaurus', 'kenji'])
    expect((await routerAccounts(db, 'p1', { anyActive: true, now: NOW })).map((a) => a.keyId)).toEqual(['kenji', 'kensaurus', 'suzu'])
    expect((await routerAccounts(db, 'p1', { named: 'kenji', now: NOW })).map((a) => a.keyId)).toEqual(['kenji'])
    expect(await routerAccounts(db, 'p1', { named: 'spent', now: NOW })).toEqual([])
  })

  it("passes over an account whose GitHub sees none of the app's repos, unless it was named", async () => {
    pool()
    const list = (...repos: string[]) => ({ checkedAt: '2026-12-15T06:00:00Z', repos })
    const picked = async (o: object, opts = {}) => (await routerAccounts(routerDb(o).db, 'p1', { now: NOW, ...opts })).map((a) => a.keyId)
    const reach = { kenji: list('other/x'), kensaurus: list('o/r') }
    expect(await picked({ reach, repos: ['https://github.com/O/r'] })).toEqual(['kensaurus'])
    expect(await picked({ reach, repos: ['https://github.com/o/r', 'https://github.com/other/x'] })).toEqual(['kenji', 'kensaurus'])
    expect(await picked({ reach, repos: [] })).toEqual(['kenji', 'kensaurus'])
    expect(await picked({ reach: { kenji: { checkedAt: 'x', error: 'refused' } }, repos: ['https://github.com/o/r'] })).toEqual(['kenji', 'kensaurus'])
    expect(await picked({ reach, repos: ['https://github.com/o/r'] }, { named: 'kenji' })).toEqual(['kenji'])
  })

  it('reads no key when the pool cannot be read', async () => {
    mocks.resolveLlmKeys.mockRejectedValue(new Error('budget'))
    expect(await routerAccounts(routerDb().db, 'p1', { now: NOW })).toEqual([])
  })
})

describe('loadRouterCatalog', () => {
  it('uses the cached list for a day, then reads GET /v1/models again and replaces it', async () => {
    const fresh = routerDb()
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ items: [{ id: 'gpt-6.3-astra' }] }), { status: 200 }))
    expect((await loadRouterCatalog(fresh.db, 'crsr_x', NOW, fetchImpl as never)).map((m) => m.id)).toEqual(['gpt-6.3-astra', 'claude-opus-5-5', 'grok-4.7'])
    expect(fetchImpl).not.toHaveBeenCalled()
    const stale = routerDb({ catalogAt: new Date(NOW.getTime() - CATALOG_TTL_MS - 1).toISOString() })
    expect((await loadRouterCatalog(stale.db, 'crsr_x', NOW, fetchImpl as never)).map((m) => m.id)).toEqual(['gpt-6.3-astra'])
    expect(findQueries(stale.queries, 'model_router_catalog', 'upsert')).toHaveLength(1)
    expect(findQueries(stale.queries, 'model_router_catalog', 'delete')).toHaveLength(1)
  })

  it('keeps the cached list when Cursor cannot be read', async () => {
    const stale = routerDb({ catalogAt: '2026-11-01T00:00:00Z' })
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 503 }))
    expect(await loadRouterCatalog(stale.db, 'crsr_x', NOW, fetchImpl as never)).toHaveLength(3)
  })
})

describe('listPriceUsd', () => {
  it('takes a published per-run cost first, then tokens × the catalog, and never invents a price', async () => {
    expect(await listPriceUsd('review', 'claude-opus-5-5', PRIORS as never)).toBe(0.72)
    mocks.priceLlmCall.mockResolvedValueOnce({ costUsd: 4.2, unpricedReason: null })
    expect(await listPriceUsd('write', 'claude-opus-5-5', PRIORS as never, 1)).toBe(4.2)
    expect(mocks.priceLlmCall).toHaveBeenCalledWith({ model: 'claude-opus-5-5', inputTokens: 1_000_000, outputTokens: 10_000 })
    mocks.priceLlmCall.mockResolvedValueOnce({ costUsd: null, unpricedReason: 'no price for xai grok-4.7' })
    expect(await listPriceUsd('write', 'grok-4.7', PRIORS as never, 1)).toBeNull()
    // No typical tokens for the role: unpriced, without a lookup.
    expect(await listPriceUsd('plan', 'grok-4.7', PRIORS as never, 1)).toBeNull()
  })
})

describe('pickRoleModel', () => {
  it("lets the dispatch's own model win, then the app's role setting, then the optimiser", async () => {
    pool()
    mocks.priceLlmCall.mockResolvedValue({ costUsd: null, unpricedReason: 'none' })
    const o = await pickRoleModel(routerDb().db, { projectId: 'p1', role: 'write', attemptId: 'a1', override: 'grok-4.7?reasoning_effort=xhigh', now: NOW })
    expect(o).toMatchObject({ ok: true, source: 'override', spec: 'grok-4.7?reasoning_effort=xhigh' })
    const s = await pickRoleModel(routerDb({ settings: { fix_write_model: 'claude-opus-5-5?effort=high' } }).db, { projectId: 'p1', role: 'write', attemptId: 'a1', now: NOW })
    expect(s).toMatchObject({ ok: true, source: 'setting', spec: 'claude-opus-5-5?effort=high' })
    const opt = await pickRoleModel(routerDb().db, { projectId: 'p1', role: 'plan', attemptId: 'a1', now: NOW })
    expect(opt).toMatchObject({ ok: true, source: 'optimiser' })
    // No metered run yet: list-price dollars.
    expect(opt.ok && opt.source === 'optimiser' && opt.cost.unit).toBe('usd')
    // Credit rolls over: it always has a price.
    expect(opt.ok && opt.source === 'optimiser' && opt.lambda).toBeGreaterThan(0)
    if (opt.ok && opt.source === 'optimiser') {
      expect(['kenji', 'kensaurus']).toContain(opt.keyId)
      expect(opt.apiKey).toBe(`crsr_${opt.keyId}`)
    }
  })

  it("ignores a saved role model Cursor no longer takes, and the optimiser picks", async () => {
    pool()
    const p = await pickRoleModel(routerDb({ settings: { fix_plan_model: 'gpt-6.3-astra?reasoning_effort=high' } }).db, { projectId: 'p1', role: 'plan', attemptId: 'a1', now: NOW })
    expect(p).toMatchObject({ ok: true, source: 'optimiser' })
  })

  it('says why when no account may pay', async () => {
    mocks.resolveLlmKeys.mockResolvedValue([])
    expect(await pickRoleModel(routerDb().db, { projectId: 'p1', role: 'plan', attemptId: 'a1', now: NOW })).toEqual({ ok: false, role: 'plan', why: 'no Cursor account may pay for this run' })
  })
})

describe('writerModelAhead', () => {
  const ahead = (settings: Record<string, unknown> | null, on = true) => {
    mocks.releaseFlagOn.mockResolvedValue(on)
    const base = routerDb({ settings })
    const from = base.db.from.bind(base.db)
    const last = { select: () => last, eq: () => last, not: () => last, order: () => last, limit: () => last, maybeSingle: async () => ({ data: { llm_model: 'grok-4.7?reasoning_effort=high' }, error: null }) } as never
    base.db.from = ((t: string) => (t === 'fix_attempts' ? last : from(t))) as never
    return writerModelAhead(base.db, 'p1', 'grok-4.7?reasoning_effort=xhigh', NOW)
  }

  it("says what pickRoleModel will do: the app's own setting, else a pick at the start, never the saved model", async () => {
    expect(await ahead({ fix_write_model: 'claude-opus-5-5?effort=high' })).toEqual({ modelBy: 'setting', model: 'claude-opus-5-5?effort=high' })
    expect(await ahead(null)).toEqual({ modelBy: 'mushi', model: 'grok-4.7?reasoning_effort=high' })
    expect(await ahead({ fix_write_model: 'gone-model' })).toMatchObject({ modelBy: 'mushi' })
  })

  it("names the app's saved model while the router is off", async () => {
    expect(await ahead(null, false)).toEqual({ modelBy: 'app', model: 'grok-4.7?reasoning_effort=xhigh' })
  })
})

describe('the plan step for a planner an app fixed', () => {
  it('prices the set planner (λ > 0, a real cost), so its threshold is never 0', async () => {
    pool()
    mocks.priceLlmCall.mockResolvedValue({ costUsd: 1.2, unpricedReason: null })
    const { db } = routerDb()
    const setPick = { ok: true as const, source: 'setting' as const, role: 'plan' as const, spec: 'claude-opus-5-5?effort=medium', modelId: 'claude-opus-5-5', keyId: 'kenji', apiKey: 'crsr_kenji', why: "the app's setting for this role" }
    const d = await decidePlanStep(db, { projectId: 'p1', attemptId: 'a1', report: { source: 'widget', stage2_model: 'claude' }, planPick: setPick })
    expect(d.lambda).toBeGreaterThan(0)
    expect(d.planCost).toBeGreaterThan(0)
    expect(d.threshold).toBeGreaterThan(0)
    expect(d.kind).toBe('stage2:widget')
  })
})

describe('apportionMeterDelta', () => {
  it("splits each pool's rise among the runs RUNNING in the window by time inside it, and nothing across a reset", () => {
    const before = { ...reading(10, 2), at: '2026-12-15T11:00:00Z' }
    const after = { ...reading(13, 2.5), at: '2026-12-15T11:10:00Z' }
    const shares = apportionMeterDelta(before, after, [
      // a ran 11:00–11:02 (2 min), b from 10:50 and still running (10 min in the window): 1 : 5.
      { id: 'a', pool: 'first', started_at: '2026-12-15T10:59:00Z', finished_at: '2026-12-15T11:02:00Z' },
      { id: 'b', pool: 'first', started_at: '2026-12-15T10:50:00Z', finished_at: null },
      { id: 'c', pool: 'other', started_at: '2026-12-15T11:05:00Z', finished_at: '2026-12-15T11:06:00Z' },
      // Ended before the window: no share.
      { id: 'd', pool: 'first', started_at: '2026-12-15T10:00:00Z', finished_at: '2026-12-15T10:30:00Z' },
    ])
    expect(shares.find((s) => s.id === 'a')!.pct).toBeCloseTo(3 * (2 / 12), 9)
    expect(shares.find((s) => s.id === 'b')!.pct).toBeCloseTo(3 * (10 / 12), 9)
    expect(shares.find((s) => s.id === 'c')!.pct).toBeCloseTo(0.5, 9)
    expect(shares.find((s) => s.id === 'd')).toBeUndefined()
    expect(apportionMeterDelta(before, { ...after, resetAt: '2027-01-21T10:03:41Z' }, [{ id: 'a', pool: 'first', started_at: before.at, finished_at: null }])).toEqual([])
  })
})

describe('V_tier evidence (model-router-harm.ts)', () => {
  it('tiers a merged fix by its stored file list, like the review does', () => {
    expect(mergedFixTier(['supabase/migrations/20261201_x.sql'])).toBe(1)
    expect(mergedFixTier(['src/components/Button.tsx'])).toBe(3)
    expect(mergedFixTier([])).toBeNull()
  })

  it('counts a fix as harmed when it regressed or its report reopened within 30 days of the merge, not after', () => {
    const merged = '2026-10-01T00:00:00Z'
    const day = (n: number) => new Date(Date.parse(merged) + n * 86_400_000).toISOString()
    const fixes = [
      { id: 'a', reportId: 'ra', mergedAt: merged, files: ['src/a.tsx'] },
      { id: 'b', reportId: 'rb', mergedAt: merged, files: ['src/b.tsx'] },
      { id: 'c', reportId: 'rc', mergedAt: merged, files: ['src/c.tsx'] },
      { id: 'd', reportId: 'rd', mergedAt: merged, files: ['src/d.tsx'] },
    ]
    const counts = countTierHarm(fixes, [{ fixAttemptId: 'a', at: day(2) }, { fixAttemptId: 'c', at: day(45) }], new Map([['rb', day(10)], ['rd', day(-3)]]))
    // a regressed (day 2), b reopened (day 10); c's regression came after 30 days, d reopened before the merge.
    expect(counts[3]).toEqual({ n: 4, harmed: 2 })
  })
})
