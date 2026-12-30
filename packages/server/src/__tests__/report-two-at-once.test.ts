/**
 * Two changes of one report's status at the same moment, through different doors: the bulk close, the Slack
 * button (BL-432), a person on the report's own page and a reopening from Sentry (BL-431). Only one of them
 * tells anybody, and the other one says so. The routes, the shared transition and the notices are the real
 * ones; the calls that leave Mushi Mushi are recorded.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000f-0000-4000-8000-000000000001'
const R = '2000000f-0000-4000-8000-000000000001'
const R2 = '2000000f-0000-4000-8000-000000000002'
const USER = '3000000f-0000-4000-8000-000000000001'
const REPORTER = 'rk1_person'
const ISSUE = '4501'

const out = vi.hoisted(() => {
  const ok = () => vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ failed: [] }))
  return { tracker: ok(), sentryResolve: ok(), sentryReopen: ok(), sentryArchive: ok(), plugins: ok(), card: ok(), points: ok(), ops: vi.fn() }
})
let db: FakeDb
let writes = 0
let failWrite: (table: string, op: string) => string | null = () => null

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => log }
  return { log }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    c.set('projectId', P)
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass, apiKeyAuth: pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: out.tracker }))
vi.mock('../../supabase/functions/_shared/ops-forward.ts', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), forwardSentryOps: out.ops }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveLinkedSentryIssues: out.sentryResolve,
  reopenSentryLinks: out.sentryReopen,
  archiveLinkedSentryIssues: out.sentryArchive,
}))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: out.plugins }))
vi.mock('../../supabase/functions/_shared/slack.ts', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), markReportCardClosed: out.card }))
vi.mock('../../supabase/functions/_shared/reputation.ts', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), awardReportPointsOnce: out.points }))

let app: Hono
let transition: typeof import('../../supabase/functions/_shared/report-transition.ts')
let sentry: typeof import('../../supabase/functions/_shared/sentry-ingest.ts')
let cloudwatch: typeof import('../../supabase/functions/_shared/cloudwatch-ingest.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://x.supabase.co' : undefined) } }
  transition = await import('../../supabase/functions/_shared/report-transition.ts')
  sentry = await import('../../supabase/functions/_shared/sentry-ingest.ts')
  cloudwatch = await import('../../supabase/functions/_shared/cloudwatch-ingest.ts')
  const { registerReportsRoutes } = await import('../../supabase/functions/api/routes/reports.ts')
  app = new Hono()
  registerReportsRoutes(app as never)
})

const report = (id: string, status: string): Row => ({ id, project_id: P, source: 'widget', status, reporter_token_hash: REPORTER, description: 'button dead', regression_count: 0, sentry_event_id: 'evt-0', custom_metadata: null })

beforeEach(() => {
  for (const f of Object.values(out)) f.mockClear()
  writes = 0
  failWrite = () => null
  db = makeFakeDb(
    {
      projects: [{ id: P, name: 'App', owner_id: USER }],
      project_settings: [{ project_id: P, reporter_updates_mode: 'auto', reporter_notifications_enabled: true }],
      reports: [report(R, 'classified'), report(R2, 'classified')],
      report_external_issues: [{ id: 'link-1', report_id: R, project_id: P, system: 'sentry', external_id: ISSUE }],
    },
    {
      autoId: true,
      uniques: { notification_deliveries: ['report_id', 'notification_type', 'channel', 'dedupe_key'] },
      defaults: { reporter_notifications: () => ({ created_at: new Date().toISOString() }), notification_deliveries: () => ({ created_at: new Date().toISOString() }) },
      failWrite: (table, op) => failWrite(table, op),
    },
  )
  db.rpc = ((fn: string, args?: Record<string, unknown>) => {
    const answer = { data: fn === 'project_access_role' && args?.p_user_id === USER ? 'owner' : null, error: null }
    return Object.assign(Promise.resolve(answer), { maybeSingle: () => Promise.resolve(answer) })
  }) as never
})

const row = (id = R): Row => db.table('reports').find((r) => r.id === id)!
const settled = () => new Promise((r) => setTimeout(r, 30))
/** `other` runs, to its end, after the next change has read the report and right before it writes it. */
function rightBeforeTheWrite(other: () => Promise<unknown>) {
  const from = db.from.bind(db)
  let done = false
  db.from = ((table: string) => {
    const query = from(table)
    const update = query.update.bind(query)
    query.update = (payload) => {
      update(payload)
      if (table === 'reports' && !done) {
        done = true
        const then = query.then.bind(query)
        query.then = ((a: never, b: never) => other().then(() => then(a, b))) as never
      }
      return query
    }
    return query
  }) as never
}

