/**
 * FILE: packages/server/src/__tests__/held-fixes-routes.test.ts
 * PURPOSE: Fixes, Shipped past a hold (review r3 P0-2; D22 as changed by the lead, on the owner's
 *          delegation, 2026-12-10), on a fake database:
 *   - the list holds only held fixes that shipped inside a batch, high-risk first (the quality gate's
 *     path classifier on files_changed), with the diff link and the AI review's summary;
 *   - a person decides: "fine" (owner or admin) or "needs a fix" (with a note: reopens the report);
 *   - an automated console, a viewer, a fix the review did not hold, or a missing note are refused,
 *     and nothing is recorded;
 *   - R4-2: "fine" needs a fresh passkey or authenticator proof (403 PERSON_PROOF_REQUIRED with the
 *     plain message otherwise, nothing recorded); one proof is one decision; "needs a fix" without
 *     proof is recorded as unverified; a batch the person saw listed takes one proof.
 *   - ADR 0142: accepting without reading takes a shipped fix off the list as its own kind, at any
 *     risk, with a person's proof, and never counts as a read; a random sample of the low and medium
 *     risk ones is accepted only once every sampled fix was opened and none had a fault.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
let role = 'owner'
/** The request's amr (R4-2): a fresh passkey verification unless a test changes it. */
let amr: Array<{ method: string; timestamp: number }> = []
let factorCount = 1
let rpcFails = false
let marks: Array<{ fix_attempt_id: string; mark: string }> = []
const usedProofs = new Set<string>()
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
  amr = [{ method: 'mfa/webauthn', timestamp: Math.floor(Date.now() / 1000) - 5 }, { method: 'password', timestamp: Math.floor(Date.now() / 1000) - 3600 }]
  factorCount = 1
  rpcFails = false
  marks = []
  usedProofs.clear()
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
    held_fix_samples: [],
    fix_verified_reads: [],
    fix_attention_events: [],
    fix_merge_queue: [],
    fix_regressions: [],
    fix_events: [],
    audit_logs: [],
    reports: [{ id: R1, project_id: P, title: 'Sign-in loops back to the login page', summary: 'redirectTo is dropped after the callback', description: null, status: 'fixed', reopened_at: null, regressed_at: null }],
  } as never, {
    autoId: true,
    rpc: (fn, args) => {
      if (fn === 'person_factors') return Array.from({ length: factorCount }, (_, i) => ({ id: `f${i}`, type: 'webauthn', created_at: shipped, alerted_at: shipped, confirmed_at: null, counts: true }))
      if (fn === 'claim_person_proof') {
        // One verification, one claim (person_proofs unique on user, method, amr time).
        const key = `${args.p_user}|${args.p_method}|${args.p_amr_at}`
        if (usedProofs.has(key)) return { ok: false, code: 'proof_used' }
        usedProofs.add(key)
        return { ok: true, proof_id: `proof-${usedProofs.size}` }
      }
      if (fn === 'held_ship_marks') return marks
      if (fn !== 'record_hold_decision') return undefined
      const rows = db.table('fix_hold_decisions') as Array<Record<string, unknown>>
      const a = (db.table('fix_attempts') as Array<Record<string, unknown>>).find((x) => x.id === args.p_fix_attempt_id)!
      // Migration 20261217120000: a "fine" says how it was read, in the same statement.
      if (args.p_outcome === 'fine' && !args.p_read_via) throw new Error('record_hold_decision: fine needs read_via')
      if (rpcFails) throw new Error('connection reset')
      if (String(args.p_outcome).startsWith('accepted_') && !a.shipped_at) return 'not_shipped'
      rows.push({ fix_attempt_id: args.p_fix_attempt_id, project_id: a.project_id, outcome: args.p_outcome, note: args.p_note, decided_by: args.p_user, decided_at: new Date().toISOString(), evidence: args.p_evidence, head_sha: a.commit_sha, read_via: args.p_outcome === 'fine' ? args.p_read_via : null })
      return 'inserted'
    },
  })
})

