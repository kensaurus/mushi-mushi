/**
 * A Linear issue that is completed marks its bug report fixed; one that is
 * canceled does not. Sent signed to the real webhook handler, with the real
 * close path behind it, because this receiver used to log "Resolved Mushi
 * report" while the report's status never changed.
 */
import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const REPORT = '2000000b-0000-4000-8000-000000000000'
const SECRET = 'fake-signing-secret'

const h = vi.hoisted(() => {
  const state = { db: null as unknown, served: [] as Array<(req: Request) => Promise<Response>> }
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined }, serve: (fn: (req: Request) => Promise<Response>) => { state.served.push(fn) } }
  const client = new Proxy({}, { get: (_t, key) => { const v = (state.db as Record<PropertyKey, unknown>)[key]; return typeof v === 'function' ? v.bind(state.db) : v } })
  return { state, client, notify: vi.fn(async () => {}), resolveIssue: vi.fn(async () => {}), stopWork: vi.fn(async () => ({ byReport: new Map(), stopped: [] })) }
})
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => h.client }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.client }))
vi.mock('../../supabase/functions/_shared/plugins.ts', async (original) => ({ ...(await original<object>()), dispatchPluginEvent: vi.fn(async () => {}), dispatchPluginEventDetached: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/integrations.ts', async (original) => ({ ...(await original<object>()), resolveExternalIssue: h.resolveIssue }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', async (original) => ({ ...(await original<object>()), notifyReportStatusTransition: h.notify }))
vi.mock('../../supabase/functions/_shared/report-close-runs.ts', async (original) => ({ ...(await original<object>()), stopWorkOnClose: h.stopWork }))
vi.mock('../../supabase/functions/_shared/slack.ts', async (original) => ({ ...(await original<object>()), markReportCardClosed: vi.fn(async () => {}) }))

await import('../../supabase/functions/webhooks-linear/index.ts')
const linear = h.state.served.pop()!
const dispatchPluginEvent = vi.mocked((await import('../../supabase/functions/_shared/plugins.ts')).dispatchPluginEvent)

let db: FakeDb
let sender = 0
const report = (): Row => db.tables.reports![0]!
const link = (): Row => db.tables.report_external_issues![0]!
const notes = () => (db.tables.report_comments ?? []).map((c) => c.body)

/** An issue update as Linear sends it: the new state in `data`, what it was before in `updatedFrom`. */
const moved = (type: string, name: string, over: Row = {}) => ({
  action: 'update',
  type: 'Issue',
  organizationId: 'org-1',
  createdAt: '2026-12-20T10:00:00.000Z',
  data: { identifier: 'ENG-5', state: { type, name } },
  updatedFrom: { stateId: 'state-before' },
  ...over,
})

async function send(payload: unknown, event = 'Issue') {
  const body = JSON.stringify(payload)
  const n = ++sender
  return linear(new Request('https://api.test/webhooks-linear', {
    method: 'POST',
    headers: {
      'linear-event': event, 'linear-delivery': `delivery-${n}`, 'cf-connecting-ip': `203.0.113.${n}`,
      'linear-signature': createHmac('sha256', SECRET).update(body).digest('hex'),
    },
    body,
  }))
}

let logged: string[]
beforeEach(() => {
  h.notify.mockClear()
  dispatchPluginEvent.mockClear()
  h.resolveIssue.mockClear()
  h.stopWork.mockClear()
  logged = []
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')) })
  h.state.db = db = makeFakeDb({
    webhook_audit_log: [],
    projects: [{ id: PROJECT, owner_id: 'owner-1' }],
    project_settings: [{ project_id: PROJECT, linear_webhook_secret_ref: SECRET, linear_organization_id: 'org-1' }],
    reports: [{ id: REPORT, project_id: PROJECT, status: 'fixing', reporter_token_hash: 'hash', reopened_at: null, fixed_at: null, closed_reason: null, reporter_kind: 'person', source: 'widget', custom_metadata: null }],
    report_external_issues: [{ id: 'link-1', report_id: REPORT, project_id: PROJECT, system: 'linear', external_id: 'ENG-5', resolved_at: null }],
    report_comments: [],
  }, { autoId: true })
})

describe('a Linear issue that moves', () => {
  it('completed: the report is fixed, its reporter is told, running work stops, and a team note names the issue', async () => {
    expect((await send(moved('completed', 'Done'))).status).toBe(200)
    expect(report().status).toBe('fixed')
    expect(report().fixed_at).toEqual(expect.any(String))
    expect(notes()).toEqual(['Linear issue ENG-5 moved to "Done".'])
    expect(h.notify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ reportId: REPORT, newStatus: 'fixed' }))
    expect(h.stopWork).toHaveBeenCalledTimes(1)
    expect(logged.join('\n')).toMatch(/marked fixed/i)
  })

  it('completed: its own link is closed first, so the issue is not moved again in Linear', async () => {
    let linkWhenClosing: unknown
    h.resolveIssue.mockImplementationOnce(async () => { linkWhenClosing = link().resolved_at })
    await send(moved('completed', 'Shipped'))
    expect(report().status).toBe('fixed')
    expect(linkWhenClosing).toEqual(expect.any(String))
    expect(h.resolveIssue).toHaveBeenCalledExactlyOnceWith(REPORT, PROJECT, expect.anything(), { endedInLinear: true })
  })

  it('completed: every report linked to the issue is fixed, however many there are', async () => {
    const more = Array.from({ length: 220 }, (_, i) => `3000000c-0000-4000-8000-${String(i).padStart(12, '0')}`)
    db.tables.reports!.push(...more.map((id) => ({ ...report(), id })))
    db.tables.report_external_issues!.push(...more.map((id, i) => ({ ...link(), id: `link-2${String(i).padStart(3, '0')}`, report_id: id })))
    await send(moved('completed', 'Done'))
    expect(db.tables.reports!.filter((r) => r.status !== 'fixed')).toEqual([])
  })

  it.each([['canceled', 'Canceled'], ['duplicate', 'Duplicate']])('%s: only a team note, the report stays open', async (type, name) => {
    await send(moved(type, name))
    expect(report().status).toBe('fixing')
    expect(notes()).toEqual([`Linear issue ENG-5 moved to "${name}". That does not say the bug was fixed, so this report is not closed here.`])
    expect(h.notify).not.toHaveBeenCalled()
    expect(logged.join('\n')).not.toMatch(/fixed|resolved/i)
  })

  it.each(['fixed', 'verified', 'dismissed', 'resolved'])('a report that is already %s stays as it is', async (status) => {
    report().status = status
    await send(moved('completed', 'Done'))
    await send(moved('canceled', 'Canceled'))
    expect(report().status).toBe(status)
    expect(notes()).toEqual([])
    expect(logged.join('\n')).not.toMatch(/marked fixed/i)
  })

  it('a report reopened after the move is not closed by the old message', async () => {
    Object.assign(report(), { status: 'reopened', reopened_at: '2026-12-21T09:00:00+00:00' })
    await send(moved('completed', 'Done'))
    expect(report().status).toBe('reopened')
    expect(notes()).toEqual([])
  })

  it.each([undefined, 'yesterday'])('a move without a time it can read (%s) never closes a reopened report', async (createdAt) => {
    Object.assign(report(), { status: 'reopened', reopened_at: '2026-12-19T09:00:00+00:00' })
    await send(moved('completed', 'Done', { createdAt }))
    expect(report().status).toBe('reopened')
  })

  it('claims nothing when someone else closed the report in the same moment', async () => {
    const from = db.from.bind(db)
    // The link is stamped after the report was read and before it is closed.
    db.from = ((table: string) => { if (table === 'report_external_issues' && reads++ === 1) report().status = 'fixed'; return from(table) }) as never
    let reads = 0
    await send(moved('completed', 'Done'))
    expect(report().status).toBe('fixed')
    expect(notes()).toEqual([])
    expect(h.stopWork).not.toHaveBeenCalled()
    expect(logged.join('\n')).not.toMatch(/marked fixed/i)
  })

  it('a reopened report is closed when its issue is completed again', async () => {
    Object.assign(report(), { status: 'reopened', reopened_at: '2026-12-19T09:00:00+00:00' })
    link().resolved_at = '2026-12-18T09:00:00+00:00'
    await send(moved('completed', 'Done'))
    expect(report().status).toBe('fixed')
  })

  it.each([
    ['an edit of a completed issue', moved('completed', 'Done', { updatedFrom: { title: 'Old title' } })],
    ['a move that is not an end', moved('started', 'In Progress')],
    ['an issue that is not linked', moved('completed', 'Done', { data: { identifier: 'ENG-6', state: { type: 'completed', name: 'Done' } } })],
  ])('%s changes nothing', async (_case, payload) => {
    await send(payload)
    expect(report().status).toBe('fixing')
    expect(notes()).toEqual([])
  })

  it('a link of another project with the same issue key is left alone', async () => {
    link().project_id = '3000000c-0000-4000-8000-000000000000'
    await send(moved('completed', 'Done'))
    expect(report().status).toBe('fixing')
  })

  it('does not say the report is fixed when it could not be saved', async () => {
    h.state.db = db = Object.assign(makeFakeDb({ ...db.tables }, { autoId: true, failWrite: (table, op) => (table === 'reports' && op === 'update' ? 'no disk' : null) }))
    expect((await send(moved('completed', 'Done'))).status).toBe(500)
    expect(report().status).toBe('fixing')
    expect(notes()).toEqual([])
    expect(logged.join('\n')).not.toMatch(/marked fixed/i)
    expect(logged.join('\n')).toContain('no disk')
  })
})