async function call(method: string, path: string, body: unknown) {
  const res = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as { ok: boolean; data: Row & { skipped: Row[]; failed: Row[]; ids: string[]; message: string }; error?: { code: string } } }
}
const bulk = (action: string, ids = [R], more: Row = {}) => call('POST', '/v1/admin/reports/bulk', { ids, projectId: P, action, ...more })
const page = (status: string) => call('PATCH', `/v1/admin/reports/${R}`, { status })
const slack = (requestedStatus: string) => transition.applyReportStatusTransition(db as never, { reportId: R, requestedStatus, actor: { kind: 'slack', id: 'U1', userId: USER } })
const alert = (intake: 'webhook' | 'poll' = 'webhook') =>
  sentry.ingestSentryError(db as never, { projectId: P, event: { event_id: 'evt-1', issue_id: ISSUE, title: 'TypeError: x is undefined' } as never, issue: null, intake, triggerClassification: () => {} })

/** What the plugins heard: from, to, by whom. */
const heard = () => out.plugins.mock.calls.map((c) => {
  const e = c[3] as { report: { status: string }; previousStatus: string; actor: { kind: string } }
  return [e.previousStatus, e.report.status, e.actor.kind]
})
const notices = () => db.table('reporter_notifications').map((n) => [n.notification_type, n.status])
const points = () => out.points.mock.calls.map((c) => c[3])