function app() {
  const a = new HonoCtor()
  a.use('*', async (c, next) => {
    c.set('userId' as never, 'user-a' as never)
    c.set('authMethod' as never, 'jwt' as never)
    c.set('authAmr' as never, amr as never)
    c.set('authSessionId' as never, 'session-1' as never)
    await next()
  })
  routes.registerHeldFixesRoutes(a as never)
  return a
}
const post = (body: unknown, ua = 'Mozilla/5.0 (Windows NT 10.0) Chrome/131') => ({ method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'User-Agent': ua } })
type List = { rows: Array<{ attemptId: string; high: boolean; areas: string[]; person: string | null; unverified?: unknown; diffUrl: string | null; reviewSummary: string | null; reportTitle: string | null }>; counts: Record<string, number> }
const list = async (q = '') => ((await (await app().request(`/v1/admin/projects/${P}/held-fixes${q}`)).json()) as { data: List }).data

describe('GET held-fixes', () => {
  it('lists held fixes that shipped inside a batch, high-risk first, with the diff and the review', async () => {
    const data = await list()
    expect(data.rows.map((r) => r.attemptId)).toEqual([HIGH, LOW])
    expect(data.rows[0]).toMatchObject({ high: true, areas: ['sign-in'], person: null, diffUrl: 'https://github.com/acme/app/pull/1414/files', reviewSummary: expect.stringContaining('sign-in redirect'), reportTitle: 'Sign-in loops back to the login page' })
    expect(data.counts).toEqual({ shipped: 2, unreviewed: 2, high: 1, highUnreviewed: 1, riskUnknown: 0, riskUnknownUnreviewed: 0, leadUnreviewed: 1, acknowledged: 0, highUnreadLeastMinutes: 30, agedOutUnread: 0, agedOutHigh: 0, agedOutLeastMinutes: 0, acceptedUnread: 0, acceptedSample: 0, reverted: 0 })
    // r4 P1-5: why it is high risk, and how serious (sign-in: tier 1).
    expect(data.rows[0]).toMatchObject({ riskTier: 1 })
  })

  // Review r7 S5: Home's "shipped past a hold" row reads the counts only, the same counts.
  it('view=counts: the same counts, no rows, without reading reports or regressions', async () => {
    const full = await list()
    const from = vi.spyOn(db, 'from')
    const counts = await list('?view=counts')
    expect(counts.counts).toEqual(full.counts)
    expect(counts.rows).toEqual([])
    const tables = from.mock.calls.map((c) => c[0])
    expect(tables).not.toContain('reports')
    expect(tables).not.toContain('fix_regressions')
  })

  // MB-089: GET …/held-fixes?view=counts is a Home request of its own, like experience/heat.
  it('view=counts costs HELD_COUNTS_READS reads on this seed, its access lookup included', async () => {
    const { HELD_COUNTS_READS } = await import('./__fixtures__/console-read-budget.ts')
    const from = vi.spyOn(db, 'from')
    const rpc = vi.spyOn(db, 'rpc')
    await list('?view=counts')
    // The access check is mocked in this file: one lookup on every console request.
    expect(from.mock.calls.length + rpc.mock.calls.length + 1).toBe(HELD_COUNTS_READS)
  })
})

