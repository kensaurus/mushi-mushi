/**
 * FILE: packages/server/src/__tests__/held-fixes-routes.test.ts
 * PURPOSE: Fixes, Shipped past a hold (review r3 P0-2; D22 as changed by the lead, on the owner's
 *          delegation, 2026-12-10), on a fake database:
 *   - the list holds only held fixes that shipped inside a batch, high-risk first (the quality gate's
 *     path classifier on files_changed), with the diff link and the AI review's summary;
 *   - a person decides: "fine" (owner or admin) or "needs a fix" (with a note: reopens the report);
 *   - an automated console, a viewer, a fix the review did not hold, or a missing note are refused,
 *     and nothing is recorded.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
let role = 'owner'
const checked = vi.hoisted(() => ({ calls: [] as unknown[] }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/pr-check-db.ts', () => ({ checkPullNow: async (...a: unknown[]) => { checked.calls.push(a); return { ok: true } } }))
vi.mock('../../supabase/functions/_shared/pr-check-github.ts', () => ({ liveGithub: () => ({}), liveDetailsUrl: () => 'https://console.test/fixes' }))
vi.mock('../../supabase/functions/_shared/reporter-comms.ts', () => ({ postTeamNote: vi.fn(async () => ({ ok: true })) }))
// The batches that carry the fix (its pr_checks filter has its own test in fold-holds.test.ts).
vi.mock('../../supabase/functions/_shared/hold-decisions-db.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  batchChecksCarrying: async () => [{ repo: 'acme/app', prNumber: 1418 }],
}))
vi.mock('../../supabase/functions/api/shared.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  userCanAccessProject: async () => ({ allowed: role !== 'none', role }),
}))

let routes: typeof import('../../supabase/functions/api/routes/held-fixes.ts')
let HonoCtor: typeof import('hono').Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  routes = await import('../../supabase/functions/api/routes/held-fixes.ts')
  HonoCtor = (await import('hono')).Hono
})

const P = '3000000e-0000-4000-8000-000000000000'
const HIGH = '6000000e-0000-4000-8000-000000000001'
const LOW = '6000000e-0000-4000-8000-000000000002'
const MERGED = '6000000e-0000-4000-8000-000000000003'
const OWN = '6000000e-0000-4000-8000-000000000004'
const R1 = '4000000e-0000-4000-8000-000000000001'
const shipped = new Date(Date.now() - 3 * 86_400_000).toISOString()
const attempt = (id: string, over: Record<string, unknown> = {}) => ({
  id, project_id: P, report_id: R1, pr_number: 1414, pr_url: 'https://github.com/acme/app/pull/1414', merged_via_pr_number: 1418,
  merged_via_pr_url: 'https://github.com/acme/app/pull/1418', shipped_at: shipped, commit_sha: `head-${id.slice(-1)}`, files_changed: ['src/components/Button.tsx'], regressed_at: null, ...over,
})
const review = (fix_attempt_id: string, verdict: string) => ({ id: `rv-${fix_attempt_id}`, fix_attempt_id, project_id: P, status: 'completed', verdict, summary: 'The fix changes the sign-in redirect without a test.', completed_at: shipped })

beforeEach(() => {
  role = 'owner'
  checked.calls = []
  db = makeFakeDb({
    fix_attempts: [
      attempt(LOW),
      attempt(HIGH, { files_changed: ['src/lib/auth/session.ts', 'src/a.ts'] }),
      attempt(MERGED),
      // Merged on its own (not inside a batch): not a held batch ship.
      attempt(OWN, { merged_via_pr_number: 1414 }),
    ],
    fix_reviews: [review(LOW, 'hold'), review(HIGH, 'fix_first'), review(MERGED, 'merge'), review(OWN, 'hold')],
    fix_hold_decisions: [],
    fix_regressions: [],
    fix_events: [],
    audit_logs: [],
    reports: [{ id: R1, project_id: P, summary: 'Sign-in loops back to the login page', description: null, status: 'fixed', reopened_at: null, regressed_at: null }],
  } as never, {
    autoId: true,
    rpc: (fn, args) => {
      if (fn !== 'record_hold_decision') return undefined
      const rows = db.table('fix_hold_decisions') as Array<Record<string, unknown>>
      const a = (db.table('fix_attempts') as Array<Record<string, unknown>>).find((x) => x.id === args.p_fix_attempt_id)!
      rows.push({ fix_attempt_id: args.p_fix_attempt_id, project_id: a.project_id, outcome: args.p_outcome, note: args.p_note, decided_by: args.p_user, decided_at: new Date().toISOString(), evidence: 'console_session', head_sha: a.commit_sha })
      return 'inserted'
    },
  })
})

function app() {
  const a = new HonoCtor()
  a.use('*', async (c, next) => {
    c.set('userId' as never, 'user-a' as never)
    await next()
  })
  routes.registerHeldFixesRoutes(a as never)
  return a
}
const post = (body: unknown, ua = 'Mozilla/5.0 (Windows NT 10.0) Chrome/131') => ({ method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'User-Agent': ua } })
type List = { rows: Array<{ attemptId: string; high: boolean; areas: string[]; person: string | null; diffUrl: string | null; reviewSummary: string | null; reportTitle: string | null }>; counts: Record<string, number> }
const list = async (q = '') => ((await (await app().request(`/v1/admin/projects/${P}/held-fixes${q}`)).json()) as { data: List }).data

describe('GET held-fixes', () => {
  it('lists held fixes that shipped inside a batch, high-risk first, with the diff and the review', async () => {
    const data = await list()
    expect(data.rows.map((r) => r.attemptId)).toEqual([HIGH, LOW])
    expect(data.rows[0]).toMatchObject({ high: true, areas: ['sign-in'], person: null, diffUrl: 'https://github.com/acme/app/pull/1414/files', reviewSummary: expect.stringContaining('sign-in redirect'), reportTitle: 'Sign-in loops back to the login page' })
    expect(data.counts).toEqual({ shipped: 2, unreviewed: 2, high: 1, highUnreviewed: 1 })
  })
})

describe('POST held-fixes/:attemptId/decide', () => {
  it('records a person\'s "fine" on the fix\'s head and checks the batches again', async () => {
    const res = await app().request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'fine' }))
    expect(res.status).toBe(200)
    expect(db.rpcCalls).toEqual([{ fn: 'record_hold_decision', args: { p_fix_attempt_id: HIGH, p_outcome: 'fine', p_user: 'user-a', p_note: null } }])
    expect((db.table('fix_events') as Array<Record<string, unknown>>)[0]).toMatchObject({ kind: 'reviewed', status: 'ok', label: 'A person read it after it shipped: fine' })
    const data = await list()
    expect(data.rows.find((r) => r.attemptId === HIGH)).toMatchObject({ person: 'cleared' })
    expect(data.counts.highUnreviewed).toBe(0)
    // The open batch that carries it is checked again, so its Mushi check shows the decision.
    expect(checked.calls).toEqual([[expect.anything(), expect.anything(), { projectId: P, repo: 'acme/app', prNumber: 1418 }]])
    expect(((await res.json()) as { data: { rechecked: number[] } }).data.rechecked).toEqual([1418])
  })

  it('"needs a fix" needs a note, and reopens the shipped report', async () => {
    expect((await app().request(`/v1/admin/projects/${P}/held-fixes/${LOW}/decide`, post({ outcome: 'needs_fix' }))).status).toBe(400)
    role = 'member'
    const res = await app().request(`/v1/admin/projects/${P}/held-fixes/${LOW}/decide`, post({ outcome: 'needs_fix', note: 'The redirect still loops on Safari.' }))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { reopened: boolean } }).data.reopened).toBe(true)
    expect((db.table('reports') as Array<Record<string, unknown>>)[0]).toMatchObject({ status: 'reopened', fixed_at: null })
    expect((await list()).rows.find((r) => r.attemptId === LOW)).toMatchObject({ person: 'needs_fix' })
  })

  it('refuses an automated console, a viewer, a member saying "fine", and a fix the review did not hold', async () => {
    expect((await app().request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'fine', automationSignals: { webdriver: true, headless: false } }))).status).toBe(403)
    expect((await app().request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'fine' }, 'Mozilla/5.0 HeadlessChrome/131'))).status).toBe(403)
    role = 'viewer'
    expect((await app().request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'needs_fix', note: 'nope nope' }))).status).toBe(403)
    role = 'member'
    expect((await app().request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'fine' }))).status).toBe(403)
    role = 'owner'
    expect((await app().request(`/v1/admin/projects/${P}/held-fixes/${MERGED}/decide`, post({ outcome: 'fine' }))).status).toBe(409)
    expect(db.rpcCalls).toEqual([])
  })
})
