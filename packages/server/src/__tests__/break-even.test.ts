/**
 * The break-even card (ADR 0098): `_shared/break-even/{model,lines,derive}.ts`
 * and `api/routes/break-even.ts`.
 *
 *   - target payers = ceil(cost ÷ (net − variable)), with explicit states for
 *     no cost, no price and a margin at or below zero;
 *   - an imported bill replaces every estimated line of its vendor (nothing is
 *     counted twice); an owner's figure wins over everything;
 *   - a payments source shared by several apps is counted once, and is never
 *     split evenly; a source that is not connected is never a 0;
 *   - only owners and admins write, and only into their team's apps.
 *
 * Every figure here is made up.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let model: typeof import('../../supabase/functions/_shared/break-even/model.ts')
let lines: typeof import('../../supabase/functions/_shared/break-even/lines.ts')
let derive: typeof import('../../supabase/functions/_shared/break-even/derive.ts')
let routes: typeof import('../../supabase/functions/api/routes/break-even.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  model = await import('../../supabase/functions/_shared/break-even/model.ts')
  lines = await import('../../supabase/functions/_shared/break-even/lines.ts')
  derive = await import('../../supabase/functions/_shared/break-even/derive.ts')
  routes = await import('../../supabase/functions/api/routes/break-even.ts')
})

const ORG = '00000000-0000-4000-8000-0000000000aa'
const P1 = '00000000-0000-4000-8000-000000000001'
const P2 = '00000000-0000-4000-8000-000000000002'
const P3 = '00000000-0000-4000-8000-000000000003'
const OUTSIDE = '00000000-0000-4000-8000-0000000000ff'
const NOW = new Date('2026-11-15T00:00:00Z')

const stripeOnly = { appStore: 0, play: 0, stripe: 1 }
const known = (count: number) => ({ state: 'known' as const, count, sources: [] })
const conv = { category: 'business' as const, override: null, measured: null }

describe('break-even arithmetic', () => {
  it('nets the store and payment fees by channel mix and normalises a yearly price', () => {
    const appStore = model.netPerPayer({ amountUsd: 10, period: 'month', mix: { appStore: 1, play: 0, stripe: 0 }, stripeFxShare: 0 })
    expect(appStore?.netMonthlyUsd).toBeCloseTo(8.5)
    // Google Play: 10% service fee + 5% billing fee.
    const play = model.netPerPayer({ amountUsd: 10, period: 'month', mix: { appStore: 0, play: 1, stripe: 0 }, stripeFxShare: 0 })
    expect(play?.feeRate).toBeCloseTo(0.15)
    // Stripe JP: 3.6%, + 2% only on the share that needs a currency conversion.
    const stripe = model.netPerPayer({ amountUsd: 120, period: 'year', mix: stripeOnly, stripeFxShare: 0.5 })
    expect(stripe?.grossMonthlyUsd).toBeCloseTo(10)
    expect(stripe?.feeRate).toBeCloseTo(0.046)
    // Weights need not sum to 1.
    const mixed = model.netPerPayer({ amountUsd: 10, period: 'month', mix: { appStore: 2, play: 2, stripe: 0 }, stripeFxShare: 0 })
    expect(mixed?.feeRate).toBeCloseTo(0.15)
    expect(model.netPerPayer({ amountUsd: null, period: 'month', mix: stripeOnly, stripeFxShare: 0 })).toBeNull()
  })

  it('targets ceil(cost ÷ margin), and says when there is no cost, no price, or no margin', () => {
    const price = { amountUsd: 10, period: 'month' as const, mix: { appStore: 1, play: 0, stripe: 0 }, stripeFxShare: 0 }
    // net 8.50 − variable 1.50 = 7.00 margin; 100 / 7 = 14.3 → 15.
    const r = model.breakEven({ monthlyCostUsd: 100, price, variable: { medianUsd: 1.5, p90Usd: 4, basis: 'made up' }, payers: known(5), conversion: conv })
    expect(r.state).toBe('short')
    expect(r.target).toBe(15)
    expect(r.gapPayers).toBe(10)
    // 100 − 5 × 7 = 65 still uncovered.
    expect(r.gapUsd).toBe(65)
    expect(r.progress).toBeCloseTo(5 / 15)
    // p90: 8.50 − 4 = 4.50 → ceil(22.2) = 23.
    expect(r.p90Target).toBe(23)
    // 10 more payers at the business benchmark 2.6% → ceil(384.6) = 385 installs.
    expect(r.installs?.count).toBe(385)
    expect(r.installs?.conversion.basis).toBe('benchmark')

    expect(model.breakEven({ monthlyCostUsd: null, price, variable: null, payers: known(0), conversion: conv }).state).toBe('no_cost')
    expect(model.breakEven({ monthlyCostUsd: 100, price: { ...price, amountUsd: null }, variable: null, payers: known(0), conversion: conv }).state).toBe('no_price')
    const never = model.breakEven({ monthlyCostUsd: 100, price, variable: { medianUsd: 9, p90Usd: null, basis: 'made up' }, payers: known(0), conversion: conv })
    expect(never.state).toBe('never')
    expect(never.target).toBeNull()
    expect(model.breakEven({ monthlyCostUsd: 100, price, variable: null, payers: known(20), conversion: conv }).state).toBe('covered')
  })

  it('leaves the gap unknown when paying customers are not known, rather than treating them as 0', () => {
    const price = { amountUsd: 10, period: 'month' as const, mix: stripeOnly, stripeFxShare: 0 }
    const r = model.breakEven({ monthlyCostUsd: 50, price, variable: null, payers: { state: 'unknown', reason: 'Not connected', sources: [] }, conversion: conv })
    expect(r.target).toBe(6)
    expect(r.gapPayers).toBeNull()
    expect(r.gapUsd).toBeNull()
    expect(r.progress).toBeNull()
    expect(r.installs).toBeNull()
  })

  it('uses a measured conversion only once someone has paid, and an owner figure over both', () => {
    expect(model.pickConversion({ category: 'gaming', override: null, measured: { payers: 0, newCustomers: 400, window: '28 days' } }).basis).toBe('benchmark')
    const m = model.pickConversion({ category: 'gaming', override: null, measured: { payers: 4, newCustomers: 200, window: '28 days' } })
    expect(m.basis).toBe('measured')
    expect(m.rate).toBeCloseTo(0.02)
    expect(model.pickConversion({ category: 'gaming', override: 0.05, measured: { payers: 4, newCustomers: 200, window: '28 days' } }).basis).toBe('override')
  })

  it('combines payer sources: a shared, unsplit source or no source at all is unknown, not 0', () => {
    expect(model.combinePayers([{ source: 'revenuecat', state: 'not_connected', reason: 'x' }]).state).toBe('unknown')
    expect(model.combinePayers([{ source: 'revenuecat', state: 'shared_unsplit', projectTotal: 3, apps: 2, asOf: null }]).state).toBe('unknown')
    const both = model.combinePayers([{ source: 'revenuecat', state: 'read', count: 2, asOf: null }, { source: 'stripe', state: 'read', count: 1, asOf: null }])
    expect(both).toMatchObject({ state: 'known', count: 3 })
  })
})

const L = (p: Partial<import('../../supabase/functions/_shared/break-even/lines.ts').CostLine>) => ({
  projectId: P1, component: 'x', vendor: 'v', kind: 'fixed' as const, label: 'x', monthlyUsd: 1, formula: 'f', inputs: {}, source: 'assumption' as const, confidence: 'low' as const, asOf: '2026-11-01T00:00:00Z', origin: 'estimator' as const, ...p,
})

describe('cost lines', () => {
  it('an imported bill replaces every estimated line of its vendor, so nothing is counted twice', () => {
    const r = lines.resolveLines([
      L({ component: 'supabase.project', vendor: 'supabase', monthlyUsd: 20 }),
      L({ component: 'supabase.storage', vendor: 'supabase', monthlyUsd: 3, origin: 'importer', source: 'measured' }),
      L({ component: 'bill.supabase', vendor: 'supabase', monthlyUsd: 31, origin: 'bill', source: 'bill' }),
      L({ component: 'sentry.plan', vendor: 'sentry', monthlyUsd: 13 }),
    ])
    expect(r.lines.map((l) => l.component).sort()).toEqual(['bill.supabase', 'sentry.plan'])
    expect(lines.appCost(r.lines)?.monthlyUsd).toBe(44)
    expect(r.superseded.map((l) => l.component).sort()).toEqual(['supabase.project', 'supabase.storage'])
  })

  it("the owner's figure wins over the importer, which wins over the estimator; within a rank the newest wins", () => {
    const r = lines.resolveLines([
      L({ component: 'sentry.plan', monthlyUsd: 13 }),
      L({ component: 'sentry.plan', monthlyUsd: 26, origin: 'importer', source: 'measured', confidence: 'high' }),
      L({ component: 'sentry.plan', monthlyUsd: 9, origin: 'override', source: 'override', confidence: 'high' }),
      L({ component: 'llm.mushi', monthlyUsd: 1, asOf: '2026-10-01T00:00:00Z' }),
      L({ component: 'llm.mushi', monthlyUsd: 2, asOf: '2026-11-01T00:00:00Z' }),
    ])
    const by = Object.fromEntries(r.lines.map((l) => [l.component, l.monthlyUsd]))
    expect(by).toEqual({ 'sentry.plan': 9, 'llm.mushi': 2 })
  })

  it('marks a total as estimated with its weakest confidence', () => {
    const c = lines.appCost([L({ source: 'measured', confidence: 'high' }), L({ component: 'y', source: 'assumption', confidence: 'low' })])
    expect(c?.estimated).toBe(true)
    expect(c?.confidence).toBe('low')
    expect(lines.appCost([L({ source: 'measured', confidence: 'high' })])?.estimated).toBe(false)
  })

  it('splits a shared cost by measured weights, or evenly and says so', () => {
    const w = lines.splitShared(30, [P1, P2], { [P1]: 3, [P2]: 1 }, 'measured: table bytes')
    expect(w.map((s) => s.usd)).toEqual([22.5, 7.5])
    expect(w[0].basis).toBe('measured: table bytes')
    const even = lines.splitShared(30, [P1, P2, P3], null, '')
    expect(even.map((s) => s.usd)).toEqual([10, 10, 10])
    expect(even[0].basis).toMatch(/even split across 3 apps/)
  })

  it('shows what no line explains as a residual, not a forced fit', () => {
    expect(lines.calibrate(100, 70)).toEqual({ knownMonthlyUsd: 100, attributedUsd: 70, residualUsd: 30 })
    expect(lines.calibrate(null, 70)).toBeNull()
  })
})

function rcSnap(projectId: string, rcProjectId: string, subs: number, extra: Array<{ id: string; value: number }> = []) {
  return {
    kind: 'revenuecat', project_id: projectId, connector_instance_id: 'rc1', ok: true, error: null, observed_at: '2026-11-14T03:00:00Z', is_current: true,
    snapshot: { facts: { projects: [{ rcProjectId, metrics: { state: 'read', currency: 'USD', items: [{ id: 'active_subscriptions', value: subs }, { id: 'mrr', value: 0 }, { id: 'new_customers', value: 300 }, ...extra] } }] } },
  }
}

function seed(extra: Record<string, unknown[]> = {}): FakeDb {
  return makeFakeDb({
    organizations: [{ id: ORG, name: 'Example team' }],
    projects: [
      { id: P1, name: 'Alpha', slug: 'alpha', owner_id: 'owner', organization_id: ORG },
      { id: P2, name: 'Beta', slug: 'beta', owner_id: 'owner', organization_id: ORG },
      { id: P3, name: 'Gamma', slug: 'gamma', owner_id: 'owner', organization_id: ORG },
    ],
    organization_members: [
      { organization_id: ORG, user_id: 'owner', role: 'owner' },
      { organization_id: ORG, user_id: 'member', role: 'member' },
    ],
    project_members: [],
    llm_invocations: [{ project_id: P1, cost_usd: 4, created_at: '2026-11-10T00:00:00Z' }],
    ci_workflow_runs: [],
    connector_instances: [{ id: 'rc1', organization_id: ORG, kind: 'revenuecat', status: 'connected' }],
    connector_bindings: [
      { connector_instance_id: 'rc1', project_id: P1, external_id: 'rcA' },
      { connector_instance_id: 'rc1', project_id: P2, external_id: 'rcA' },
    ],
    connector_snapshots: [
      rcSnap(P1, 'rcA', 0),
      rcSnap(P2, 'rcA', 0),
      { kind: 'supabase', project_id: P1, ok: true, is_current: true, observed_at: '2026-11-14T00:00:00Z', snapshot: { resources: [{ kind: 'supabase_project', externalId: 'refShared' }] } },
      { kind: 'supabase', project_id: P2, ok: true, is_current: true, observed_at: '2026-11-14T00:00:00Z', snapshot: { resources: [{ kind: 'supabase_project', externalId: 'refShared' }] } },
      { kind: 'supabase', project_id: P3, ok: true, is_current: true, observed_at: '2026-11-14T00:00:00Z', snapshot: { resources: [{ kind: 'supabase_project', externalId: 'refOwn' }] } },
    ],
    spend_ledger_entries: [],
    spend_bill_imports: [],
    break_even_app_inputs: [],
    break_even_org_inputs: [],
    cost_model_lines: [],
    cost_model_overrides: [],
    project_settings: [
      { project_id: P1, github_repo_url: 'https://github.com/example/alpha', supabase_project_ref: 'refShared', sentry_org_slug: 'ex', sentry_project_slug: 'alpha', github_webhook_secret: 'never-returned' },
    ],
    ...extra,
  }, { autoId: true })
}

const app = (b: Awaited<ReturnType<typeof derive.buildBreakEven>>, id: string) => b.apps.find((a) => a.projectId === id)!

describe('the break-even view of a team', () => {
  it('a RevenueCat project shared by two apps with 0 subscriptions gives each an exact 0; an unbound app is not connected', async () => {
    const b = await derive.buildBreakEven(seed() as never, { organizationId: ORG, projects: [{ id: P1, name: 'Alpha', slug: 'alpha' }, { id: P2, name: 'Beta', slug: 'beta' }, { id: P3, name: 'Gamma', slug: 'gamma' }], canEdit: true, now: NOW })
    expect(app(b, P1).result.payers).toMatchObject({ state: 'known', count: 0 })
    expect(app(b, P2).result.payers).toMatchObject({ state: 'known', count: 0 })
    expect(app(b, P3).result.payers).toMatchObject({ state: 'unknown', reason: 'Not connected' })
    expect(b.totals.payersNow).toBe(0)
    expect(b.readErrors).toEqual([])
  })

  it('above 0, a shared RevenueCat project is not split by app, and the team total counts it once', async () => {
    const db = seed({ connector_snapshots: [rcSnap(P1, 'rcA', 6), rcSnap(P2, 'rcA', 6)] })
    const b = await derive.buildBreakEven(db as never, { organizationId: ORG, projects: [{ id: P1, name: 'Alpha', slug: 'alpha' }, { id: P2, name: 'Beta', slug: 'beta' }], canEdit: true, now: NOW })
    expect(app(b, P1).result.payers.state).toBe('unknown')
    expect(app(b, P1).result.payers.sources[0]).toMatchObject({ state: 'shared_unsplit', projectTotal: 6, apps: 2 })
    expect(b.totals.payersNow).toBe(6)
  })

  it('splits a shared Supabase project across its apps and labels the even split as an assumption', async () => {
    const b = await derive.buildBreakEven(seed() as never, { organizationId: ORG, projects: [{ id: P1, name: 'Alpha', slug: 'alpha' }, { id: P2, name: 'Beta', slug: 'beta' }, { id: P3, name: 'Gamma', slug: 'gamma' }], canEdit: true, now: NOW })
    const supa = (id: string) => app(b, id).lines.find((l) => l.component === 'supabase.project')!
    // Two projects: ($25 − $10 credit) ÷ 2 + $10 = $17.50 each; the shared one halves.
    expect(supa(P3).monthlyUsd).toBe(17.5)
    expect(supa(P1).monthlyUsd).toBe(8.75)
    expect(supa(P1).share).toMatchObject({ key: 'supabase:refShared', fraction: 0.5 })
    expect(supa(P1).share?.basis).toMatch(/even split/)
    expect(supa(P1).source).toBe('assumption')
    // The line names the project each app is bound to and when that was read, so a stale binding shows.
    expect(supa(P3).inputs).toMatchObject({ projectRef: 'refOwn', observedAt: '2026-11-14T00:00:00Z' })
    expect(supa(P1).inputs).toMatchObject({ projectRef: 'refShared' })
  })

  it("a GitHub bill imported as 'other' with a github: service replaces the CI estimate", async () => {
    const db = seed({
      ci_workflow_runs: [{ project_id: P1, est_billable_minutes: 1000, started_at: '2026-11-10T00:00:00Z' }],
      spend_ledger_entries: [{ organization_id: ORG, project_id: P1, vendor: 'other', service: 'github:actions_linux', unit: 'min', day: '2026-11-10', amount_usd: 2, quantity: 333 }],
    })
    const b = await derive.buildBreakEven(db as never, { organizationId: ORG, projects: [{ id: P1, name: 'Alpha', slug: 'alpha' }], canEdit: true, now: NOW })
    const a = app(b, P1)
    expect(a.lines.find((l) => l.component === 'ci.github_actions')).toBeUndefined()
    expect(a.lines.find((l) => l.component === 'bill.github')?.monthlyUsd).toBe(2)
    expect(a.superseded.find((l) => l.component === 'ci.github_actions')?.supersededBy).toMatch(/github bill/)
  })

  it('shows the residual against a known monthly total, and a price turns into a target', async () => {
    const db = seed({
      break_even_org_inputs: [{ organization_id: ORG, known_monthly_total_usd: 100 }],
      break_even_app_inputs: [{ organization_id: ORG, project_id: P3, price_usd: 10, price_period: 'month', mix_app_store: null, mix_play: null, mix_stripe: null, stripe_fx_share: 0, category: 'business', conversion_override: null }],
    })
    const b = await derive.buildBreakEven(db as never, { organizationId: ORG, projects: [{ id: P1, name: 'Alpha', slug: 'alpha' }, { id: P2, name: 'Beta', slug: 'beta' }, { id: P3, name: 'Gamma', slug: 'gamma' }], canEdit: true, now: NOW })
    // Gamma: $17.50 Supabase (assumed). Stripe-only guess (no store): net 9.64 → ceil(1.82) = 2.
    expect(app(b, P3).result.target).toBe(2)
    expect(app(b, P3).inputs.mixSet).toBe(false)
    // Alpha $4 Mushi AI + $8.75, Beta $8.75, Gamma $17.50 = $39 of a known $100.
    expect(b.calibration).toEqual({ knownMonthlyUsd: 100, attributedUsd: 39, residualUsd: 61 })
  })

  it('a failed read is named and never counts as $0', async () => {
    const db = makeFakeDb({ organizations: [{ id: ORG }], connector_instances: [] }, { failRead: (t) => (t === 'cost_model_overrides' ? 'boom' : null) })
    const b = await derive.buildBreakEven(db as never, { organizationId: ORG, projects: [{ id: P1, name: 'Alpha', slug: 'alpha' }], canEdit: false, now: NOW })
    expect(b.readErrors.some((e) => e.startsWith('cost overrides'))).toBe(true)
    expect(app(b, P1).result.state).toBe('no_cost')
  })
})

type Res = { body: any; status: number }
type Handler = (c: any, next?: () => Promise<void>) => unknown

class FakeApp {
  routes: Array<{ method: string; pattern: RegExp; keys: string[]; handlers: Handler[] }> = []
  private add(method: string, p: string, handlers: Handler[]) {
    const keys: string[] = []
    const pattern = new RegExp(`^${p.replace(/:(\w+)/g, (_m, k) => { keys.push(k); return '([^/]+)' })}$`)
    this.routes.push({ method, pattern, keys, handlers })
  }
  get(p: string, ...h: Handler[]) { this.add('GET', p, h) }
  post(p: string, ...h: Handler[]) { this.add('POST', p, h) }
  put(p: string, ...h: Handler[]) { this.add('PUT', p, h) }
  async call(method: string, url: string, opts: { body?: unknown; vars?: Record<string, unknown> } = {}): Promise<Res> {
    for (const r of this.routes) {
      const m = r.pattern.exec(url)
      if (r.method !== method || !m) continue
      const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]))
      const vars: Record<string, unknown> = { userId: 'owner', authMethod: 'jwt', ...opts.vars }
      const text = opts.body === undefined ? undefined : JSON.stringify(opts.body)
      const raw = new Request(`https://api.test${url}`, { method, body: method === 'GET' ? undefined : text })
      const headers = new Map(text === undefined ? [] : [['content-length', String(new TextEncoder().encode(text).byteLength)]])
      const c = {
        req: { raw, param: (k: string) => params[k], query: () => undefined, header: (n: string) => headers.get(n.toLowerCase()) },
        get: (k: string) => vars[k], set: (k: string, v: unknown) => { vars[k] = v },
        json: (body: unknown, status = 200) => ({ body, status }),
      }
      let result: unknown
      const go = async (i: number): Promise<void> => {
        if (i === r.handlers.length - 1) { result = await r.handlers[i](c); return }
        const short = await r.handlers[i](c, () => go(i + 1))
        if (result === undefined && short !== undefined) result = short
      }
      await go(0)
      return result as Res
    }
    throw new Error(`no route ${method} ${url}`)
  }
}

function harness(db: FakeDb) {
  const a = new FakeApp()
  const pass = (async (_c: unknown, next: () => Promise<void>) => next()) as never
  routes.registerBreakEvenRoutes(a as never, { getServiceClient: () => db as never, adminOrApiKeyRead: pass, adminOrApiKeyWrite: pass, now: () => NOW })
  return a
}

const base = `/v1/admin/orgs/${ORG}/break-even`
const aLine = { projectId: P1, component: 'supabase.storage', vendor: 'supabase', label: 'Storage', monthlyUsd: 1.25, formula: '10 GB × $0.0213 + included', source: 'measured', confidence: 'high', asOf: '2026-11-14T00:00:00Z' }

describe('break-even routes', () => {
  it('members read; only owners and admins write', async () => {
    const a = harness(seed())
    const read = await a.call('GET', base, { vars: { userId: 'member' } })
    expect(read.status).toBe(200)
    expect(read.body.data.canEdit).toBe(false)
    const put = { priceUsd: 5, period: 'month', mix: null, stripeFxShare: 0, category: 'overall', conversionOverride: null }
    expect((await a.call('PUT', `${base}/apps/${P1}`, { body: put, vars: { userId: 'member' } })).status).toBe(403)
    expect((await a.call('POST', `${base}/lines`, { body: { lines: [aLine] }, vars: { userId: 'member' } })).status).toBe(403)
    expect((await a.call('PUT', `${base}/overrides`, { body: { projectId: P1, component: 'sentry.plan', monthlyUsd: 5 }, vars: { userId: 'member' } })).status).toBe(403)
    expect((await a.call('GET', `${base}/sources`, { vars: { userId: 'member' } })).status).toBe(403)
  })

  it('saves a price, refuses an app outside the team, and the price reaches the view', async () => {
    const db = seed()
    const a = harness(db)
    const put = { priceUsd: 60, period: 'year', mix: { appStore: 1, play: 1, stripe: 0 }, stripeFxShare: 0, category: 'education', conversionOverride: null }
    expect((await a.call('PUT', `${base}/apps/${OUTSIDE}`, { body: put })).status).toBe(404)
    expect((await a.call('PUT', `${base}/apps/${P1}`, { body: { ...put, period: 'week' } })).status).toBe(400)
    expect((await a.call('PUT', `${base}/apps/${P1}`, { body: put })).status).toBe(200)
    const view = await a.call('GET', base)
    const alpha = view.body.data.apps.find((x: { projectId: string }) => x.projectId === P1)
    expect(alpha.inputs).toMatchObject({ priceUsd: 60, period: 'year', mixSet: true, category: 'education' })
  })

  it("posts the importer's lines, which beat the estimate, and refuses an app outside the team", async () => {
    const db = seed()
    const a = harness(db)
    expect((await a.call('POST', `${base}/lines`, { body: { lines: [{ ...aLine, projectId: OUTSIDE }] } })).status).toBe(404)
    expect((await a.call('POST', `${base}/lines`, { body: { lines: [aLine, aLine] } })).status).toBe(400)
    const measured = { ...aLine, component: 'supabase.project', label: 'Supabase project (measured share)', monthlyUsd: 3, share: { key: 'supabase:refShared', fraction: 0.2, basis: 'measured: table and storage bytes', totalUsd: 15 } }
    const posted = await a.call('POST', `${base}/lines`, { body: { lines: [measured] } })
    expect(posted.status).toBe(200)
    const view = await a.call('GET', base)
    const supa = view.body.data.apps.find((x: { projectId: string }) => x.projectId === P1).lines.find((l: { component: string }) => l.component === 'supabase.project')
    expect(supa).toMatchObject({ origin: 'importer', monthlyUsd: 3, share: { basis: 'measured: table and storage bytes' } })
  })

  it("an owner's figure wins and is labelled; clearing it brings the line back", async () => {
    const db = seed()
    const a = harness(db)
    expect((await a.call('PUT', `${base}/overrides`, { body: { projectId: P3, component: 'supabase.project', vendor: 'supabase', monthlyUsd: 0, note: 'free plan' } })).status).toBe(200)
    let view = await a.call('GET', base)
    let supa = view.body.data.apps.find((x: { projectId: string }) => x.projectId === P3).lines.find((l: { component: string }) => l.component === 'supabase.project')
    expect(supa).toMatchObject({ origin: 'override', source: 'override', monthlyUsd: 0, formula: 'Your figure: free plan' })
    expect((await a.call('PUT', `${base}/overrides`, { body: { projectId: P3, component: 'supabase.project', monthlyUsd: null } })).status).toBe(200)
    view = await a.call('GET', base)
    supa = view.body.data.apps.find((x: { projectId: string }) => x.projectId === P3).lines.find((l: { component: string }) => l.component === 'supabase.project')
    expect(supa.origin).toBe('estimator')
  })

  it('the importer sources carry the repository, project ref and Sentry slugs, and no secret', async () => {
    const a = harness(seed())
    const res = await a.call('GET', `${base}/sources`)
    expect(res.status).toBe(200)
    const alpha = res.body.data.apps.find((x: { projectId: string }) => x.projectId === P1)
    expect(alpha).toMatchObject({ repo: 'example/alpha', supabaseRef: 'refShared', sentry: { org: 'ex', project: 'alpha' } })
    expect(JSON.stringify(res.body)).not.toContain('never-returned')
  })
})

describe('the cost importer against the real routes and bill parser', () => {
  // scripts/cost-import.mjs is plain Node; these tests hand its output to the
  // server code it talks to, so a renamed field fails here and not on the
  // owner's first run.
  it('reads the /sources answer, and its lines pass POST /lines', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const importer = await import('../../../../scripts/cost-import.mjs')
    const a = harness(seed())
    const sources = await a.call('GET', `${base}/sources`)
    expect(sources.status).toBe(200)
    const dir = mkdtempSync(join(tmpdir(), 'be-contract-'))
    writeFileSync(join(dir, 'sources.json'), JSON.stringify(sources.body.data))
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ fixed: [
      { app: 'alpha', component: 'domain', vendor: 'registrar', label: 'Domain', monthlyUsd: 1.5, formula: '$18 a year ÷ 12' },
      { component: 'crawler', vendor: 'crawler', label: 'Crawler plan', monthlyUsd: 16 },
    ] }))
    const r = await importer.run(importer.parseArgs(['--org', ORG, '--config', join(dir, 'config.json'), '--sources', join(dir, 'sources.json'), '--only', 'fixed', '--dry-run']), { now: new Date('2026-11-15T00:00:00Z') })
    expect(r.lines.map((l: { projectId: string | null }) => l.projectId)).toEqual([P1, null])
    const posted = await a.call('POST', `${base}/lines`, { body: { lines: r.lines.map(importer.clampLine), replaceComponents: ['domain', 'crawler'] } })
    expect(posted.status).toBe(200)
    expect(posted.body.data.saved).toBe(2)
  })

  it('its bill CSV is read by the bill import as generic rows, with the vendor prefix kept and the app matched by slug', async () => {
    const importer = await import('../../../../scripts/cost-import.mjs')
    const { parseBillCsv, aggregateBill } = await import('../../supabase/functions/_shared/spend-bill-csv.ts')
    const csv = importer.billCsv([
      { date: '2026-11-10', service: 'github:actions_linux', cost: 1.25, quantity: 200, unit: 'Minutes', app: 'alpha' },
      { date: '2026-11-11', service: 'github:actions_macos', cost: 0.75, quantity: 10, unit: 'Minutes', app: 'Beta' },
    ])
    const bill = parseBillCsv(csv)
    expect(bill.ok).toBe(true)
    if (!bill.ok) return
    expect(bill.bill.format).toBe('generic')
    expect(bill.bill.rows.map((x) => [x.service, x.app])).toEqual([['github:actions_linux', 'alpha'], ['github:actions_macos', 'Beta']])
    const bySlug = new Map([['alpha', P1], ['beta', P2]])
    const agg = aggregateBill(bill.bill.rows, (name) => (name ? bySlug.get(name.trim().toLowerCase()) ?? null : null))
    expect(agg.unmatched).toBe(0)
    expect(agg.totalUsd).toBeCloseTo(2, 6)
    // The break-even card files that bill under GitHub, so it replaces the CI estimate.
    expect(derive.billLineVendor('other', 'github:actions_linux')).toBe('github')
  })
})