describe('POST held-fixes/:attemptId/decide', () => {
  it('records a person\'s "fine" on the fix\'s head and checks the batches again', async () => {
    // r4 P0-1: the person read the high-risk diff in the console for a minute or more, on this head.
    ;(db.table('fix_attention_events') as Array<Record<string, unknown>>).push({ project_id: P, fix_attempt_id: HIGH, source: 'console_view', actor_kind: 'person', dwell_bucket: 'lt5m', head_sha: 'head-1', at: shipped, external_id: 'v1' })
    const res = await app().request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'fine', personProof: true }))
    expect(res.status).toBe(200)
    const calls = db.rpcCalls as Array<{ fn: string; args: Record<string, unknown> }>
    expect(calls.map((c) => c.fn)).toEqual(['claim_person_proof', 'record_hold_decision'])
    expect(calls[0]!.args).toMatchObject({ p_user: 'user-a', p_session: 'session-1', p_method: 'mfa/webauthn', p_purpose: 'hold_fine', p_items: [HIGH] })
    expect(calls[1]!.args).toEqual({ p_fix_attempt_id: HIGH, p_outcome: 'fine', p_user: 'user-a', p_note: null, p_evidence: 'person_verified', p_proof_id: 'proof-1', p_read_via: 'console' })
    expect((db.table('fix_events') as Array<Record<string, unknown>>)[0]).toMatchObject({ kind: 'reviewed', status: 'ok', label: 'A person read it after it shipped: fine' })
    // R4-2: a verified "fine" is a verified read of this head, what the queue and trains need.
    expect(db.table('fix_verified_reads')).toEqual([expect.objectContaining({ fix_attempt_id: HIGH, head_sha: 'head-1', proof_id: 'proof-1', user_id: 'user-a', via: 'hold_fine' })])
    const data = await list()
    expect(data.rows.find((r) => r.attemptId === HIGH)).toMatchObject({ person: 'cleared' })
    expect(data.counts.highUnreviewed).toBe(0)
    // The open batch that carries it is checked again, so its Mushi check shows the decision.
    expect(checked.calls).toEqual([[expect.anything(), expect.anything(), { projectId: P, repo: 'acme/app', prNumber: 1418 }]])
    expect(((await res.json()) as { data: { rechecked: number[]; read: boolean } }).data).toMatchObject({ rechecked: [1418], read: true })
    expect((db.table('fix_hold_decisions') as Array<Record<string, unknown>>)[0]).toMatchObject({ read_via: 'console' })
  })

  // Review r4 P0-1, T12: a high-risk "fine" with no diff read is acknowledged, never a read.
  it('T12: a high-risk "fine" without opening the diff is recorded as acknowledged: no verified read, still unread', async () => {
    const res = await app().request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'fine', personProof: true }))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { read: boolean } }).data.read).toBe(false)
    expect((db.table('fix_hold_decisions') as Array<Record<string, unknown>>)[0]).toMatchObject({ evidence: 'person_verified', read_via: 'none' })
    expect(db.table('fix_verified_reads')).toEqual([])
    expect((db.table('fix_events') as Array<Record<string, unknown>>)[0]).toMatchObject({ label: 'A person said fine without opening the diff (not counted as read)' })
    const data = await list()
    expect(data.rows.find((r) => r.attemptId === HIGH)).toMatchObject({ person: 'acknowledged' })
    expect(data.counts).toMatchObject({ highUnreviewed: 1, acknowledged: 1 })
  })

  // Completion review 2026-12-15: the decision and its read_via are one write, so no failure can
  // leave a high-risk "fine" stored without read_via (which every reader takes as cleared).
  it('a failed write stores nothing: never a high-risk "fine" that reads as cleared', async () => {
    rpcFails = true
    const res = await app().request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'fine', personProof: true }))
    expect(res.status).toBeGreaterThanOrEqual(500)
    expect(db.table('fix_hold_decisions')).toEqual([])
    expect(db.table('fix_verified_reads')).toEqual([])
    const data = await list()
    expect(data.rows.find((r) => r.attemptId === HIGH)).toMatchObject({ person: null })
    expect(data.counts.highUnreviewed).toBe(1)
  })

  it('a high-risk "fine" is never written without read_via, and no separate update sets it later', async () => {
    const update = vi.spyOn(db, 'from')
    await app().request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'fine', personProof: true }))
    const call = (db.rpcCalls as Array<{ fn: string; args: Record<string, unknown> }>).find((c) => c.fn === 'record_hold_decision')!
    expect(call.args.p_read_via).toBe('none')
    expect(update.mock.calls.filter((c) => c[0] === 'fix_hold_decisions')).toHaveLength(0)
  })

  it('a low-risk "fine" needs no diff read', async () => {
    const res = await app().request(`/v1/admin/projects/${P}/held-fixes/${LOW}/decide`, post({ outcome: 'fine', personProof: true }))
    expect(((await res.json()) as { data: { read: boolean } }).data.read).toBe(true)
    expect((db.table('fix_hold_decisions') as Array<Record<string, unknown>>)[0]).toMatchObject({ read_via: 'not_required' })
  })

  it('"needs a fix" needs a note, and reopens the shipped report', async () => {
    expect((await app().request(`/v1/admin/projects/${P}/held-fixes/${LOW}/decide`, post({ outcome: 'needs_fix' }))).status).toBe(400)
    role = 'member'
    const res = await app().request(`/v1/admin/projects/${P}/held-fixes/${LOW}/decide`, post({ outcome: 'needs_fix', note: 'The redirect still loops on Safari.', personProof: true }))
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

describe('ADR 0142: accepting without reading', () => {
  const accept = (ids: string[], body: Record<string, unknown> = { personProof: true }) =>
    app().request(`/v1/admin/projects/${P}/held-fixes/decide-batch`, post({ ...body, items: ids.map((attemptId) => ({ attemptId, outcome: 'accept_unread' })) }))

  it('a high-risk fix is accepted on its own, with its own check; a batch of low and medium risk under one', async () => {
    const batch = await accept([HIGH, LOW])
    expect([batch.status, ((await batch.json()) as { error: { code: string } }).error.code]).toEqual([400, 'ONE_AT_A_TIME'])
    expect(db.table('fix_hold_decisions')).toEqual([])
    const one = await app().request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'accept_unread', personProof: true }))
    expect(one.status).toBe(200)
    amr = [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) - 1 }]
    expect((await accept([LOW])).status).toBe(200)
    const claims = (db.rpcCalls as Array<{ fn: string; args: Record<string, unknown> }>).filter((c) => c.fn === 'claim_person_proof')
    expect(claims.map((c) => c.args)).toMatchObject([{ p_purpose: 'hold_accept_unread', p_items: [HIGH] }, { p_purpose: 'hold_accept_unread', p_items: [LOW] }])
    expect((db.table('fix_hold_decisions') as Array<Record<string, unknown>>).map((d) => [d.outcome, d.evidence, d.read_via])).toEqual([['accepted_unread', 'person_verified', null], ['accepted_unread', 'person_verified', null]])
    expect(db.table('fix_verified_reads')).toEqual([])
    expect(checked.calls).toEqual([])
    expect((db.table('fix_events') as Array<Record<string, unknown>>)[0]).toMatchObject({ label: 'A person accepted it without reading (not counted as read)' })
    const data = await list()
    expect(data.rows.map((r) => r.person)).toEqual(['accepted_unread', 'accepted_unread'])
    expect(data.counts).toMatchObject({ unreviewed: 0, highUnreviewed: 0, highUnreadLeastMinutes: 0, acceptedUnread: 2 })
  })

  it('needs an owner or admin with a fresh proof, a shipped fix, and no other decision beside it', async () => {
    expect((await accept([LOW], {})).status).toBe(200)
    db.table('fix_hold_decisions').length = 0
    amr = []
    expect((await accept([LOW])).status).toBe(403)
    amr = [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }]
    role = 'member'
    expect((await accept([LOW])).status).toBe(403)
    role = 'owner'
    const mixed = await app().request(`/v1/admin/projects/${P}/held-fixes/decide-batch`, post({ personProof: true, items: [{ attemptId: LOW, outcome: 'accept_unread' }, { attemptId: HIGH, outcome: 'fine' }] }))
    expect(mixed.status).toBe(400)
    ;(db.table('fix_attempts') as Array<Record<string, unknown>>).find((a) => a.id === LOW)!.shipped_at = null
    const open = await accept([LOW])
    expect([open.status, ((await open.json()) as { error: { code: string } }).error.code]).toEqual([409, 'NOT_SHIPPED'])
    expect(db.table('fix_hold_decisions')).toEqual([])
  })

  it('a fix that shipped over 30 days ago stays on the list and in the minutes until someone settles it', async () => {
    const old = { shipped_at: new Date(Date.now() - 40 * 86_400_000).toISOString() }
    Object.assign((db.table('fix_attempts') as Array<Record<string, unknown>>).find((a) => a.id === HIGH)!, old)
    marks = [{ fix_attempt_id: HIGH, mark: 'aged_out' }]
    const data = await list()
    expect(data.rows[0]).toMatchObject({ attemptId: HIGH, agedOut: true, person: null })
    expect(data.counts).toMatchObject({ highUnreviewed: 1, highUnreadLeastMinutes: 30, agedOutUnread: 1, agedOutHigh: 1, agedOutLeastMinutes: 30 })
    expect((await list('?view=counts')).counts).toEqual(data.counts)
    // A merged revert settles it: nothing is left to read.
    Object.assign((db.table('fix_attempts') as Array<Record<string, unknown>>).find((a) => a.id === HIGH)!, { shipped_at: shipped })
    marks = [{ fix_attempt_id: HIGH, mark: 'reverted' }]
    expect((await list()).counts).toMatchObject({ highUnreviewed: 0, highUnreadLeastMinutes: 0, reverted: 1 })
  })
})