describe('a bulk close and the Slack button on one report at once (BL-432)', () => {
  it('Slack resolves it while the bulk dismiss is on its way: the bulk says so and tells nobody', async () => {
    rightBeforeTheWrite(() => slack('resolved'))
    const res = await bulk('dismiss')
    await settled()
    expect(row()).toMatchObject({ status: 'fixed' })
    expect(row().closed_via).toBeUndefined()
    expect(res.json.data).toMatchObject({ updated: 0, ids: [], mutation_id: null, skipped: [{ id: R, reason: 'Somebody else was faster: it is already marked fixed.' }], message: 'Nothing changed: somebody else was faster.' })
    expect(heard()).toEqual([['classified', 'fixed', 'slack']])
    expect(notices()).toEqual([['fixed', 'sent']])
    expect(points()).toEqual(['fixed'])
    expect(db.table('report_bulk_mutations')).toEqual([])
  })

  it('the bulk dismisses it while the Slack button is on its way: Slack hears what it is now', async () => {
    rightBeforeTheWrite(() => bulk('dismiss'))
    expect(await slack('resolved')).toEqual({ ok: true, previousStatus: 'dismissed', storedStatus: 'fixed', changed: false })
    expect(transition.somebodyWasFaster('dismissed')).toBe('Somebody else was faster: this report is already marked dismissed. Nothing was changed, and its reporter was not told a second time.')
    await settled()
    expect(row()).toMatchObject({ status: 'dismissed', closed_via: 'bulk' })
    expect(heard()).toEqual([['classified', 'dismissed', 'admin']])
    expect(notices()).toEqual([['dismissed', 'sent']])
    expect(points()).toEqual(['dismissed'])
  })

  it.each([
    ['two bulk closes', () => bulk('close_fixed'), () => bulk('close_fixed')],
    ['two Slack clicks', () => slack('resolved'), () => slack('resolved')],
    ['a bulk close, then Slack', () => slack('resolved'), () => bulk('close_fixed')],
    ['Slack, then a bulk close', () => bulk('close_fixed'), () => slack('resolved')],
  ])('%s with the same answer count once', async (_name, late, first) => {
    rightBeforeTheWrite(first)
    await late()
    await settled()
    expect(row().status).toBe('fixed')
    expect(heard()).toHaveLength(1)
    expect(out.tracker).toHaveBeenCalledTimes(1)
    expect(notices()).toEqual([['fixed', 'sent']])
    expect(points()).toEqual(['fixed'])
  })

  it('a click on a report closed a while ago changes nothing, not even how it was closed', async () => {
    await bulk('dismiss')
    expect(await slack('dismissed')).toMatchObject({ changed: false, previousStatus: 'dismissed' })
    await settled()
    expect(row().closed_via).toBe('bulk')
    expect(heard()).toHaveLength(1)
  })

  it('of two reports in one bulk close only the lost one is left out, of the messages and of Undo too', async () => {
    rightBeforeTheWrite(() => slack('dismissed'))
    const res = await bulk('close_fixed', [R, R2], { note: 'in 1.2' })
    await settled()
    expect(res.json.data).toMatchObject({ updated: 1, closed: 1, ids: [R2], message: 'Closed 1 as fixed. Skipped 1: somebody else was faster.' })
    expect([row(R).status, row(R2).status]).toEqual(['dismissed', 'fixed'])
    expect(heard()).toEqual([['classified', 'dismissed', 'slack'], ['classified', 'fixed', 'admin']])
    expect(db.table('report_comments').map((c) => c.report_id)).toEqual([R2])
    expect(db.table('report_bulk_mutations').map((m) => (m.prior_state as Row[]).map((r) => r.id))).toEqual([[R2]])
  })

  it.each([['the bulk close', () => bulk('dismiss')], ['the Slack button', () => slack('dismissed')]])(
    '%s still closes a report that was only sorted meanwhile, from the status it really had',
    async (_name, close) => {
      rightBeforeTheWrite(async () => { row().status = 'fixing' })
      await close()
      await settled()
      expect(row().status).toBe('dismissed')
      expect(heard().map((h) => h.slice(0, 2))).toEqual([['fixing', 'dismissed']])
    },
  )

  it('a database error halfway keeps the messages and the Undo of what was written', async () => {
    row(R2).status = 'new'
    failWrite = (table, op) => (table === 'reports' && op === 'update' && ++writes === 2 ? 'down' : null)
    const res = await bulk('close_fixed', [R, R2])
    await settled()
    expect(res.json.data).toMatchObject({ updated: 1, ids: [R], failed: [{ id: R2, reason: 'Not changed: the database gave an error. Try again.' }], message: 'Closed 1 as fixed. 1 could not be changed.' })
    expect(heard()).toHaveLength(1)
    expect(db.table('report_bulk_mutations')).toHaveLength(1)
  })

  it('an error before anything is written is an error', async () => {
    failWrite = (table, op) => (table === 'reports' && op === 'update' ? 'down' : null)
    expect((await bulk('close_fixed', [R, R2])).status).toBe(500)
    expect(heard()).toEqual([])
  })

  it('a resolve from Sentry that comes second is a repeat, and closes no alert thread', async () => {
    rightBeforeTheWrite(() => page('dismissed'))
    expect(await sentry.resolveReportFromSentry(db as never, P, ISSUE)).toEqual({ outcome: 'deduped', reportId: R })
    await settled()
    expect(row().status).toBe('dismissed')
    expect(heard()).toHaveLength(1)
    expect(out.ops).not.toHaveBeenCalled()
  })
})

