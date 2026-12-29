/**
 * FILE: report-close-stops-work.test.ts
 * PURPOSE: Closing a report stops the work running on it, and closing as
 *          fixed carries its evidence (ADR 0104).
 *
 * Pentest re-test 2026-12-04: a worker lane claimed a fresh report, a person
 * dismissed it, and the agent ran on until "Stop the run" was pressed by hand
 * on Fix progress > Workers. Live walk the same night: eleven reports an
 * agent called already fixed needed eleven page visits to close, and the
 * "It is fixed: close" dialog had nowhere to say how it was fixed.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { closeStopMessage, closesReport, EMPTY_CLOSE_STOP } from '../../supabase/functions/_shared/report-close-runs.ts'
import { latestSaysAlreadyFixed } from '../../supabase/functions/_shared/report-verdict-filter.ts'

const P = '1000000e-0000-4000-8000-000000000001'
const R1 = '2000000e-0000-4000-8000-000000000001'
const R2 = '2000000e-0000-4000-8000-000000000002'
const R3 = '2000000e-0000-4000-8000-000000000003'
const USER = '3000000e-0000-4000-8000-000000000001'
const LANE = '4000000e-0000-4000-8000-000000000001'
const HOST = '5000000e-0000-4000-8000-000000000001'
const CLAIM = '6000000e-0000-4000-8000-000000000001'
const OWN_KEY = '7000000e-0000-4000-8000-000000000001'

let db: FakeDb
let authMethod: 'jwt' | 'apiKey' = 'jwt'
let apiKeyId: string | null = null
let agentAccounts = ''
const audit = vi.fn(async () => {})

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', authMethod)
    if (apiKeyId) c.set('apiKeyId', apiKeyId)
    c.set('projectId', P)
    c.set('isOrgScopedKey', false)
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass, apiKeyAuth: pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: (...args: unknown[]) => audit(...(args as [])) }))
// The vendor stop for a running cloud agent: true for Cursor (it has a run cancel), false for GitHub's agent.
const cancelCloud = vi.fn(async (_db: unknown, input: { kind: string }) => ({ vendorCancelled: input.kind === 'cursor_cloud' }))
vi.mock('../../supabase/functions/_shared/cloud-agent-stop.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  cancelCloudAgentAttempt: (...args: unknown[]) => cancelCloud(...(args as [unknown, { kind: string }])),
}))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = {
    env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://x.supabase.co' : k === 'SUPABASE_SERVICE_ROLE_KEY' ? 'srk' : k === 'MUSHI_AGENT_USER_IDS' ? agentAccounts : undefined) },
  }
  const { registerReportsRoutes } = await import('../../supabase/functions/api/routes/reports.ts')
  app = new Hono()
  registerReportsRoutes(app as never)
})

const FUTURE = new Date(Date.now() + 30 * 60_000).toISOString()
const report = (id: string, status: string) => ({
  id,
  project_id: P,
  source: 'widget',
  lane: 'bug',
  status,
  reporter_token_hash: 'rk1_person',
  description: 'button dead',
  created_at: '2026-12-01T00:00:00Z',
})

beforeEach(() => {
  authMethod = 'jwt'
  apiKeyId = null
  agentAccounts = ''
  audit.mockClear()
  cancelCloud.mockClear()
  db = makeFakeDb({
    projects: [{ id: P, name: 'App', owner_id: USER }],
    reports: [report(R1, 'classified'), report(R2, 'classified'), report(R3, 'fixed')],
    work_hosts: [{ id: HOST, owner_user_id: USER, hostname: 'box', api_key_id: OWN_KEY, revoked_at: null }],
    work_lanes: [{ id: LANE, name: 'app-lane', host_id: HOST, project_id: P, mode: 'fix' }],
    work_claims: [{ id: CLAIM, lane_id: LANE, host_id: HOST, project_id: P, report_id: R1, kind: 'fix', status: 'active', lease_until: FUTURE, claimed_at: new Date().toISOString() }],
    work_queue: [{ id: 'q1', lane_id: LANE, project_id: P, report_id: R2, position: 1 }],
    fix_dispatch_jobs: [{ id: 'j1', project_id: P, report_id: R2, status: 'queued' }],
    report_comments: [],
    report_bulk_mutations: [],
    report_groups: [],
  }, { autoId: true })
  // project_access_role answers as the database function does: the app's owner_id is its owner.
  db.rpc = (fn: string, args?: Record<string, unknown>) => {
    const owner = fn === 'project_access_role' && db.table('projects').some((p) => p.id === args?.p_project_id && p.owner_id === args?.p_user_id)
    const rpcResult = { data: owner ? 'owner' : null, error: null }
    const pending = Promise.resolve(rpcResult) as Promise<typeof rpcResult> & { maybeSingle: () => Promise<typeof rpcResult> }
    pending.maybeSingle = () => Promise.resolve(rpcResult)
    return pending as never
  }
})

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: res.status, json: (await res.json()) as { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message?: string } } }
}

const claim = () => db.table('work_claims').find((c) => c.id === CLAIM)!

describe('two changes of the status at the same moment', () => {
  const changes = () => (audit.mock.calls as unknown[][]).filter((a) => a[3] === 'report.status_changed').map((a) => a[6])
  const row = (id: string) => db.table('reports').find((r) => r.id === id)!

  it('two people close it at once: it counts once, and both notes and the severity are kept', async () => {
    const answers = await Promise.all([
      call('PATCH', `/v1/admin/reports/${R2}`, { status: 'fixed', note: 'first' }),
      call('PATCH', `/v1/admin/reports/${R2}`, { status: 'fixed', note: 'second', severity: 'high' }),
    ])
    expect(answers.map((a) => a.status)).toEqual([200, 200])
    expect(changes()).toEqual([{ from: 'classified', to: 'fixed', via: 'console' }])
    expect(row(R2)).toMatchObject({ status: 'fixed', severity: 'high' })
    expect(db.table('report_comments').map((r) => r.body).sort()).toEqual(['first', 'second'])
  })

  it('two people close it with different reasons: the second hears that nothing of theirs was saved', async () => {
    const answers = await Promise.all([
      call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed', closed_reason: 'wont_fix' }),
      call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed', closed_reason: 'spam', severity: 'high', note: 'second' }),
    ])
    expect(answers.map((a) => a.status)).toEqual([200, 409])
    expect(answers[1]!.json.error).toMatchObject({ code: 'CONFLICT', current_status: 'dismissed' })
    expect(row(R2)).toMatchObject({ status: 'dismissed', closed_reason: 'wont_fix' })
    expect(row(R2).severity).toBeUndefined()
    expect(db.table('report_comments')).toEqual([])
    // Asked again, now that they have seen it: saved.
    expect((await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed', closed_reason: 'spam' })).status).toBe(200)
    expect(row(R2).closed_reason).toBe('spam')
  })

  it('the second also hears it when a "waiting on the owner" would be lost; the same reason twice is fine', async () => {
    const waiting = await Promise.all([
      call('PATCH', `/v1/admin/reports/${R2}`, { status: 'fixing' }),
      call('PATCH', `/v1/admin/reports/${R2}`, { status: 'fixing', waiting_on_owner: { reason: 'needs a key' } }),
    ])
    expect(waiting.map((a) => a.status)).toEqual([200, 409])
    const same = await Promise.all([1, 2].map(() => call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed', closed_reason: 'wont_fix' })))
    expect(same.map((a) => a.status)).toEqual([200, 200])
  })

  it('it was sorted while a person closed it: the close goes through, from the status it really had', async () => {
    const from = db.from.bind(db)
    let sorted = false
    db.from = ((table: string) => {
      const query = from(table) as unknown as { update: (p: Record<string, unknown>) => unknown }
      const update = query.update.bind(query)
      query.update = (p) => {
        if (table === 'reports' && !sorted) {
          sorted = true
          row(R2).status = 'fixing'
        }
        return update(p)
      }
      return query
    }) as never
    expect((await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed', closed_reason: 'wont_fix' })).status).toBe(200)
    expect(changes()).toEqual([{ from: 'fixing', to: 'dismissed', via: 'console' }])
    expect(row(R2)).toMatchObject({ status: 'dismissed', closed_reason: 'wont_fix' })
  })
})

describe('status "verified" is a person saying it works (ADR 0139)', () => {
  it('an API key cannot set it, and nothing else in the call is saved', async () => {
    authMethod = 'apiKey'
    apiKeyId = OWN_KEY
    const res = await call('PATCH', `/v1/admin/reports/${R3}`, { status: 'verified', severity: 'high' })
    expect(res.status).toBe(403)
    expect(res.json.error).toMatchObject({ code: 'PERSON_ONLY', message: expect.stringContaining('A person confirms') })
    expect(db.table('reports').find((r) => r.id === R3)).toMatchObject({ status: 'fixed' })
    expect(db.table('reports').find((r) => r.id === R3)?.severity).toBeUndefined()
  })

  it('an API key still sets the other statuses, and the log says a key did', async () => {
    authMethod = 'apiKey'
    apiKeyId = OWN_KEY
    expect((await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'fixed' })).status).toBe(200)
    expect(audit).toHaveBeenCalledWith(expect.anything(), P, USER, 'report.status_changed', 'report', R2, { from: 'classified', to: 'fixed', via: 'api_key' })
  })

  it('a person in the console sets it, and the log says who', async () => {
    expect((await call('PATCH', `/v1/admin/reports/${R3}`, { status: 'verified' })).status).toBe(200)
    expect(db.table('reports').find((r) => r.id === R3)).toMatchObject({ status: 'verified' })
    expect(audit).toHaveBeenCalledWith(expect.anything(), P, USER, 'report.status_changed', 'report', R3, { from: 'fixed', to: 'verified', via: 'console' })
  })

  it("an AI agent's own account cannot set it, and nothing else in the call is saved", async () => {
    agentAccounts = USER
    const res = await call('PATCH', `/v1/admin/reports/${R3}`, { status: 'verified', severity: 'high' })
    expect(res.status).toBe(403)
    expect(res.json.error).toMatchObject({ code: 'AGENT_ACCOUNT', message: expect.stringContaining('A person confirms') })
    expect(db.table('reports').find((r) => r.id === R3)).toMatchObject({ status: 'fixed' })
    expect(db.table('reports').find((r) => r.id === R3)?.severity).toBeUndefined()
    expect((await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'fixed' })).status).toBe(200)
  })

  it.each([['a person', ''], ["an AI agent's account", USER]])('%s cannot set it on many bugs at once', async (_who, accounts) => {
    agentAccounts = accounts
    const res = await call('POST', '/v1/admin/reports/bulk', { ids: [R3], projectId: P, action: 'set_status', value: 'verified' })
    expect(res.status).toBe(400)
    expect(db.table('reports').find((r) => r.id === R3)).toMatchObject({ status: 'fixed' })
  })

  it("an AI agent's account may undo its own bulk close, which brings back a person's confirmation", async () => {
    db.table('reports').find((r) => r.id === R3)!.status = 'verified'
    agentAccounts = USER
    const closed = await call('POST', '/v1/admin/reports/bulk', { ids: [R3], projectId: P, action: 'set_status', value: 'classified' })
    expect(closed.status).toBe(200)
    expect(db.table('reports').find((r) => r.id === R3)).toMatchObject({ status: 'classified' })
    const mutation = db.table('report_bulk_mutations')[0]!
    expect((await call('POST', `/v1/admin/reports/bulk/${String(mutation.id)}/undo`)).status).toBe(200)
    expect(db.table('reports').find((r) => r.id === R3)).toMatchObject({ status: 'verified' })
  })

  it('setting the status it already has writes no row', async () => {
    expect((await call('PATCH', `/v1/admin/reports/${R3}`, { status: 'resolved' })).status).toBe(200)
    expect(audit).not.toHaveBeenCalledWith(expect.anything(), P, USER, 'report.status_changed', expect.anything(), expect.anything(), expect.anything())
  })
})

describe('closing a report stops its running fix (PATCH)', () => {
  it('dismissing ends the active claim as stopped, audits it and says so', async () => {
    const res = await call('PATCH', `/v1/admin/reports/${R1}`, { status: 'dismissed' })
    expect(res.status).toBe(200)
    expect(claim()).toMatchObject({ status: 'done', outcome: 'stopped' })
    expect(String(claim().detail)).toContain('the report was closed (dismissed)')
    expect(res.json.data?.stopped).toMatchObject({ stoppedRuns: 1, lanes: ['app-lane'] })
    expect(res.json.data?.message).toBe('Stopped the fix that was running on app-lane; the machine ends it within a minute.')
    expect(audit).toHaveBeenCalledWith(expect.anything(), P, USER, 'fix_dispatch.cancelled', 'work_claim', CLAIM, expect.objectContaining({ source: 'report_closed', report_id: R1 }))
  })

  it('closing as fixed takes it out of worker queues and cancels a cloud fix that had not started', async () => {
    const res = await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'fixed' })
    expect(res.status).toBe(200)
    expect(db.table('work_queue')).toEqual([])
    expect(db.table('fix_dispatch_jobs')[0]).toMatchObject({ status: 'cancelled' })
    expect(res.json.data?.stopped).toMatchObject({ unqueued: 1, cancelledDispatches: 1 })
  })

  it('a change that does not close leaves the run alone', async () => {
    const res = await call('PATCH', `/v1/admin/reports/${R1}`, { severity: 'high' })
    expect(res.status).toBe(200)
    expect(claim().status).toBe('active')
    expect(res.json.data?.stopped).toBeNull()
  })

  it("a worker key closing a report its own machine holds keeps its own claim", async () => {
    authMethod = 'apiKey'
    apiKeyId = OWN_KEY
    const res = await call('PATCH', `/v1/admin/reports/${R1}`, { status: 'fixed', note: 'gone on main' })
    expect(res.status).toBe(200)
    expect(claim().status).toBe('active')
  })
})

describe('closing a report stops its running cloud fix', () => {
  const running = (kind: string) => ({
    id: 'j2', project_id: P, report_id: R2, status: 'running', fix_attempt_id: 'a2',
    dispatch_metadata: { cloud_agent: { kind, externalAgentId: 'agent-1', externalRunId: 'run-1' } },
  })

  it('a running Cursor agent: the job is cancelled, the vendor run stopped, and the page says so', async () => {
    db.table('fix_dispatch_jobs').splice(0, 1, running('cursor_cloud'))
    const res = await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed' })
    expect(res.status).toBe(200)
    expect(db.table('fix_dispatch_jobs')[0]).toMatchObject({ status: 'cancelled' })
    expect(String(db.table('fix_dispatch_jobs')[0]!.error)).toContain('the report was closed (dismissed)')
    expect(cancelCloud).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ attemptId: 'a2', projectId: P, kind: 'cursor_cloud', externalAgentId: 'agent-1', externalRunId: 'run-1' }))
    expect(res.json.data?.stopped).toMatchObject({ stoppedCloud: 1, runningCloud: 0 })
    expect(res.json.data?.message).toContain('Stopped the cloud fix that was running.')
  })

  it("GitHub's agent has no stop: the job is cancelled and the page says the run may still finish", async () => {
    db.table('fix_dispatch_jobs').splice(0, 1, running('github_cloud_agent'))
    const res = await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'fixed' })
    expect(db.table('fix_dispatch_jobs')[0]).toMatchObject({ status: 'cancelled' })
    expect(res.json.data?.stopped).toMatchObject({ stoppedCloud: 0, runningCloud: 1 })
    expect(res.json.data?.message).toContain('may still finish its run')
  })

  it('the bulk close stops it too and counts it in its result line', async () => {
    db.table('fix_dispatch_jobs').splice(0, 1, running('cursor_cloud'))
    const res = await call('POST', '/v1/admin/reports/bulk', { ids: [R2], action: 'dismiss', reason: 'false_alarm' })
    expect(res.status).toBe(200)
    expect(cancelCloud).toHaveBeenCalledTimes(1)
    expect(res.json.data?.message).toContain('Stopped a cloud fix.')
  })
})

describe('"How was it fixed?" on the close (PATCH fixed_how)', () => {
  it('keeps the answer as a team note with the close, written by the team', async () => {
    const res = await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'fixed', fixed_how: 'commit 9af682825 (#1346)' })
    expect(res.status).toBe(200)
    expect(db.table('reports').find((r) => r.id === R2)).toMatchObject({ status: 'fixed' })
    const notes = db.table('report_comments')
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ report_id: R2, body: 'How it was fixed: commit 9af682825 (#1346)', visible_to_reporter: false, author_name: 'Team' })
  })

  it('refuses it on any other status', async () => {
    const res = await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed', fixed_how: 'x' })
    expect(res.status).toBe(400)
    expect(db.table('reports').find((r) => r.id === R2)?.status).toBe('classified')
  })
})

describe('bulk "Close as fixed" with one note (POST /bulk close_fixed)', () => {
  it('closes the open ones, skips the closed one, keeps the note on each and stops their work', async () => {
    const res = await call('POST', '/v1/admin/reports/bulk', { ids: [R1, R2, R3, '2000000e-0000-4000-8000-0000000000ff'], action: 'close_fixed', note: 'fixed in #1479' })
    expect(res.status).toBe(200)
    const d = res.json.data!
    expect(d.closed).toBe(2)
    expect(d.skipped).toEqual([{ id: R3, reason: 'Already closed (fixed).' }])
    expect(d.failed).toEqual([{ id: '2000000e-0000-4000-8000-0000000000ff', reason: 'Not found, or not in your apps.' }])
    expect(String(d.message)).toContain('Closed 2 as fixed.')
    expect(String(d.message)).toContain('Skipped 1: already closed.')
    expect(String(d.message)).toContain('Stopped the fix running on app-lane.')
    for (const id of [R1, R2]) {
      const row = db.table('reports').find((r) => r.id === id)!
      expect(row.status).toBe('fixed')
      expect(typeof row.fixed_at).toBe('string')
    }
    expect(db.table('report_comments').map((n) => [n.report_id, n.body])).toEqual([
      [R1, 'How it was fixed: fixed in #1479'],
      [R2, 'How it was fixed: fixed in #1479'],
    ])
    expect(claim()).toMatchObject({ status: 'done', outcome: 'stopped' })
    // Undo works: the table's action check knows set_status.
    expect(db.table('report_bulk_mutations')[0]).toMatchObject({ action: 'set_status' })
  })

  it('undo puts the status back and clears fixed_at', async () => {
    const res = await call('POST', '/v1/admin/reports/bulk', { ids: [R2], action: 'close_fixed' })
    const mutationId = res.json.data?.mutation_id as string
    expect(typeof mutationId).toBe('string')
    db.table('report_bulk_mutations')[0]!.expires_at = new Date(Date.now() + 600_000).toISOString()
    const undo = await call('POST', `/v1/admin/reports/bulk/${mutationId}/undo`)
    expect(undo.status).toBe(200)
    expect(db.table('reports').find((r) => r.id === R2)).toMatchObject({ status: 'classified', fixed_at: null })
  })

  it('a bulk dismiss stops the run too', async () => {
    const res = await call('POST', '/v1/admin/reports/bulk', { ids: [R1], action: 'dismiss', reason: 'false_alarm' })
    expect(res.status).toBe(200)
    expect(claim().outcome).toBe('stopped')
  })
})

// Live walk 2026-12-05: the close picker had no place to say why, so a second
// step (a separate team note) was needed after every close.
describe('"Anything to add?" on a dismiss (PATCH closed_note, bulk note)', () => {
  it('PATCH keeps it as a team note with the close', async () => {
    const res = await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed', closed_reason: 'wont_fix', closed_note: 'covered by the redesign' })
    expect(res.status).toBe(200)
    expect(db.table('reports').find((r) => r.id === R2)).toMatchObject({ status: 'dismissed', closed_reason: 'wont_fix' })
    expect(db.table('report_comments').map((n) => [n.report_id, n.body, n.visible_to_reporter])).toEqual([
      [R2, 'Why it was closed: covered by the redesign', false],
    ])
    expect(res.json.data?.note_saved).toBe(true)
  })

  it('PATCH refuses it on a change that does not dismiss', async () => {
    const res = await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'fixing', closed_note: 'x' })
    expect(res.status).toBe(400)
    expect(db.table('reports').find((r) => r.id === R2)?.status).toBe('classified')
    expect(db.table('report_comments')).toEqual([])
  })

  it('a bulk dismiss keeps the one note on each report it closed', async () => {
    const res = await call('POST', '/v1/admin/reports/bulk', { ids: [R1, R2], action: 'dismiss', reason: 'wont_fix', note: 'out of scope this year' })
    expect(res.status).toBe(200)
    expect(db.table('report_comments').map((n) => [n.report_id, n.body])).toEqual([
      [R1, 'Why it was closed: out of scope this year'],
      [R2, 'Why it was closed: out of scope this year'],
    ])
    expect(db.table('report_bulk_mutations')[0]?.payload).toMatchObject({ note: 'out of scope this year' })
  })

  it('a bulk status change to dismissed keeps it too, and a non-closing change ignores it', async () => {
    await call('POST', '/v1/admin/reports/bulk', { ids: [R1], action: 'set_status', value: 'dismissed', note: 'dupe of the login bug' })
    expect(db.table('report_comments').map((n) => n.body)).toEqual(['Why it was closed: dupe of the login bug'])
    await call('POST', '/v1/admin/reports/bulk', { ids: [R2], action: 'set_severity', value: 'high', note: 'ignored' })
    expect(db.table('report_comments')).toHaveLength(1)
  })
})

// Triage 2026-12-05: "Same as another report" said "group it first" and the
// console had no way to group a report, so an obvious duplicate stayed open.
describe('"Same as which report?" (PATCH duplicate_of)', () => {
  const OTHER_APP_REPORT = '2000000e-0000-4000-8000-000000000009'
  const row = (id: string) => db.table('reports').find((r) => r.id === id)!

  it('groups an ungrouped report under the other one and closes it as a duplicate', async () => {
    const res = await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed', closed_reason: 'duplicate', duplicate_of: R1 })
    expect(res.status).toBe(200)
    const groups = db.table('report_groups')
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ project_id: P, canonical_report_id: R1, report_count: 2 })
    expect(row(R1).report_group_id).toBe(groups[0]!.id)
    expect(row(R2)).toMatchObject({ report_group_id: groups[0]!.id, status: 'dismissed', closed_reason: 'duplicate' })
  })

  it("joins the other report's group, and the group keeps its leader", async () => {
    db.table('report_groups').push({ id: 'g1', project_id: P, canonical_report_id: R3, report_count: 2 })
    row(R1).report_group_id = 'g1'
    row(R3).report_group_id = 'g1'
    const res = await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed', closed_reason: 'duplicate', duplicate_of: R1 })
    expect(res.status).toBe(200)
    expect(db.table('report_groups')).toHaveLength(1)
    expect(db.table('report_groups')[0]).toMatchObject({ canonical_report_id: R3, report_count: 3 })
    expect(row(R2)).toMatchObject({ report_group_id: 'g1', status: 'dismissed' })
  })

  it('refuses the report itself, a report in another app and a non-id, and changes nothing', async () => {
    db.table('reports').push({ ...report(OTHER_APP_REPORT, 'classified'), project_id: '1000000e-0000-4000-8000-000000000099' })
    for (const [target, status] of [[R2, 400], [OTHER_APP_REPORT, 404], ['13265c4d', 400]] as const) {
      const res = await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed', closed_reason: 'duplicate', duplicate_of: target })
      expect(res.status).toBe(status)
    }
    expect(row(R2)).toMatchObject({ status: 'classified' })
    expect(row(R2).report_group_id ?? null).toBeNull()
    expect(db.table('report_groups')).toEqual([])
  })

  it('without it, an ungrouped report still cannot close as a duplicate', async () => {
    const res = await call('PATCH', `/v1/admin/reports/${R2}`, { status: 'dismissed', closed_reason: 'duplicate' })
    expect(res.status).toBe(400)
    expect(row(R2).status).toBe('classified')
  })
})

describe('reads that must not fail open', () => {
  it('verdict=already_fixed with no match lists nothing, never the whole list', async () => {
    const res = await call('GET', '/v1/admin/reports?verdict=already_fixed')
    expect(res.status).toBe(200)
    expect(res.json.data?.reports).toEqual([])
  })

  it('verdict=already_fixed lists the report whose latest attempt says so', async () => {
    db.table('fix_attempts').push({ id: 'a1', report_id: R1, project_id: P, status: 'failed', failure_category: 'already_fixed', created_at: '2026-12-04T01:00:00Z' })
    const res = await call('GET', '/v1/admin/reports?verdict=already_fixed')
    expect(((res.json.data?.reports ?? []) as Array<{ id: string }>).map((r) => r.id)).toEqual([R1])
  })

  it('an unknown verdict value is a 400', async () => {
    expect((await call('GET', '/v1/admin/reports?verdict=nope')).status).toBe(400)
  })

  it("check-commit on a report in an app the caller cannot reach is a 404 and reads nothing", async () => {
    db.table('reports').push({ ...report('2000000e-0000-4000-8000-0000000000aa', 'classified'), project_id: 'other-project' })
    const tables: string[] = []
    const from = db.from.bind(db)
    db.from = ((name: string) => {
      tables.push(name)
      return from(name)
    }) as typeof db.from
    const res = await call('POST', '/v1/admin/reports/2000000e-0000-4000-8000-0000000000aa/check-commit')
    expect(res.status).toBe(404)
    // The verdict and the repositories are never read for a report the caller cannot reach.
    expect(tables).not.toContain('fix_attempts')
    expect(tables).not.toContain('project_repos')
  })
})

describe('the pure parts', () => {
  it('closesReport: an open report moving to a closed status', () => {
    expect(closesReport('classified', 'dismissed')).toBe(true)
    expect(closesReport('fixing', 'fixed')).toBe(true)
    expect(closesReport('fixed', 'dismissed')).toBe(false)
    expect(closesReport('classified', 'fixing')).toBe(false)
  })

  it('closeStopMessage says nothing when nothing ran', () => {
    expect(closeStopMessage(EMPTY_CLOSE_STOP)).toBeNull()
    // Closing now stops a running cloud fix; only a vendor with no stop is left running (ADR 0104 amended).
    expect(closeStopMessage({ ...EMPTY_CLOSE_STOP, runningCloud: 1 })).toBe('A cloud agent may still finish its run, because its service has no stop. Close any PR it opens.')
    expect(closeStopMessage({ ...EMPTY_CLOSE_STOP, stoppedCloud: 1 })).toBe('Stopped the cloud fix that was running.')
  })

  it('latestSaysAlreadyFixed reads the newest attempt only', () => {
    const verdict = { report_id: 'r', status: 'failed', failure_category: 'already_fixed', created_at: '2026-12-04T01:00:00Z' }
    const later = { report_id: 'r', status: 'completed', failure_category: null, created_at: '2026-12-04T02:00:00Z', pr_url: 'https://github.com/o/r/pull/1', pr_state: 'open' }
    expect(latestSaysAlreadyFixed([verdict])).toBe(true)
    expect(latestSaysAlreadyFixed([verdict, later])).toBe(false)
    expect(latestSaysAlreadyFixed([])).toBe(false)
  })
})