describe('ADR 0142: an acceptance sample', () => {
  const url = `/v1/admin/projects/${P}/held-fixes/sample`
  const ids = Array.from({ length: 44 }, (_, i) => `7000000e-0000-4000-8000-${String(i).padStart(12, '0')}`)
  type Run = { id: string; population: number; sampleSize: number; atMost: number; readCount: number; state: string; attemptIds: string[] }
  const view = async () => ((await (await app().request(url)).json()) as { data: { population: number; options: unknown[]; run: Run | null } }).data
  const read = (id: string, outcome = 'fine', opened = true) => {
    db.table('fix_hold_decisions').push({ fix_attempt_id: id, project_id: P, outcome, decided_by: 'user-a', decided_at: shipped, evidence: 'person_verified', head_sha: `head-${id.slice(-1)}`, read_via: outcome === 'fine' ? 'not_required' : null })
    if (opened) db.table('fix_attention_events').push({ project_id: P, fix_attempt_id: id, source: 'console_view', actor_kind: 'person', dwell_bucket: 'lt5m', head_sha: `head-${id.slice(-1)}`, at: shipped, external_id: `v-${id}` })
  }
  beforeEach(() => {
    // 44 low and medium risk ones, beside the high-risk one that is never sampled.
    ;(db.table('fix_attempts') as unknown[]).push(...ids.map((id) => attempt(id)))
    ;(db.table('fix_reviews') as unknown[]).push(...ids.map((id) => review(id, 'hold')))
    db.table('fix_attempts').splice(db.table('fix_attempts').findIndex((a) => a.id === LOW), 1)
  })
  const start = async (limit: unknown) => app().request(url, post({ limit }))

  it('offers what each limit costs, picks the sample itself, and never a high-risk fix', async () => {
    expect(await view()).toEqual({ population: 44, options: [{ limit: 0.1, sampleSize: 19, atMost: 4 }, { limit: 0.05, sampleSize: 28, atMost: 2 }], run: null })
    expect((await start(0.5)).status).toBe(400)
    const run = ((await (await start(0.1)).json()) as { data: Run }).data
    expect(run).toMatchObject({ population: 44, sampleSize: 19, atMost: 4, readCount: 0, state: 'reading' })
    expect(new Set(run.attemptIds).size).toBe(19)
    expect(run.attemptIds.every((id) => ids.includes(id))).toBe(true)
    // One at a time: nobody starts over until a clean sample comes up.
    expect((await start(0.1)).status).toBe(409)
  })

  it('accepts the rest only after every sampled diff was opened and said fine, with one proof', async () => {
    const run = ((await (await start(0.1)).json()) as { data: Run }).data
    for (const id of run.attemptIds.slice(0, 18)) read(id)
    // Said fine without opening it: not read.
    read(run.attemptIds[18]!, 'fine', false)
    expect((await view()).run).toMatchObject({ readCount: 18, state: 'reading' })
    const early = await app().request(`${url}/${run.id}/accept`, post({ personProof: true }))
    expect(early.status).toBe(409)
    expect((db.rpcCalls as Array<{ fn: string }>).filter((c) => c.fn === 'claim_person_proof')).toEqual([])
    db.table('fix_attention_events').push({ project_id: P, fix_attempt_id: run.attemptIds[18], source: 'console_view', actor_kind: 'person', dwell_bucket: 'lt5m', head_sha: `head-${run.attemptIds[18]!.slice(-1)}`, at: shipped, external_id: 'late' })
    expect((await view()).run).toMatchObject({ readCount: 19, state: 'ready' })
    const res = await app().request(`${url}/${run.id}/accept`, post({ personProof: true }))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { accepted: number } }).data.accepted).toBe(25)
    const counts = (await list()).counts
    expect(counts).toMatchObject({ acceptedSample: 25, acceptedUnread: 0, unreviewed: 1, highUnreviewed: 1 })
    expect((await view()).run).toBeNull()
  })

  it('one fault stops it: the rest has to be read before another sample', async () => {
    const run = ((await (await start(0.05)).json()) as { data: Run }).data
    for (const id of run.attemptIds.slice(1)) read(id)
    read(run.attemptIds[0]!, 'needs_fix')
    expect((await view()).run).toMatchObject({ state: 'fault_found' })
    expect((await app().request(`${url}/${run.id}/accept`, post({ personProof: true }))).status).toBe(409)
    const again = await start(0.1)
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe('READ_THE_REST')
  })
})