describe('Sentry reopens a closed report (BL-431)', () => {
  /** Closed as fixed by a person; the reporter's "fixed" goes out, or waits in the Outbox. */
  const closeFixed = async (mode: 'auto' | 'review' = 'auto') => {
    db.table('project_settings')[0]!.reporter_updates_mode = mode
    await page('fixed')
    await settled()
    for (const f of Object.values(out)) f.mockClear()
  }

  it('takes the steps of a reopening by a person, and does not ask Sentry to open what is open there', async () => {
    await closeFixed()
    expect(await alert()).toEqual({ outcome: 'reopened', reportId: R })
    await settled()
    expect(row()).toMatchObject({ status: 'reopened', reopened_at: expect.any(String), regressed_at: expect.any(String), regression_count: 1, fixed_at: null, closed_reason: null })
    expect(out.plugins.mock.calls.map((c) => c[3])).toEqual([{ report: { id: R, status: 'reopened' }, previousStatus: 'fixed', actor: { kind: 'system', id: 'sentry-webhook' } }])
    expect(out.sentryReopen.mock.calls).toEqual([[db, P, R, { inSentry: false }]])
    expect(out.ops).toHaveBeenCalledTimes(1)
  })

  it('tells the reporter in the words of a reopening by a person when their "fixed" had gone out', async () => {
    await closeFixed()
    await alert()
    await settled()
    expect(notices()).toEqual([['fixed', 'sent'], ['reopened', 'sent']])
    expect((db.table('reporter_notifications')[1]!.payload as Row).message).toBe('We reopened your report and are looking into it again.')
  })

  it('tells nobody when the "fixed" was still waiting in the Outbox and is taken back', async () => {
    await closeFixed('review')
    await alert()
    await settled()
    expect(notices()).toEqual([['fixed', 'discarded']])
  })

  it.each([
    ['their only word was an email that has gone out', 'sent', [['reopened', 'sent']]],
    ['the email still waited for the day', 'deferred', []],
  ])('without updates in the app: %s', async (_name, status, told) => {
    row().status = 'fixed'
    db.table('notification_deliveries').push({ id: 'mail', report_id: R, reporter_token_hash: REPORTER, notification_type: 'fixed', channel: 'email', status, created_at: new Date().toISOString() })
    await alert()
    await settled()
    expect(notices()).toEqual(told)
  })

  it.each([
    ['"fixed" from before the last reopening', { notification_type: 'fixed', created_at: '2026-12-01T00:00:00Z' }],
    ['"we merged a fix, we will tell you"', { notification_type: 'merged' }],
    ['"reviewed and closed"', { notification_type: 'dismissed' }],
    ["a follower's copy", { notification_type: 'fixed', reporter_token_hash: 'rk1_other' }],
  ])('does not count as told: %s', async (_name, notice) => {
    Object.assign(row(), { status: 'fixed', reopened_at: '2026-12-10T00:00:00Z' })
    db.table('reporter_notifications').push({ id: 'n', report_id: R, reporter_token_hash: REPORTER, status: 'sent', created_at: '2026-12-20T00:00:00Z', ...notice })
    await alert()
    await settled()
    expect(row().status).toBe('reopened')
    expect(notices()).toHaveLength(1)
  })

  it('a person reopens it first: the alert is a repeat and tells nobody again', async () => {
    await closeFixed()
    rightBeforeTheWrite(() => page('reopened'))
    expect(await alert()).toEqual({ outcome: 'deduped', reportId: R })
    await settled()
    expect(heard()).toEqual([['fixed', 'reopened', 'admin']])
    expect(notices()).toEqual([['fixed', 'sent'], ['reopened', 'sent']])
    expect(row().regression_count).toBe(0)
    expect(out.ops).not.toHaveBeenCalled()
  })

  it('the alert is first: the person who reopens it at the same moment tells nobody again', async () => {
    await closeFixed()
    rightBeforeTheWrite(() => alert())
    expect((await page('reopened')).status).toBe(200)
    await settled()
    expect(heard()).toEqual([['fixed', 'reopened', 'system']])
    expect(notices()).toEqual([['fixed', 'sent'], ['reopened', 'sent']])
  })

  it.each([['webhook', 'deduped'], ['poll', 'linked']] as const)('a second alert at the same moment (%s) counts and tells once', async (intake, outcome) => {
    await closeFixed()
    rightBeforeTheWrite(() => alert())
    expect(await alert(intake)).toEqual({ outcome, reportId: R })
    await settled()
    expect(row().regression_count).toBe(1)
    expect(heard()).toHaveLength(1)
    expect(out.ops).toHaveBeenCalledTimes(1)
    expect(notices()).toEqual([['fixed', 'sent'], ['reopened', 'sent']])
  })

  it('it was only confirmed meanwhile: the bug is back all the same', async () => {
    await closeFixed()
    rightBeforeTheWrite(async () => { row().status = 'verified' })
    expect(await alert('poll')).toEqual({ outcome: 'reopened', reportId: R })
    await settled()
    expect(out.plugins.mock.calls.map((c) => c[3])).toEqual([{ report: { id: R, status: 'reopened' }, previousStatus: 'verified', actor: { kind: 'system', id: 'sentry-poll' } }])
  })
})

