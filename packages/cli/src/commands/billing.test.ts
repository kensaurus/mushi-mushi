import { describe, expect, it, vi } from 'vitest'
import type * as ConfigModule from '../config.js'
import { errorReply, okReply, runCli, TEST_CONFIG, TEST_PROJECT_ID, type RecordedCall, type ScriptedReply } from '../test-harness.js'
import { planLabel, registerBillingCommands } from './billing.js'

vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigModule>()
  return { ...actual, loadConfig: () => ({ ...TEST_CONFIG }) }
})

/** What GET /v1/admin/billing/stats answers for a paying team (api/routes/billing.ts). */
const STATS = {
  projectId: TEST_PROJECT_ID,
  projectName: 'Acme',
  organizationId: '22222222-2222-4222-8222-222222222222',
  billingMode: 'stripe',
  planId: 'indie',
  planDisplayName: 'Builder',
  subscriptionStatus: 'active',
  isComplimentary: false,
  hasStripeCustomer: true,
  paymentOk: true,
  cancelAtPeriodEnd: true,
  reportsUsed: 12,
  reportsLimit: null,
  usagePct: null,
  overQuota: false,
  approachingQuota: false,
  diagnosesUsed: 250,
  diagnosesLimit: 1000,
  diagnosesUsagePct: 25,
  overDiagnosisQuota: false,
  approachingDiagnosisQuota: false,
  byokUncapped: false,
  monthlySpendCapUsd: 50,
  overageRateDiagnoses: 0.03,
  fixesAttempted: 4,
  fixesSucceeded: 3,
  llmCostUsdMonth: 1.25,
  periodEnd: '2027-01-14T00:00:00.000Z',
  quotaResetsAt: '2027-01-14T00:00:00.000Z',
  renewsAt: '2027-01-14T00:00:00.000Z',
  billingInterval: 'monthly',
  projectCount: 2,
  freeLimitReports: 1000,
  freeLimitDiagnoses: 100,
  pastDueProjects: 0,
  unpaidProjects: 0,
}
/** The same route when the key can't see the team's plan: no diagnosis fields at all. */
const { diagnosesUsed: _u, diagnosesLimit: _l, diagnosesUsagePct: _p, monthlySpendCapUsd: _c, ...NO_PLAN } = STATS

/** The server's two GET routes, each with its own shape, and the spend-cap route, which answers without `data`. */
function server(stats: Record<string, unknown> = STATS) {
  return (call: RecordedCall): ScriptedReply => {
    const path = call.path.split('?')[0]
    if (path === '/v1/admin/billing/stats') return okReply(stats)
    if (path === '/v1/admin/billing') return okReply({ projects: [], plans: [], free_limit_reports_per_month: 1000, free_limit_diagnoses_per_month: 100 })
    if (path === '/v1/admin/billing/spend-cap') return { body: { ok: true, spend_cap_usd: (call.body as { spend_cap_usd: number | null }).spend_cap_usd } }
    return errorReply(404, 'NOT_FOUND', call.path)
  }
}
const run = (argv: string[], stats?: Record<string, unknown>) => runCli(registerBillingCommands, argv, server(stats))

describe('planLabel', () => {
  it('names plans the way the console and pricing page do (2026-10-28)', () => {
    expect(planLabel('free_cloud')).toBe('Free')
    expect(planLabel('indie')).toBe('Builder')
    expect(planLabel('pro')).toBe('Studio')
    expect(planLabel('enterprise')).toBe('Enterprise')
    expect(planLabel('hobby')).toBe('Free')
  })

  it('falls back to the raw id or a dash', () => {
    expect(planLabel('custom_plan')).toBe('custom_plan')
    expect(planLabel(null)).toBe('—')
  })
})

describe('mushi billing status', () => {
  it('prints the plan, usage, overage, cap and renewal the server sends', async () => {
    const { stdout, exitCode } = await run(['billing', 'status'])
    expect(exitCode).toBe(0)
    expect(stdout).toMatch(/Plan:\s+Builder/)
    expect(stdout).toMatch(/Status:\s+active \(cancels at period end\)/)
    expect(stdout).toMatch(/Diagnoses:\s+250 \/ 1000 \(25%\)/)
    expect(stdout).toMatch(/Overage:\s+\$0\.03\/diagnosis/)
    expect(stdout).toMatch(/Spend cap:\s+\$50\/mo/)
    expect(stdout).toMatch(/Renews:\s+2027-01-14/)
  })

  it('--json prints the same fields as `mushi usage --json`', async () => {
    const status = await run(['billing', 'status', '--json'])
    const usage = await run(['usage', '--json'])
    expect(JSON.parse(status.stdout)).toEqual(STATS)
    expect(status.stdout).toBe(usage.stdout)
  })
})