describe('R4-2: a person\'s proof', () => {
  const decide = (id: string, body: unknown) => app().request(`/v1/admin/projects/${P}/held-fixes/${id}/decide`, post(body))

  it('refuses "fine" without a fresh verification, with the plain message, and records nothing', async () => {
    // A verification older than two minutes is not proof; neither is a password sign-in.
    amr = [{ method: 'mfa/webauthn', timestamp: Math.floor(Date.now() / 1000) - 600 }, { method: 'password', timestamp: Math.floor(Date.now() / 1000) - 5 }]
    const res = await decide(HIGH, { outcome: 'fine', personProof: true })
    expect(res.status).toBe(403)
    const body = (await res.json()) as { error: { code: string; reason: string; message: string } }
    expect(body.error).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh' })
    expect(body.error.message).toContain('Verify it\'s you')
    expect(db.table('fix_hold_decisions')).toEqual([])
  })

  it('tells someone with no passkey to add one in Settings › Security', async () => {
    amr = []
    factorCount = 0
    const res = await decide(HIGH, { outcome: 'fine' })
    expect(res.status).toBe(403)
    const body = (await res.json()) as { error: { reason: string; message: string } }
    expect(body.error.reason).toBe('no_factor')
    expect(body.error.message).toBe('Add an authenticator app in Settings › Security to decide held fixes. Mushi Mushi asks for it so an agent using your browser cannot decide for you.')
    expect(db.table('fix_hold_decisions')).toEqual([])
  })

  it('one verification proves one decision: the second "fine" with the same one is refused', async () => {
    expect((await decide(HIGH, { outcome: 'fine', personProof: true })).status).toBe(200)
    const again = await decide(LOW, { outcome: 'fine', personProof: true })
    expect(again.status).toBe(403)
    expect(((await again.json()) as { error: { reason: string } }).error.reason).toBe('proof_used')
    expect((db.table('fix_hold_decisions') as unknown[]).length).toBe(1)
  })

  it('records "needs a fix" without proof as unverified, and it does not count as a person', async () => {
    const res = await decide(LOW, { outcome: 'needs_fix', note: 'The redirect still loops on Safari.' })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { verified: boolean } }).data.verified).toBe(false)
    expect((db.table('fix_hold_decisions') as Array<Record<string, unknown>>)[0]).toMatchObject({ outcome: 'needs_fix', evidence: 'console_unverified' })
    expect(db.table('fix_verified_reads')).toEqual([])
    expect((db.table('fix_events') as Array<Record<string, unknown>>)[0]!.label).toContain('not verified')
    // holdState reads only person_verified: the list still says nobody decided.
    expect((await list()).rows.find((r) => r.attemptId === LOW)).toMatchObject({ person: null, unverified: { outcome: 'needs_fix', note: 'The redirect still loops on Safari.', evidence: 'console_unverified' } })
  })

  // Review r4 P0-1, T11: one proof for many is for low-risk fixes only.
  it('T11: a batch with a high-risk or unknown-risk fix is refused (400) before anything is claimed or recorded', async () => {
    const res = await app().request(`/v1/admin/projects/${P}/held-fixes/decide-batch`, post({ personProof: true, items: [{ attemptId: LOW, outcome: 'fine' }, { attemptId: HIGH, outcome: 'fine' }] }))
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('ONE_AT_A_TIME')
    expect(db.table('fix_hold_decisions')).toEqual([])
    expect((db.rpcCalls as Array<{ fn: string }>).filter((c) => c.fn === 'claim_person_proof')).toEqual([])
    // No file list stored: risk unknown, refused the same way.
    ;(db.table('fix_attempts') as Array<Record<string, unknown>>).find((a) => a.id === LOW)!.files_changed = []
    expect((await app().request(`/v1/admin/projects/${P}/held-fixes/decide-batch`, post({ personProof: true, items: [{ attemptId: LOW, outcome: 'fine' }] }))).status).toBe(400)
  })

  it('decides a listed batch with one verification', async () => {
    // Both low risk (r4 P0-1: a high-risk one is decided on its own).
    ;(db.table('fix_attempts') as Array<Record<string, unknown>>).find((a) => a.id === HIGH)!.files_changed = ['src/components/Card.tsx']
    const res = await app().request(`/v1/admin/projects/${P}/held-fixes/decide-batch`, post({
      personProof: true,
      items: [{ attemptId: HIGH, outcome: 'fine' }, { attemptId: LOW, outcome: 'needs_fix', note: 'Loops on Safari.' }],
    }))
    expect(res.status).toBe(200)
    const data = ((await res.json()) as { data: { results: Array<{ ok: boolean; verified: boolean }>; verified: boolean } }).data
    expect(data.verified).toBe(true)
    expect(data.results.map((r) => r.ok && r.verified)).toEqual([true, true])
    const claims = (db.rpcCalls as Array<{ fn: string; args: Record<string, unknown> }>).filter((c) => c.fn === 'claim_person_proof')
    expect(claims).toHaveLength(1)
    expect(claims[0]!.args).toMatchObject({ p_purpose: 'hold_batch', p_items: [HIGH, LOW] })
    expect((db.table('fix_hold_decisions') as Array<Record<string, unknown>>).map((r) => r.evidence)).toEqual(['person_verified', 'person_verified'])
  })

  it('refuses a batch with a "fine" and no proof before recording anything; checks every item first', async () => {
    ;(db.table('fix_attempts') as Array<Record<string, unknown>>).find((a) => a.id === HIGH)!.files_changed = ['src/components/Card.tsx']
    amr = []
    const noProof = await app().request(`/v1/admin/projects/${P}/held-fixes/decide-batch`, post({ items: [{ attemptId: HIGH, outcome: 'fine' }] }))
    expect(noProof.status).toBe(403)
    amr = [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }]
    const notHeld = await app().request(`/v1/admin/projects/${P}/held-fixes/decide-batch`, post({ personProof: true, items: [{ attemptId: HIGH, outcome: 'fine' }, { attemptId: MERGED, outcome: 'fine' }] }))
    expect(notHeld.status).toBe(409)
    expect(db.table('fix_hold_decisions')).toEqual([])
    // Nothing was claimed either: the proof is still good for the person's next try.
    expect((db.rpcCalls as Array<{ fn: string }>).filter((c) => c.fn === 'claim_person_proof')).toEqual([])
  })

  it('an API key or a sub-request without a token never proves anything', async () => {
    const a = new HonoCtor()
    a.use('*', async (c, next) => {
      c.set('userId' as never, 'user-a' as never)
      c.set('authMethod' as never, 'apiKey' as never)
      await next()
    })
    routes.registerHeldFixesRoutes(a as never)
    const res = await a.request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'fine', personProof: true }))
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: { reason: string } }).error.reason).toBe('not_console')
  })
})

