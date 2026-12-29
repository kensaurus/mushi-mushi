/**
 * PATCH /v1/sync/reports/:id (mushi reports resolve / dismiss / reopen, and the
 * MCP tool reopen_report): a changed status sets off what the same change in
 * the console does, once. The route and the shared side effects are the real
 * ones; the calls that leave Mushi Mushi are recorded.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const R = '2000000b-0000-4000-8000-000000000000'
const KEY = '3000000c-0000-4000-8000-000000000000'
const CLAIM = '4000000d-0000-4000-8000-000000000000'
const REPORTER = 'rk1_person'

const out = vi.hoisted(() => {
  const ok = () => vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ failed: [] }))
  return { tracker: ok(), sentryResolve: ok(), sentryReopen: ok(), sentryArchive: ok(), plugins: ok(), card: ok(), points: ok(), cancelCloud: vi.fn(async (..._args: unknown[]) => ({ vendorCancelled: true })), logged: vi.fn() }
})
let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const log = { info: () => {}, warn: out.logged, error: out.logged, debug: () => {}, audit: () => {}, child: () => log }
  return { log }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    c.set('apiKeyId', KEY)
    await next()
  }
  return { apiKeyAuth: pass, adminOrApiKey: () => pass, requireApiKeyScope: () => async (_c: unknown, next: () => Promise<void>) => next() }
})
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: out.tracker }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveLinkedSentryIssues: out.sentryResolve,
  reopenSentryLinks: out.sentryReopen,
  archiveLinkedSentryIssues: out.sentryArchive,
}))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: out.plugins }))
vi.mock('../../supabase/functions/_shared/slack.ts', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), markReportCardClosed: out.card }))
vi.mock('../../supabase/functions/_shared/reputation.ts', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), awardReportPointsOnce: out.points }))
vi.mock('../../supabase/functions/_shared/cloud-agent-stop.ts', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), cancelCloudAgentAttempt: out.cancelCloud }))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerSyncRoutes } = await import('../../supabase/functions/api/routes/sync.ts')
  app = new Hono()
  registerSyncRoutes(app as never)
})

beforeEach(() => {
  for (const f of Object.values(out)) f.mockClear()
  db = makeFakeDb(
    {
      projects: [{ id: P, name: 'App' }],
      project_settings: [{ project_id: P, reporter_updates_mode: 'auto', reporter_notifications_enabled: true }],
      reports: [{ id: R, project_id: P, status: 'classified', severity: 'low', source: 'widget', reporter_token_hash: REPORTER, custom_metadata: null }],
      audit_logs: [],
      work_queue: [],
      work_claims: [],
      work_lanes: [{ id: 'lane-1', name: 'app-lane' }],
      work_hosts: [{ id: 'host-other', api_key_id: 'another-key' }, { id: 'host-own', api_key_id: KEY }],
      fix_dispatch_jobs: [],
      skill_pipeline_runs: [],
      skill_pipeline_step_runs: [],
    },
    { autoId: true, uniques: { notification_deliveries: ['report_id', 'notification_type', 'channel', 'dedupe_key'] } },
  )
})

const report = (): Row => db.table('reports')[0]!
const patch = async (body: unknown) => {
  const res = await app.request(`/v1/sync/reports/${R}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as { ok: boolean; data: Row; error?: { code: string } } }
}
const settled = () => new Promise((r) => setTimeout(r, 30))
const notices = () => db.table('reporter_notifications').map((n) => [n.notification_type, n.status])

describe('a report marked fixed from the CLI or MCP', () => {
  it.each(['resolved', 'fixed'])('closes its linked issues in the tracker and in Sentry, by an API key (%s)', async (status) => {
    expect((await patch({ status })).json.data).toMatchObject({ id: R, status: 'fixed' })
    await settled()
    expect(out.tracker.mock.calls).toEqual([[R, P, db, { endedInLinear: false }]])
    expect(out.sentryResolve.mock.calls).toEqual([[db, expect.objectContaining({ reportId: R, note: 'marked fixed in Mushi Mushi by an API key.' })]])
  })

  it('tells the plugins and closes the Slack card', async () => {
    await patch({ status: 'fixed' })
    await settled()
    expect(out.plugins.mock.calls).toEqual([[db, P, 'report.status_changed', { report: { id: R, status: 'fixed' }, previousStatus: 'classified', actor: { kind: 'api_key', id: KEY } }]])
    expect(out.card.mock.calls).toEqual([[db, { reportId: R, projectId: P, status: 'fixed' }]])
  })

  it('ends its open handoff pipeline', async () => {
    db.table('skill_pipeline_runs').push({ id: 'run-1', report_id: R, project_id: P, mode: 'handoff', status: 'running' }, { id: 'run-2', report_id: R, project_id: P, mode: 'cloud', status: 'running' })
    await patch({ status: 'fixed' })
    await settled()
    expect(db.table('skill_pipeline_runs').map((r) => r.status)).toEqual(['aborted', 'running'])
  })

  it('tells its reporter once and gives the points once', async () => {
    await patch({ status: 'fixed' })
    await patch({ status: 'resolved' })
    await settled()
    expect(notices()).toEqual([['fixed', 'sent']])
    expect(out.points.mock.calls.map((c) => c[3])).toEqual(['fixed'])
  })

  it('records when it was fixed and that a key did it', async () => {
    Object.assign(report(), { closed_reason: 'not_reproducible' })
    await patch({ status: 'fixed' })
    expect(report()).toMatchObject({ status: 'fixed', fixed_at: expect.any(String), closed_reason: null })
    expect(db.table('audit_logs')).toEqual([expect.objectContaining({ project_id: P, actor_id: KEY, actor_type: 'api_key', action: 'report.status_changed', resource_id: R, metadata: { from: 'classified', to: 'fixed', via: 'api_key' } })])
  })
})

describe('a report dismissed from the CLI or MCP', () => {
  it('follows the rule for shared issues, says an agent closed it and tells its reporter', async () => {
    Object.assign(report(), { closed_reason: 'spam' }) // left over from an earlier close
    await patch({ status: 'dismissed' })
    await settled()
    expect(out.tracker.mock.calls).toEqual([[R, P, db, { dismissed: true }]])
    expect(out.sentryResolve).not.toHaveBeenCalled()
    expect(report()).toMatchObject({ status: 'dismissed', closed_via: 'agent', closed_reason: null, custom_metadata: { close_notice: expect.any(Object) } })
    expect(notices()).toEqual([['dismissed', 'sent']])
    expect(out.points.mock.calls.map((c) => c[3])).toEqual(['dismissed'])
  })
})

describe('a report reopened from the CLI or MCP', () => {
  it.each(['fixed', 'dismissed', 'verified'])('after it was %s: opens Sentry again and tells its reporter', async (status) => {
    Object.assign(report(), { status, fixed_at: '2026-12-01T00:00:00Z', closed_reason: 'wont_fix' })
    await patch({ status: 'reopened', note: 'still broken' })
    await settled()
    expect(out.sentryReopen.mock.calls).toEqual([[db, P, R]])
    expect(report()).toMatchObject({ status: 'reopened', reopened_at: expect.any(String), fixed_at: null, closed_reason: null })
    expect(notices()).toEqual([['reopened', 'sent']])
    expect(out.tracker).not.toHaveBeenCalled()
  })

  it('the notice waits in the Outbox where a project uses it', async () => {
    db.table('project_settings')[0]!.reporter_updates_mode = 'review'
    report().status = 'fixed'
    await patch({ status: 'reopened' })
    await settled()
    expect(notices()).toEqual([['reopened', 'held']])
  })

  it('tells nobody when the report was not closed', async () => {
    await patch({ status: 'reopened' })
    await settled()
    expect(notices()).toEqual([])
    expect(out.sentryReopen).not.toHaveBeenCalled()
  })
})

// 2026-12-30: neither stamped anything the 30-day expiry reads, so its next run closed the report again.
describe('a dismissed report taken back without "reopened"', () => {
  const viaTransition = async (status: string) => {
    const { applyReportStatusTransition } = await import('../../supabase/functions/_shared/report-transition.ts')
    await applyReportStatusTransition(db as never, { reportId: R, requestedStatus: status, actor: { kind: 'slack', id: 'U1' } })
  }
  it.each([['the CLI or MCP', (s: string) => patch({ status: s })], ['the shared transition', viaTransition]] as const)('counts as progress, not as a reopen: %s', async (_path, to) => {
    await to('triaged')
    expect(report()).toMatchObject({ status: 'triaged', custom_metadata: null })
    Object.assign(report(), { status: 'dismissed', custom_metadata: { keep: 1 } })
    await to('triaged')
    expect(report()).toMatchObject({ status: 'triaged', custom_metadata: { keep: 1, taken_back_at: expect.any(String) } })
    expect(report().reopened_at ?? null).toBeNull()
  })
})

describe('a report reopened through the shared transition (Slack, Sentry, Linear)', () => {
  it('records when, so that its reporter hears the next round', async () => {
    const { applyReportStatusTransition } = await import('../../supabase/functions/_shared/report-transition.ts')
    report().status = 'fixed'
    for (const requestedStatus of ['reopened', 'fixed']) {
      await applyReportStatusTransition(db as never, { reportId: R, requestedStatus, actor: { kind: 'slack', id: 'U1' } })
      await settled()
    }
    const at = report().reopened_at as string
    expect(at).toEqual(expect.any(String))
    expect(db.table('reporter_notifications').map((r) => [r.notification_type, r.dedupe_key])).toEqual([['reopened', `round:${Date.parse(at)}`], ['fixed', `round:${Date.parse(at)}`]])
  })
})

describe('a fix still running on the report', () => {
  const claim = (host: string): Row => ({ id: CLAIM, report_id: R, project_id: P, lane_id: 'lane-1', host_id: host, kind: 'fix', status: 'active', lease_until: new Date(Date.now() + 600_000).toISOString() })

  it.each(['fixed', 'dismissed'])('is stopped when the report is %s, and the log says so', async (status) => {
    db.table('work_claims').push(claim('host-other'))
    db.table('fix_dispatch_jobs').push(
      { id: 'job-1', report_id: R, project_id: P, status: 'queued' },
      { id: 'job-2', report_id: R, project_id: P, status: 'running', fix_attempt_id: 'att-1', dispatch_metadata: { cloud_agent: { kind: 'cursor_cloud', externalAgentId: 'bc-1' } } },
    )
    await patch({ status })
    expect(db.table('work_claims')[0]).toMatchObject({ status: 'done', outcome: 'stopped', detail: `Stopped: the report was closed (${status}).` })
    expect(db.table('fix_dispatch_jobs').map((j) => j.status)).toEqual(['cancelled', 'cancelled'])
    expect(out.cancelCloud.mock.calls).toEqual([[db, expect.objectContaining({ attemptId: 'att-1', kind: 'cursor_cloud' })]])
    expect(db.table('audit_logs').map((a) => [a.action, a.resource_id, a.actor_type])).toEqual([['report.status_changed', R, 'api_key'], ['fix_dispatch.cancelled', CLAIM, 'api_key']])
  })

  it('keeps running when its own worker closes the report', async () => {
    db.table('work_claims').push(claim('host-own'))
    await patch({ status: 'fixed' })
    expect(db.table('work_claims')[0]).toMatchObject({ status: 'active' })
  })

  it.each(['triaged', 'in_progress', 'reopened'])('keeps running when the report is only %s', async (status) => {
    db.table('work_claims').push(claim('host-other'))
    await patch({ status })
    expect(db.table('work_claims')[0]).toMatchObject({ status: 'active' })
  })

  it('leaves a fix whose pull request is open, and its place in the merge queue', async () => {
    const attempt = { id: 'att-1', report_id: R, project_id: P, status: 'completed', pr_url: 'https://github.com/acme/app/pull/1', pr_state: 'open' }
    const queued = { id: 'mq-1', fix_attempt_id: 'att-1', project_id: P, state: 'waiting' }
    db.table('fix_attempts').push({ ...attempt })
    db.table('merge_queue').push({ ...queued })
    await patch({ status: 'dismissed' })
    await settled()
    expect(db.table('fix_attempts')).toEqual([attempt])
    expect(db.table('merge_queue')).toEqual([queued])
  })

  it('that could not be stopped is in the log; the report stays closed', async () => {
    const from = db.from.bind(db)
    db.from = ((table: string) => {
      if (table === 'work_claims') throw new Error('connection reset')
      return from(table)
    }) as never
    expect(await patch({ status: 'fixed' })).toMatchObject({ status: 200, json: { ok: true } })
    expect(out.logged).toHaveBeenCalledWith('The report was closed, but a fix still running on it could not be stopped', { reportId: R, projectId: P })
  })
})

describe('only a call that really changed the status goes on', () => {
  it('two at once: one set of effects, and both answer with the report', async () => {
    const answers = await Promise.all([patch({ status: 'fixed' }), patch({ status: 'resolved', severity: 'high' })])
    await settled()
    expect(answers.map((a) => [a.status, a.json.data.status])).toEqual([[200, 'fixed'], [200, 'fixed']])
    for (const f of [out.tracker, out.sentryResolve, out.plugins, out.card, out.points]) expect(f).toHaveBeenCalledTimes(1)
    expect(notices()).toHaveLength(1)
    expect(db.table('audit_logs')).toHaveLength(1)
    expect(report().severity).toBe('high')
  })

  it.each([
    ['the status it has', 'fixed', { status: 'resolved' }],
    ['the old spelling of it', 'resolved', { status: 'fixed' }],
    ['a severity or a note', 'fixed', { severity: 'high', note: 'x' }],
  ])('nothing for %s', async (_what, before, body) => {
    Object.assign(report(), { status: before, fixed_at: '2026-12-01T00:00:00Z' })
    expect((await patch(body)).status).toBe(200)
    await settled()
    for (const f of [out.tracker, out.sentryResolve, out.sentryReopen, out.plugins, out.card, out.points]) expect(f).not.toHaveBeenCalled()
    expect(db.table('audit_logs')).toEqual([])
    expect(report()).toMatchObject({ status: 'fixed', fixed_at: '2026-12-01T00:00:00Z' })
  })

  it('a report that others keep changing is not changed blindly', async () => {
    const from = db.from.bind(db)
    db.from = ((table: string) => {
      const query = from(table) as unknown as { update: (p: Row) => unknown }
      const update = query.update.bind(query)
      query.update = (p: Row) => {
        if (table === 'reports') report().status = report().status === 'triaged' ? 'in_progress' : 'triaged'
        return update(p)
      }
      return query
    }) as never
    expect(await patch({ status: 'fixed' })).toMatchObject({ status: 409, json: { ok: false, error: { code: 'CONFLICT' } } })
    await settled()
    expect(out.tracker).not.toHaveBeenCalled()
  })
})

describe('when Linear, Sentry, Slack or a plugin is down', () => {
  it('an audit row that cannot be written changes neither the status nor the answer', async () => {
    db.options.failWrite = (table) => (table === 'audit_logs' ? 'disk full' : null)
    expect(await patch({ status: 'fixed' })).toMatchObject({ status: 200, json: { ok: true, data: { status: 'fixed' } } })
    await settled()
    expect(JSON.stringify(out.logged.mock.calls)).toContain('disk full')
    expect(out.tracker).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['fixed', 'classified', ['tracker', 'sentryResolve', 'plugins', 'card']],
    ['reopened', 'fixed', ['sentryReopen', 'plugins']],
  ] as const)('the report is still %s, the answer is the usual one and each failure is logged', async (status, before, down) => {
    report().status = before
    for (const f of down) out[f].mockRejectedValueOnce(new Error(`${f} is down`))
    const res = await patch({ status })
    await settled()
    expect(res).toMatchObject({ status: 200, json: { ok: true, data: { id: R, status } } })
    expect(Object.keys(res.json)).toEqual(['ok', 'data'])
    expect(report().status).toBe(status)
    const said = JSON.stringify(out.logged.mock.calls)
    for (const f of down) expect(said).toContain(`${f} is down`)
  })
})
