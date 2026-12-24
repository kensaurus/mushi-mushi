/**
 * P1-E (owner's review 2026-12-09): of 42 user reports closed without a fix, 20 told the reporter
 * nothing (17 were the 30-day expiry, silent by design; 3 were October closes by older code).
 * Every close of an end user's report now tells its reporter one line or records why not, as
 * custom_metadata.close_notice (close-notice.ts), on every close path:
 *   - the rule itself, per reporter kind, setting, reason and request;
 *   - the reporter notice it drives (report-status-notify.ts): the person's line word for word,
 *     the reason's line by default, nothing when not told;
 *   - the expiry (report-expiry.ts), which told nobody before.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/email.ts', () => ({ sendTransactionalEmail: vi.fn(async () => ({ ok: true })) }))
vi.mock('../../supabase/functions/_shared/web-push.ts', () => ({ getVapidConfig: () => null, sendWebPushToSubscription: vi.fn() }))
const rep = vi.hoisted(() => ({ awardReportPointsOnce: vi.fn(async () => null) }))
vi.mock('../../supabase/functions/_shared/reputation.ts', () => ({ awardReportPointsOnce: rep.awardReportPointsOnce }))

import {
  CLOSE_LINE_MAX,
  closeNoticeLine,
  closeNoticeTells,
  decideCloseNotice,
  parseCloseNoticeRequest,
  withCloseNotice,
  type CloseNoticeRecord,
} from '../../supabase/functions/_shared/close-notice.ts'
import { closeNoticeFor } from '../../supabase/functions/_shared/close-notice-db.ts'

type StatusNotify = typeof import('../../supabase/functions/_shared/report-status-notify.ts')
let statusNotify: StatusNotify
beforeAll(async () => {
  statusNotify = await import('../../supabase/functions/_shared/report-status-notify.ts')
})

const NOW = new Date('2026-12-09T12:00:00Z')
const PROJECT = 'p1'
const REPORT = 'r1'
const OWNER = 'rk1_owner'
const endUser = { reporter_kind: 'end_user', addressable: true }
const decide = (over: Partial<Parameters<typeof decideCloseNotice>[0]> = {}) =>
  decideCloseNotice({ report: endUser, closedReason: 'not_reproducible', updatesOn: true, by: 'person', now: NOW, ...over })

describe('decideCloseNotice: no end user report closes in silence', () => {
  it('an end user report is told the default line, by every path that gives none', () => {
    for (const by of ['person', 'bulk', 'agent', 'automatic'] as const) {
      expect(decide({ by })).toEqual({ sent: true, wording: 'default', closed_reason: 'not_reproducible', by, at: NOW.toISOString() })
    }
    expect(decide({ closedReason: null })).toMatchObject({ sent: true, wording: 'default', closed_reason: null })
    expect(decide({ closedReason: 'expired_no_progress', by: 'automatic' })).toMatchObject({ sent: true, wording: 'default' })
  })

  it("a person's own line goes word for word; a duplicate keeps its fixed notice", () => {
    expect(decide({ request: { line: 'Your VPN blocks it.' } })).toMatchObject({ sent: true, wording: 'person', line: 'Your VPN blocks it.' })
    expect(decide({ closedReason: 'duplicate', request: { line: 'x' } })).toMatchObject({ sent: true, wording: 'default' })
  })

  it('not told only with a reason: the person\'s words, a silent close reason, updates off, nobody to reach', () => {
    expect(decide({ request: { silentWhy: 'Our own test' } })).toMatchObject({ sent: false, reason: 'person', why: 'Our own test' })
    for (const r of ['spam', 'false_alarm', 'sample_data', 'accepted_risk']) expect(decide({ closedReason: r })).toMatchObject({ sent: false, reason: 'silent_reason', closed_reason: r })
    expect(decide({ updatesOn: false })).toMatchObject({ sent: false, reason: 'updates_off' })
    expect(decide({ report: { reporter_kind: 'end_user', addressable: false } })).toMatchObject({ sent: false, reason: 'no_reporter' })
  })

  it('records a held notice in review mode', () => {
    expect(decide({ reviewMode: true })).toMatchObject({ sent: true, held: true })
  })

  it('records nothing for a report no end user wrote', () => {
    // A paid tester (reporter-kind.ts rule 7) is not the app's user: no close notice either.
    for (const k of ['operator', 'tester', 'agent', 'machine']) expect(decide({ report: { reporter_kind: k, addressable: true } })).toBeNull()
    // No stored kind: the rules of reporter-kind.ts (a widget report is an end user's; Sentry is a machine).
    expect(decide({ report: { reporter_kind: null, source: 'widget', addressable: true } })).toMatchObject({ sent: true })
    expect(decide({ report: { reporter_kind: null, source: 'sentry', addressable: true } })).toBeNull()
  })

  it('closeNoticeFor reads the row: reporter key, kind, source, metadata', () => {
    const settings = { updatesOn: true, reviewMode: false }
    expect(closeNoticeFor({ row: { reporter_token_hash: OWNER, reporter_kind: 'end_user' }, closedReason: null, settings, by: 'agent', now: NOW })).toMatchObject({ sent: true })
    expect(closeNoticeFor({ row: { reporter_token_hash: 'code-audit', reporter_kind: 'end_user' }, closedReason: null, settings, by: 'agent', now: NOW })).toMatchObject({ sent: false, reason: 'no_reporter' })
    expect(closeNoticeFor({ row: { reporter_token_hash: OWNER, reporter_kind: null, source: 'widget', custom_metadata: { source: 'admin_test_report' } }, closedReason: null, settings, by: 'agent', now: NOW })).toBeNull()
  })
})

describe('parseCloseNoticeRequest', () => {
  it('reads one of the two fields, trimmed and bounded', () => {
    expect(parseCloseNoticeRequest({})).toEqual({ ok: true, value: { line: null, silentWhy: null } })
    expect(parseCloseNoticeRequest({ reporter_line: '  Try   again later. ' })).toEqual({ ok: true, value: { line: 'Try again later.', silentWhy: null } })
    expect(parseCloseNoticeRequest({ reporter_silent_why: 'test' })).toEqual({ ok: true, value: { line: null, silentWhy: 'test' } })
    expect(parseCloseNoticeRequest({ reporter_line: 'a', reporter_silent_why: 'b' }).ok).toBe(false)
    expect(parseCloseNoticeRequest({ reporter_line: 'x'.repeat(CLOSE_LINE_MAX + 1) }).ok).toBe(false)
    expect(parseCloseNoticeRequest({ reporter_line: 42 }).ok).toBe(false)
  })

  it('helpers: the line to send, whether to tell, the metadata', () => {
    const told = decide({ request: { line: 'Hi' } }) as CloseNoticeRecord
    const quiet = decide({ request: { silentWhy: 'test' } }) as CloseNoticeRecord
    expect([closeNoticeLine(told), closeNoticeTells(told)]).toEqual(['Hi', true])
    expect([closeNoticeLine(quiet), closeNoticeTells(quiet)]).toEqual([null, false])
    expect(closeNoticeTells(null)).toBe(true)
    expect(withCloseNotice({ source: 'widget' }, told)).toEqual({ source: 'widget', close_notice: told })
    expect(withCloseNotice({ source: 'widget' }, null)).toBeUndefined()
  })
})

function db(seed: Record<string, Row[]> = {}): FakeDb {
  return makeFakeDb(
    { project_settings: [{ project_id: PROJECT, reporter_updates_mode: 'auto' }], ...seed },
    { autoId: true, strictSingle: true, uniques: { notification_deliveries: ['report_id', 'notification_type', 'channel', 'dedupe_key'] } },
  )
}

describe('the reporter notice a close sends', () => {
  const close = (fake: FakeDb, closeNotice: CloseNoticeRecord | null, closedReason: string | null = 'wont_fix') =>
    statusNotify.notifyReportStatusTransition(fake as never, {
      projectId: PROJECT,
      reportId: REPORT,
      reporterTokenHash: OWNER,
      previousStatus: 'classified',
      newStatus: 'dismissed',
      closedReason,
      closeNotice,
    })

  it("sends the person's line word for word, flagged so the widget shows it as written", async () => {
    const fake = db()
    await close(fake, decide({ closedReason: 'wont_fix', request: { line: 'We moved this to the roadmap.' } }))
    const rows = fake.table('reporter_notifications')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ notification_type: 'dismissed' })
    expect(rows[0].payload).toMatchObject({ message: 'We moved this to the roadmap.', templated: true, closedReason: 'wont_fix' })
  })

  it("a project's own template does not replace the person's line", async () => {
    const fake = db({ project_settings: [{ project_id: PROJECT, reporter_updates_mode: 'auto', reporter_templates: { closed: 'Closed by {app}.' } }] })
    await close(fake, decide({ closedReason: 'wont_fix', request: { line: 'Mine.' } }))
    expect(fake.table('reporter_notifications')[0].payload).toMatchObject({ message: 'Mine.' })
  })

  it("sends the reason's line by default (the email reads it too), never a bare \"closed\"", async () => {
    const fake = db()
    await close(fake, decide({ closedReason: 'expired_no_progress', by: 'automatic' }), 'expired_no_progress')
    expect(fake.table('reporter_notifications')[0].payload).toMatchObject({
      message: "We couldn't get to it for now and closed it. Reply if it still happens.",
      closedReason: 'expired_no_progress',
    })
    expect(fake.table('reporter_notifications')[0].payload).not.toHaveProperty('templated')
    expect(statusNotify.dismissedMessage(null, null)).toBe('Your report was reviewed and closed')
  })

  it('sends nothing when the close says not to tell', async () => {
    const fake = db()
    await close(fake, decide({ request: { silentWhy: 'Our own test' } }))
    expect(fake.table('reporter_notifications')).toHaveLength(0)
  })
})

describe('the 30-day expiry tells the reporter, and records it', () => {
  it('sets aside, records close_notice, and sends the expiry line', async () => {
    rep.awardReportPointsOnce.mockClear()
    const { expireReports } = await import('../../supabase/functions/_shared/report-expiry.ts')
    const old = new Date(NOW.getTime() - 40 * 86_400_000).toISOString()
    const fake = db({
      reports: [
        { id: REPORT, project_id: PROJECT, status: 'classified', created_at: old, updated_at: old, closed_reason: null, custom_metadata: {}, reporter_token_hash: OWNER, reporter_kind: 'end_user', source: 'widget' },
      ],
      fix_attempts: [],
      work_queue: [],
    })
    // Never tried, waiting: a person may set it aside (stuck-causes.ts planExpiry).
    const res = await expireReports(fake as never, [REPORT], { now: NOW, by: 'u1' })
    expect(res[0]).toMatchObject({ id: REPORT, ok: true })
    const report = fake.table('reports')[0]
    expect(report).toMatchObject({ status: 'dismissed', closed_reason: 'expired_no_progress' })
    expect((report.custom_metadata as { close_notice?: unknown }).close_notice).toMatchObject({ sent: true, wording: 'default', by: 'person' })
    expect(res[0].message).toContain('its reporter is told')
    const told = fake.table('reporter_notifications')
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ notification_type: 'dismissed', reporter_token_hash: OWNER })
    // The stall was Mushi Mushi's: the reporter loses no points for it.
    expect(rep.awardReportPointsOnce).not.toHaveBeenCalled()
  })
})
