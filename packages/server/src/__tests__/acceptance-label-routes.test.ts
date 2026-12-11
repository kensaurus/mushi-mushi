/**
 * FILE: packages/server/src/__tests__/acceptance-label-routes.test.ts
 * PURPOSE: The routes behind the bug page's acceptance check (D20) and the Judge page's blind
 *          labels (ADR 0138), on a fake database:
 *   - the check's state comes from its first result and the runs since the fix went live;
 *   - a restricted report shows none of its words;
 *   - a person approves a check once (who and when), with a fresh check that it is them (2026-12-11;
 *     every refusal is in acceptance-approval-paths.test.ts); only an owner or admin changes the
 *     triage setting;
 *   - the label queue returns Stage 1's extract only, never a code or a summary, and takes the
 *     labeller from the session; one label per person per report.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
let role = 'owner'
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: vi.fn(async () => undefined) }))
// R4-2: the person's passkey check (person-proof-db.ts has its own tests).
const proofState = vi.hoisted(() => ({ outcome: { ok: false, code: 'not_console' } as Record<string, unknown> }))
vi.mock('../../supabase/functions/_shared/person-proof-db.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), claimPersonProof: async () => proofState.outcome }))
vi.mock('../../supabase/functions/api/shared.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  userCanAccessProject: async () => ({ allowed: role !== 'none', role }),
  accessibleProjectIds: async () => [P],
}))

let acceptance: typeof import('../../supabase/functions/api/routes/acceptance-checks.ts')
let labels: typeof import('../../supabase/functions/api/routes/breakdown-labels.ts')
let HonoCtor: typeof import('hono').Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  acceptance = await import('../../supabase/functions/api/routes/acceptance-checks.ts')
  labels = await import('../../supabase/functions/api/routes/breakdown-labels.ts')
  HonoCtor = (await import('hono')).Hono
})

const P = '3000000d-0000-4000-8000-000000000000'
const R = '4000000d-0000-4000-8000-000000000000'
const R2 = '4000000d-0000-4000-8000-000000000002'
const S = '5000000d-0000-4000-8000-000000000000'
const LIVE = '2026-12-05T00:00:00.000Z'
const h = (n: number) => new Date(Date.parse(LIVE) + n * 3_600_000).toISOString()
const DESCRIPTION = 'Broken. Acceptance: no raw SQL on the page; the table comes first.'
const EXTRACT = { symptom: 'SQL shows first', action: 'Opened the fix', expected: 'Table first', actual: 'SQL first', eb_primary: 'exp' }

const report = (id: string, over: Record<string, unknown> = {}) => ({
  id, project_id: P, description: DESCRIPTION, summary: 'SECRET SUMMARY', restricted_at: null, created_at: '2026-12-01T00:00:00Z',
  stage1_classification: EXTRACT, eb_primary: 'exp', reporter_feeling: 'not_expected',
  experience: { source: 'stage2', sys1: { choice: 'mis', p_top: 0.9 } }, ...over,
})

beforeEach(() => {
  proofState.outcome = { ok: false, code: 'not_console' }
  role = 'owner'
  db = makeFakeDb({
    reports: [report(R), report(R2, { created_at: '2026-12-02T00:00:00Z', stage1_classification: { ...EXTRACT, eb_primary: 'mis' } })],
    project_settings: [{ project_id: P, acceptance_check_mode: 'off', crawler_base_url: 'https://app.example.com' }],
    qa_stories: [{
      id: S, project_id: P, origin_report_id: R, acceptance_check: true, name: 'Acceptance: x', approval_status: 'approved', enabled: true,
      browser_provider: 'firecrawl_actions', target_url: 'https://app.example.com/fix', last_run_status: 'passed',
      acceptance_criteria: ['no raw SQL on the page'], acceptance_baseline_status: 'failed', acceptance_baseline_at: h(-5), acceptance_baseline_run_id: 'run-0',
    }],
    fix_attempts: [{ id: 'a1', report_id: R, live_at: LIVE }],
    qa_story_runs: [{ story_id: S, status: 'passed', finished_at: h(2) }],
    breakdown_person_labels: [],
  } as never, { autoId: true, uniques: { breakdown_person_labels: ['report_id', 'labeller_id'] } })
})

function app() {
  const a = new HonoCtor()
  a.use('*', async (c, next) => {
    c.set('userId' as never, 'user-a' as never)
    await next()
  })
  acceptance.registerAcceptanceCheckRoutes(a as never)
  labels.registerBreakdownLabelRoutes(a as never)
  return a
}
const send = (method: string, body?: unknown) => ({ method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })

describe('acceptance check routes (D20)', () => {
  it('reads the criteria and the check: failed before the fix, passed since', async () => {
    const res = await app().request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check`)
    expect(res.status).toBe(200)
    const { data } = (await res.json()) as { data: { ready: boolean; criteria: string[]; liveAt: string; check: { state: string } } }
    expect(data.ready).toBe(true)
    expect(data.criteria).toEqual(['no raw SQL on the page', 'the table comes first'])
    expect(data.liveAt).toBe(LIVE)
    expect(data.check.state).toBe('confirmed')
  })

  // r8 walk #22: one checks address (check-address.ts). An empty saved field falls through to the
  // monitor's, as the check itself reads it; with neither, the offer asks for one.
  it('says the site address is set exactly when the check has an address to run against', async () => {
    const set = async () => ((await (await app().request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check`)).json()) as { data: { siteAddressSet: boolean } }).data.siteAddressSet
    expect(await set()).toBe(true)
    const row = db.table('project_settings')[0] as Record<string, unknown>
    row.crawler_base_url = '  '
    row.synthetic_monitor_target_url = 'https://monitor.example.com'
    expect(await set()).toBe(true)
    row.synthetic_monitor_target_url = null
    expect(await set()).toBe(false)
  })

  it('a restricted report shows none of its words', async () => {
    ;(db.table('reports')[0] as Record<string, unknown>).restricted_at = '2026-12-06T00:00:00Z'
    const res = await app().request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check`)
    expect(res.status).toBe(404)
    expect(await res.text()).not.toContain('raw SQL')
  })

  it('a check triage made on its own says it has no approval yet; a person approves it once', async () => {
    const story = db.table('qa_stories')[0] as Record<string, unknown>
    story.acceptance_approved_at = null
    story.acceptance_approved_by = null
    const read = async () => ((await (await app().request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check`)).json()) as { data: { canApprove: boolean; check: { approvedAt: string | null; state: string } } }).data
    expect((await read()).check).toMatchObject({ approvedAt: null, state: 'confirmed' })
    expect((await read()).canApprove).toBe(true)

    role = 'member'
    // Without a person's fresh check the approval is refused and nothing changes (2026-12-11).
    const refused = await app().request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check/approve`, send('POST', {}))
    expect(refused.status).toBe(403)
    expect(story.acceptance_approved_at).toBeNull()
    proofState.outcome = { ok: true, proofId: 'proof-1', method: 'totp' }
    const res = await app().request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check/approve`, send('POST', { personProof: true }))
    expect(res.status).toBe(200)
    expect(story).toMatchObject({ acceptance_approved_by: 'user-a', approval_status: 'approved', enabled: true })
    const at = story.acceptance_approved_at as string
    expect(Number.isFinite(Date.parse(at))).toBe(true)
    // It has a first result already: approving it does not queue another run.
    expect(db.table('qa_story_runs')).toHaveLength(1)
    expect((await read()).check.approvedAt).toBe(at)

    // A second approval changes nothing: the first person and time stand.
    story.acceptance_approved_by = 'user-first'
    expect((await app().request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check/approve`, send('POST', {}))).status).toBe(200)
    expect(story).toMatchObject({ acceptance_approved_by: 'user-first', acceptance_approved_at: at })
  })

  it('approving a check that waits in review turns it on and runs it once now', async () => {
    proofState.outcome = { ok: true, proofId: 'proof-1', method: 'totp' }
    Object.assign(db.table('qa_stories')[0] as Record<string, unknown>, {
      approval_status: 'pending_review', enabled: false, acceptance_baseline_status: null, acceptance_baseline_at: null, acceptance_approved_at: null,
    })
    const res = await app().request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check/approve`, send('POST', {}))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { runId: string | null } }).data.runId).toBeTruthy()
    expect(db.table('qa_stories')[0]).toMatchObject({ approval_status: 'approved', enabled: true, acceptance_approved_by: 'user-a' })
    expect(db.table('qa_story_runs')).toContainEqual(expect.objectContaining({ story_id: S, status: 'pending', triggered_by: 'manual' }))
  })

  it('a check a person approved and someone turned off is turned back on; its approver stands', async () => {
    Object.assign(db.table('qa_stories')[0] as Record<string, unknown>, {
      enabled: false, acceptance_baseline_status: null, acceptance_baseline_at: null, acceptance_approved_by: 'user-first', acceptance_approved_at: h(-9),
    })
    const res = await app().request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check/approve`, send('POST', {}))
    expect(((await res.json()) as { data: { approvedAt: string; runId: string | null } }).data).toMatchObject({ approvedAt: h(-9) })
    expect(db.table('qa_stories')[0]).toMatchObject({ enabled: true, acceptance_approved_by: 'user-first', acceptance_approved_at: h(-9) })
  })

  it('a viewer cannot approve; a report with no check is a 404', async () => {
    ;(db.table('qa_stories')[0] as Record<string, unknown>).acceptance_approved_at = null
    role = 'viewer'
    expect((await app().request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check/approve`, send('POST', {}))).status).toBe(403)
    expect((db.table('qa_stories')[0] as Record<string, unknown>).acceptance_approved_at).toBeNull()
    role = 'owner'
    expect((await app().request(`/v1/admin/projects/${P}/reports/${R2}/acceptance-check/approve`, send('POST', {}))).status).toBe(404)
  })

  it('only an owner or admin changes the triage setting; the read says who can', async () => {
    const canChange = async () => ((await (await app().request(`/v1/admin/projects/${P}/acceptance-checks/settings`)).json()) as { data: { mode: string; canChange: boolean } }).data
    role = 'member'
    expect(await canChange()).toEqual({ ready: true, mode: 'off', canChange: false })
    expect((await app().request(`/v1/admin/projects/${P}/acceptance-checks/settings`, send('PUT', { mode: 'auto' }))).status).toBe(403)
    role = 'admin'
    expect((await canChange()).canChange).toBe(true)
    expect((await app().request(`/v1/admin/projects/${P}/acceptance-checks/settings`, send('PUT', { mode: 'auto' }))).status).toBe(200)
    expect(await canChange()).toEqual({ ready: true, mode: 'auto', canChange: true })
  })

  it('a viewer reads but cannot change the triage setting; a bad mode is refused', async () => {
    role = 'viewer'
    expect((await app().request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check`)).status).toBe(200)
    expect((await app().request(`/v1/admin/projects/${P}/acceptance-checks/settings`, send('PUT', { mode: 'auto' }))).status).toBe(403)
    role = 'owner'
    expect((await app().request(`/v1/admin/projects/${P}/acceptance-checks/settings`, send('PUT', { mode: 'always' }))).status).toBe(400)
    expect((await app().request(`/v1/admin/projects/${P}/acceptance-checks/settings`, send('PUT', { mode: 'review' }))).status).toBe(200)
    expect((db.table('project_settings')[0] as Record<string, unknown>).acceptance_check_mode).toBe('review')
  })
})

describe('blind label routes (ADR 0138)', () => {
  it('serves the split first, with the extract only: no code, summary or answer', async () => {
    const res = await app().request(`/v1/admin/projects/${P}/breakdown-labels/next`)
    expect(res.status).toBe(200)
    const text = await res.text()
    const { data } = JSON.parse(text) as { data: { item: { reportId: string; extract: Record<string, unknown> }; remaining: number; counts: { labelled: number; target: number } } }
    expect(data.item.reportId).toBe(R2)
    expect(data.item.extract).toEqual({ symptom: 'SQL shows first', action: 'Opened the fix', expected: 'Table first', actual: 'SQL first', feeling: 'not_expected' })
    expect(data.remaining).toBe(2)
    expect(data.counts).toMatchObject({ labelled: 0, target: 200 })
    for (const leak of ['SECRET SUMMARY', 'eb_primary', '"exp"', '"mis"', 'sys1', 'Acceptance:']) expect(text).not.toContain(leak)
  })

  it('saves the session user\'s label once, with the queue reason; the next item moves on', async () => {
    const res = await app().request(`/v1/admin/projects/${P}/breakdown-labels`, send('POST', { report_id: R2, code: 'mis', labeller_id: 'someone-else' }))
    expect(res.status).toBe(200)
    expect(db.table('breakdown_person_labels')).toEqual([expect.objectContaining({ report_id: R2, labeller_id: 'user-a', code: 'mis', queue_reason: 'split', project_id: P })])
    expect((await app().request(`/v1/admin/projects/${P}/breakdown-labels`, send('POST', { report_id: R2, code: 'exp' }))).status).toBe(409)
    const next = (await (await app().request(`/v1/admin/projects/${P}/breakdown-labels/next`)).json()) as { data: { item: { reportId: string }; counts: { labelled: number; unverified: number } } }
    expect(next.data.item.reportId).toBe(R)
    // R4-2 (behaviour change): a label sent without the person's passkey check is kept, moves the
    // queue on, and is not counted toward the 200.
    expect(db.table('breakdown_person_labels')[0]).toMatchObject({ evidence: 'console_unverified', proof_id: null })
    expect(next.data.counts).toMatchObject({ labelled: 0, unverified: 1 })
  })

  it('R4-2: a label with the person\'s check counts; the same report labelled unverified first is upgraded', async () => {
    expect((await app().request(`/v1/admin/projects/${P}/breakdown-labels`, send('POST', { report_id: R2, code: 'mis' }))).status).toBe(200)
    proofState.outcome = { ok: true, proofId: 'proof-1', method: 'mfa/webauthn' }
    const res = await app().request(`/v1/admin/projects/${P}/breakdown-labels`, send('POST', { report_id: R2, code: 'exp', personProof: true }))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: Record<string, unknown> }).data).toMatchObject({ saved: true, verified: true, upgraded: true })
    expect(db.table('breakdown_person_labels')).toEqual([expect.objectContaining({ report_id: R2, code: 'exp', evidence: 'person_verified', proof_id: 'proof-1' })])
    const next = (await (await app().request(`/v1/admin/projects/${P}/breakdown-labels/next`)).json()) as { data: { counts: { labelled: number; unverified: number } } }
    expect(next.data.counts).toMatchObject({ labelled: 1, unverified: 0 })
    proofState.outcome = { ok: false, code: 'not_console' }
  })

  it('refuses a code that is not a label, and a report outside the queue', async () => {
    expect((await app().request(`/v1/admin/projects/${P}/breakdown-labels`, send('POST', { report_id: R, code: 'sys1' }))).status).toBe(400)
    ;(db.table('reports')[0] as Record<string, unknown>).experience = { source: 'stage1' }
    expect((await app().request(`/v1/admin/projects/${P}/breakdown-labels`, send('POST', { report_id: R, code: 'exp' }))).status).toBe(404)
  })

  it('puts the grader\'s disagreement first and stores that reason; a grade of another code does not count', async () => {
    // The fake returns whole rows: `graded` and `agreed` stand for the route's JSON-path aliases.
    const grade = (report_id: string, created_at: string, graded: string, agreed: boolean) => ({ id: `${report_id}-${created_at}`, project_id: P, report_id, created_at, graded, agreed, suggested_correction: { breakdown: { graded, agreed } } })
    db.table('classification_evaluations').push(
      grade(R, '2026-12-03T00:00:00Z', 'exp', true),
      grade(R, '2026-12-04T00:00:00Z', 'exp', false),
      // R2's only grade graded a code that is not Stage 2's: it says nothing about Stage 2's answer.
      grade(R2, '2026-12-04T00:00:00Z', 'mis', false),
    )
    const next = (await (await app().request(`/v1/admin/projects/${P}/breakdown-labels/next`)).json()) as { data: { item: { reportId: string } } }
    expect(next.data.item.reportId).toBe(R)
    expect((await app().request(`/v1/admin/projects/${P}/breakdown-labels`, send('POST', { report_id: R, code: 'mis' }))).status).toBe(200)
    expect((await app().request(`/v1/admin/projects/${P}/breakdown-labels`, send('POST', { report_id: R2, code: 'mis' }))).status).toBe(200)
    const reasons = Object.fromEntries(db.table('breakdown_person_labels').map((l) => [l.report_id, l.queue_reason]))
    expect(reasons).toEqual({ [R]: 'grader_disagreed', [R2]: 'split' })
  })

  it('an unread grade fails the label rather than guessing its reason', async () => {
    db = makeFakeDb({ reports: [report(R)], breakdown_person_labels: [] } as never, { failRead: (t) => (t === 'classification_evaluations' ? 'down' : null) })
    expect((await app().request(`/v1/admin/projects/${P}/breakdown-labels`, send('POST', { report_id: R, code: 'mis' }))).status).toBe(500)
    expect(db.table('breakdown_person_labels')).toEqual([])
    expect((await app().request(`/v1/admin/projects/${P}/breakdown-labels/next`)).status).toBe(500)
  })

  it('"Can\'t tell" is saved but not counted toward the 200', async () => {
    await app().request(`/v1/admin/projects/${P}/breakdown-labels`, send('POST', { report_id: R, code: 'cant_tell' }))
    const next = (await (await app().request(`/v1/admin/projects/${P}/breakdown-labels/next`)).json()) as { data: { counts: { labelled: number } } }
    expect(next.data.counts.labelled).toBe(0)
  })
})