describe('a delivery that could not be handled', () => {
  const REVOKED = { action: 'revoked', type: 'OAuthApp', organizationId: 'org-1' }
  const OTHER = '3000000c-0000-4000-8000-000000000000'
  const OTHER_REPORT = '4000000d-0000-4000-8000-000000000000'
  /** A second app of the same workspace, linked to the same issue. */
  const twoApps = () => {
    db.tables.projects!.push({ id: OTHER, owner_id: 'owner-1' })
    db.tables.project_settings!.push({ project_id: OTHER, linear_webhook_secret_ref: SECRET, linear_organization_id: 'org-1' })
    db.tables.reports!.push({ ...report(), id: OTHER_REPORT, project_id: OTHER })
    db.tables.report_external_issues!.push({ ...link(), id: 'link-2', report_id: OTHER_REPORT, project_id: OTHER })
  }

  it('one app fails: the other is still handled, and the retry finishes the rest without a second note or event', async () => {
    twoApps()
    let notesFail = true
    db.options.failWrite = (table) => (table === 'report_comments' && notesFail && notes().length === 1 ? 'connection lost' : null)
    expect((await send(moved('canceled', 'Canceled'))).status).toBe(500)
    expect(notes()).toHaveLength(1)
    expect(dispatchPluginEvent).not.toHaveBeenCalled()
    notesFail = false
    expect((await send(moved('canceled', 'Canceled'))).status).toBe(200)
    expect(db.tables.report_comments!.map((c) => c.report_id)).toEqual([REPORT, OTHER_REPORT])
    expect(dispatchPluginEvent).toHaveBeenCalledTimes(2)
  })

  it('canceled again later is a second note', async () => {
    await send(moved('canceled', 'Canceled'))
    await send(moved('canceled', 'Canceled', { createdAt: '2099-01-01T00:00:00.000Z' }))
    expect(notes()).toHaveLength(2)
  })

  it('the connected apps cannot be read: 503, not "no app matched"', async () => {
    db.options.failRead = (table) => (table === 'project_settings' ? 'connection lost' : null)
    expect((await send(moved('completed', 'Done'))).status).toBe(503)
  })

  it('the signing secret cannot be read: 503, not "wrong signature"', async () => {
    db.tables.project_settings![0]!.linear_webhook_secret_ref = 'vault://some-secret'
    db.options.rpcError = (fn) => (fn === 'vault_get_secret' ? { code: 'XX000', message: 'connection lost' } : null)
    expect((await send(moved('completed', 'Done'))).status).toBe(503)
  })

  it('one app has a secret that cannot be read: 503 also when another app matched, and the plugins are told once, at the end', async () => {
    twoApps()
    db.tables.project_settings![1]!.linear_webhook_secret_ref = 'vault://some-secret'
    let vaultFails = true
    db.options.rpcError = (fn) => (fn === 'vault_get_secret' && vaultFails ? { code: 'XX000', message: 'connection lost' } : null)
    db.options.rpc = (fn) => (fn === 'vault_get_secret' ? SECRET : null)
    expect((await send(moved('completed', 'Done'))).status).toBe(503)
    expect(dispatchPluginEvent).not.toHaveBeenCalled()
    vaultFails = false
    expect((await send(moved('completed', 'Done'))).status).toBe(200)
    expect(db.tables.reports!.map((r) => r.status)).toEqual(['fixed', 'fixed'])
    expect(db.tables.report_comments!.map((c) => c.report_id)).toEqual([REPORT, OTHER_REPORT])
    expect(dispatchPluginEvent.mock.calls.map((c) => c[1])).toEqual([PROJECT, OTHER])
  })

  it('Linear access was removed but could not be cleared here: 500', async () => {
    db.options.failWrite = (table) => (table === 'project_settings' ? 'connection lost' : null)
    expect((await send(REVOKED, 'OAuthApp')).status).toBe(500)
  })

  it('Linear access was removed: the sign-in is cleared, a pasted API key stays, and a secret left in Vault is only logged', async () => {
    Object.assign(db.tables.project_settings![0]!, { linear_access_token_ref: 'vault://fake-access', linear_refresh_token_ref: 'vault://fake-refresh', linear_api_key_ref: 'vault://fake-key', linear_team_id: 'team-1' })
    db.options.rpcError = (fn) => (fn === 'vault_delete_secret' ? { code: 'XX000', message: 'connection lost' } : null)
    expect((await send(REVOKED, 'OAuthApp')).status).toBe(200)
    expect(db.tables.project_settings![0]).toMatchObject({ linear_access_token_ref: null, linear_refresh_token_ref: null, linear_webhook_secret_ref: null, linear_api_key_ref: 'vault://fake-key', linear_team_id: 'team-1' })
    expect(logged.join('\n')).toContain('linear_revoke_cleanup_failed')
  })
})

it('an issue linked by its id, as the Linear agent stores it, closes its report too', async () => {
  link().external_id = '5000000e-0000-4000-8000-000000000000'
  await send(moved('completed', 'Done', { data: { id: link().external_id, identifier: 'ENG-5', state: { type: 'completed', name: 'Done' } } }))
  expect(report().status).toBe('fixed')
})