describe('which team the figures belong to', () => {
  it.each([[['usage']], [['billing', 'status']], [['billing', 'cap']]])('%j asks for the configured project', async (argv) => {
    const { calls } = await run(argv)
    expect(calls.map((c) => c.path)).toEqual([`/v1/admin/billing/stats?project_id=${TEST_PROJECT_ID}`])
  })

  it.each([[['usage']], [['billing', 'status']], [['billing', 'cap']]])('%j says so when the key cannot see the plan', async (argv) => {
    const { stdout, error } = await run(argv, NO_PLAN)
    expect(error?.message).toContain("can't see")
    expect(stdout).not.toMatch(/undefined|No spend cap/)
  })
})

describe('mushi usage: when the period ends', () => {
  const annual = { ...STATS, billingInterval: 'annual', cancelAtPeriodEnd: false, quotaResetsAt: '2027-01-01T00:00:00.000Z', renewsAt: '2027-11-14T00:00:00.000Z', periodEnd: '2027-11-14T00:00:00.000Z' }

  it('an annual plan shows both dates: the diagnoses reset monthly, the plan renews once a year', async () => {
    const { stdout } = await run(['usage'], annual)
    expect(stdout).toContain('Included diagnoses reset: 2027-01-01')
    expect(stdout).toContain('Subscription renews: 2027-11-14')
    expect(stdout).not.toContain('Period ends')
  })

  it('a cancelled plan does not renew, it ends', async () => {
    const { stdout } = await run(['usage'], { ...annual, cancelAtPeriodEnd: true })
    expect(stdout).toContain('Subscription ends: 2027-11-14')
    expect(stdout).not.toContain('renews')
  })

  it.each([
    ['the dates are the same', STATS, '2027-01-14'],
    ['there is no subscription', { ...STATS, renewsAt: null, quotaResetsAt: '2027-01-01T00:00:00.000Z' }, '2027-01-01'],
    ['an older server sends no reset date', { ...STATS, quotaResetsAt: undefined }, '2027-01-14'],
  ])('one line when %s', async (_when, stats, day) => {
    const { stdout } = await run(['usage'], stats)
    expect(stdout).toContain(`Period ends: ${day}`)
    expect(stdout).not.toMatch(/reset:|renews:/)
  })
})

describe('mushi usage when diagnoses are paused', () => {
  const paused = { ...STATS, diagnosesUsed: 2700, diagnosesUsagePct: 270, overDiagnosisQuota: true }

  it('at the spend cap it names the cap and how to raise it', async () => {
    const { stdout } = await run(['usage'], paused)
    expect(stdout).toContain('$50/mo')
    expect(stdout).toContain('mushi billing cap <usd>')
    expect(stdout).toContain('/billing')
  })

  it('without paid overage only an upgrade helps, so the cap is not named', async () => {
    const { stdout } = await run(['usage'], { ...paused, planId: 'free_cloud', overageRateDiagnoses: null, monthlySpendCapUsd: null, subscriptionStatus: 'free' })
    expect(stdout).toContain('Diagnoses paused')
    expect(stdout).toContain('upgrade at')
    expect(stdout).not.toContain('mushi billing cap')
  })

  it('a given plan has no cap of its own to raise', async () => {
    const { stdout } = await run(['usage'], { ...paused, isComplimentary: true, billingMode: 'complimentary' })
    expect(stdout).toContain('Diagnoses paused')
    expect(stdout).toContain('2027-01-14')
    expect(stdout).not.toContain('mushi billing cap')
  })
})

describe('mushi billing cap', () => {
  it('sets a cap and says which', async () => {
    const { stdout, calls, exitCode } = await run(['billing', 'cap', '100'])
    expect(calls[0]!.body).toEqual({ project_id: TEST_PROJECT_ID, spend_cap_usd: 100 })
    expect(stdout).toContain('Spend cap set to $100/mo')
    expect(exitCode).toBe(0)
  })

  it('clearing it leaves the plan\'s own cap, and says so', async () => {
    const { stdout, calls } = await run(['billing', 'cap', 'default'])
    expect(calls[0]!.body).toEqual({ project_id: TEST_PROJECT_ID, spend_cap_usd: null })
    expect(stdout).toContain("the plan's default")
    expect(stdout).not.toContain('no hard monthly limit')
  })

  it('0 is a cap of $0, as the pricing page says, not the plan\'s default', async () => {
    const { stdout, calls } = await run(['billing', 'cap', '0'])
    expect(calls[0]!.body).toEqual({ project_id: TEST_PROJECT_ID, spend_cap_usd: 0 })
    expect(stdout).toContain('pause at the included amount')
  })

  it('refuses what is not an amount, and sends nothing', async () => {
    for (const bad of ['0abc', 'none', '1e3']) {
      const { calls, exitCode } = await run(['billing', 'cap', bad])
      expect(exitCode).toBe(2)
      expect(calls).toHaveLength(0)
    }
  })
})