describe('a CloudWatch alarm reopens a closed report (BL-435)', () => {
  const KEY = 'arn:aws:cloudwatch:us-east-1:123456789012:alarm:errors'
  const alarm = (at = '2026-12-30T10:00:00.000+0000') =>
    cloudwatch.ingestCloudWatchAlarm(db as never, {
      projectId: P,
      alarm: { AlarmName: 'errors', AlarmArn: KEY, NewStateValue: 'ALARM', StateChangeTime: at },
      topicArn: 'arn:aws:sns:us-east-1:123456789012:alerts',
      messageId: `m-${at}`,
      now: new Date('2026-12-30T10:00:30.000Z'),
      classify: () => {},
    })
  const alarmRow = () => db.table('cloudwatch_alarms')[0]!
  const alarmOnReport = () => (row().custom_metadata as { cloudwatch?: Row } | null)?.cloudwatch
  const closeFixed = async (mode: 'auto' | 'review' = 'auto') => {
    db.table('project_settings')[0]!.reporter_updates_mode = mode
    await page('fixed')
    await settled()
    for (const f of Object.values(out)) f.mockClear()
  }
  beforeEach(() => {
    db.table('cloudwatch_alarms').push({ id: 'a-1', project_id: P, alarm_key: KEY, report_id: R, state: 'OK', state_changed_at: '2026-12-29T10:00:00.000Z', alarm_count: 1, ok_count: 1 })
  })

  it('takes the steps of a reopening by a person: the plugins hear it, and its Sentry links open again', async () => {
    await closeFixed()
    Object.assign(row(), { closed_reason: 'works_as_intended' })
    expect(await alarm()).toEqual({ outcome: 'reopened', reportId: R })
    await settled()
    expect(row()).toMatchObject({ status: 'reopened', reopened_at: expect.any(String), regressed_at: expect.any(String), regression_count: 1, fixed_at: null, closed_reason: null })
    expect(alarmOnReport()).toMatchObject({ state: 'ALARM', alarmCount: 2 })
    expect(out.plugins.mock.calls.map((c) => c[3])).toEqual([{ report: { id: R, status: 'reopened' }, previousStatus: 'fixed', actor: { kind: 'system', id: 'cloudwatch-webhook' } }])
    // Sentry did not see this one: an issue that was resolved with the report is opened there too.
    expect(out.sentryReopen.mock.calls).toEqual([[db, P, R]])
    expect(notices()).toEqual([['fixed', 'sent'], ['reopened', 'sent']])
  })

  it('takes back a "fixed" that still waits, for the daily email and in the Outbox', async () => {
    await closeFixed('review')
    db.table('notification_deliveries').push({ id: 'mail', report_id: R, reporter_token_hash: 'rk1_other', notification_type: 'fixed', channel: 'email', status: 'deferred', created_at: new Date().toISOString() })
    await alarm()
    await settled()
    expect(notices()).toEqual([['fixed', 'discarded']])
    expect(db.table('notification_deliveries').find((d) => d.id === 'mail')).toMatchObject({ status: 'skipped' })
  })

  it('a person reopens it first: the alarm is noted on the report and nobody is told again', async () => {
    await closeFixed()
    rightBeforeTheWrite(() => page('reopened'))
    expect(await alarm()).toEqual({ outcome: 'deduped', reportId: R })
    await settled()
    expect(heard()).toEqual([['fixed', 'reopened', 'admin']])
    expect(row().regression_count).toBe(0)
    expect(alarmOnReport()).toMatchObject({ state: 'ALARM' })
    expect(alarmRow()).toMatchObject({ state: 'ALARM', alarm_count: 2 })
  })

  it('a second alarm at the same moment counts and tells once', async () => {
    await closeFixed()
    rightBeforeTheWrite(() => alarm())
    expect(await alarm('2026-12-30T10:00:01.000+0000')).toEqual({ outcome: 'deduped', reportId: R })
    await settled()
    expect(row().regression_count).toBe(1)
    expect(heard()).toHaveLength(1)
  })

  it('it was only confirmed meanwhile: it is reopened from there, and what was written then stays', async () => {
    await closeFixed()
    rightBeforeTheWrite(async () => { Object.assign(row(), { status: 'verified', custom_metadata: { confirmedBy: 'person' } }) })
    expect(await alarm()).toEqual({ outcome: 'reopened', reportId: R })
    await settled()
    expect(heard()).toEqual([['verified', 'reopened', 'system']])
    expect(row().custom_metadata).toMatchObject({ confirmedBy: 'person', cloudwatch: { state: 'ALARM' } })
  })

  it('everybody is told although the alarm itself could not be saved: AWS sends it again, and then it is a repeat', async () => {
    await closeFixed()
    failWrite = (table, op) => (table === 'cloudwatch_alarms' && op === 'update' ? 'down' : null)
    await expect(alarm()).rejects.toThrow('cloudwatch_alarms update failed')
    failWrite = () => null
    expect(await alarm()).toEqual({ outcome: 'deduped', reportId: R })
    await settled()
    expect(heard()).toEqual([['fixed', 'reopened', 'system']])
  })
})