describe('an AI agent\'s own account (owner, 2026-12-10)', () => {
  it('is refused "fine" with the plain message, and its "needs a fix" is recorded as an agent\'s', async () => {
    const prev = process.env.MUSHI_AGENT_USER_IDS
    // The test's session user is 'user-a', not a UUID: list a UUID and make the session that user.
    const AGENT = '9000000a-0000-4000-8000-000000000003'
    process.env.MUSHI_AGENT_USER_IDS = AGENT
    try {
      const a = new HonoCtor()
      a.use('*', async (c, next) => {
        c.set('userId' as never, AGENT as never)
        c.set('authMethod' as never, 'jwt' as never)
        c.set('authAmr' as never, amr as never)
        c.set('authSessionId' as never, 'session-1' as never)
        await next()
      })
      routes.registerHeldFixesRoutes(a as never)
      const fine = await a.request(`/v1/admin/projects/${P}/held-fixes/${HIGH}/decide`, post({ outcome: 'fine', personProof: true }))
      expect(fine.status).toBe(403)
      expect(((await fine.json()) as { error: Record<string, unknown> }).error).toMatchObject({ code: 'AGENT_ACCOUNT', message: "A person decides held fixes; this account is an agent's." })
      const batch = await a.request(`/v1/admin/projects/${P}/held-fixes/decide-batch`, post({ personProof: true, items: [{ attemptId: HIGH, outcome: 'fine' }] }))
      expect(batch.status).toBe(403)
      const nf = await a.request(`/v1/admin/projects/${P}/held-fixes/${LOW}/decide`, post({ outcome: 'needs_fix', note: 'Loops on Safari.', personProof: true }))
      expect(nf.status).toBe(200)
      expect((db.table('fix_hold_decisions') as Array<Record<string, unknown>>)).toEqual([expect.objectContaining({ outcome: 'needs_fix', evidence: 'agent_account' })])
      expect((db.rpcCalls as Array<{ fn: string }>).filter((c) => c.fn === 'claim_person_proof')).toEqual([])
      expect((db.table('fix_events') as Array<Record<string, unknown>>)[0]!.label).toContain('An agent account')
    } finally {
      if (prev === undefined) delete process.env.MUSHI_AGENT_USER_IDS
      else process.env.MUSHI_AGENT_USER_IDS = prev
    }
  })
})
