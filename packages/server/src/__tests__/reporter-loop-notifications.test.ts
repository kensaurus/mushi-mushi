/**
 * Plan 018 — reporter notifications, delivery ledger and Outbox.
 *
 * Every guard here is exercised on its failure path, because this repo has
 * shipped the silent fail-open shape repeatedly (a guard errors, a non-fatal
 * branch swallows it, the feature "works" behind a 200 and does nothing):
 * - keyed ledger rows on one (report, type, channel) must each deliver; an
 *   unfiltered conflict lookup would error on the second and skip it;
 * - a review-mode read error must HOLD the message, not send it;
 * - a release / fan-out may stamp in_app `sent` only after the row exists;
 * - a follower's row must not collide with the owner's.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/email.ts', () => ({
  sendTransactionalEmail: vi.fn(async () => ({ ok: true })),
}))
vi.mock('../../supabase/functions/_shared/web-push.ts', () => ({
  getVapidConfig: () => null,
  sendWebPushToSubscription: vi.fn(),
}))

vi.mock('../../supabase/functions/_shared/reputation.ts', () => ({
  awardReportPointsOnce: vi.fn(async () => null),
}))

type Notifications = typeof import('../../supabase/functions/_shared/notifications.ts')
type Fanout = typeof import('../../supabase/functions/_shared/reporter-fanout.ts')
type StatusNotify = typeof import('../../supabase/functions/_shared/report-status-notify.ts')
let n: Notifications
let fanout: Fanout
let statusNotify: StatusNotify

const HERE = dirname(fileURLToPath(import.meta.url))
const PROJECT = 'p1'
const REPORT = 'r1'
const OWNER = 'rk1_owner'
const FOLLOWER = 'rk1_follower'

beforeAll(async () => {
  n = await import('../../supabase/functions/_shared/notifications.ts')
  fanout = await import('../../supabase/functions/_shared/reporter-fanout.ts')
  statusNotify = await import('../../supabase/functions/_shared/report-status-notify.ts')
})

function db(seed: Record<string, Row[]> = {}): FakeDb {
  return makeFakeDb(
    { project_settings: [{ project_id: PROJECT, reporter_updates_mode: 'auto' }], ...seed },
    {
      autoId: true,
      strictSingle: true,
      // notification_deliveries: unique (report, type, channel, coalesce(dedupe_key, ''))
      uniques: { notification_deliveries: ['report_id', 'notification_type', 'channel', 'dedupe_key'] },
    },
  )
}

/** A `from()` that fails for one table, like a PostgREST error. */
function failingTable(fake: FakeDb, table: string): FakeDb {
  const orig = fake.from.bind(fake)
  const failing = {
    select: () => failing,
    eq: () => failing,
    maybeSingle: () => failing,
    then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'relation exploded' } }).then(ok),
  }
  ;(fake as unknown as { from: (t: string) => unknown }).from = (t: string) => (t === table ? failing : orig(t))
  return fake
}

const payload = { message: 'm', reportId: REPORT }

describe('createNotification', () => {
  // Re-check 2026-12-01 (R22): 2,582 updates were written to code-audit, sentry-webhook,
  // admin-filed and cron:… reports, addressed to nobody and never read.
  it('writes nothing for a report with no reporter to reach', async () => {
    for (const nobody of ['code-audit', 'sentry-webhook', 'admin-filed', 'cron:vuln-watch', 'site-audit', 'console:sdk-health', 'rk1_', '']) {
      const fake = db()
      const res = await n.createNotification(fake as never, PROJECT, REPORT, nobody, 'fixed', payload)
      expect(res, nobody).toMatchObject({ held: false, delivered: [], skipped: ['in_app'] })
      expect(fake.table('reporter_notifications'), nobody).toHaveLength(0)
      expect(fake.table('notification_deliveries'), nobody).toHaveLength(0)
    }
  })

  it('still writes for a person: an SDK reporter, a Sentry feedback sender, a tester', async () => {
    for (const person of [OWNER, `sentry:${'a'.repeat(64)}`, 'tester:42']) {
      const fake = db()
      const res = await n.createNotification(fake as never, PROJECT, REPORT, person, 'fixed', payload)
      expect(res.delivered, person).toEqual(['in_app'])
      expect(fake.table('reporter_notifications'), person).toHaveLength(1)
    }
  })

  it('delivers in-app and stamps the ledger after the insert', async () => {
    const fake = db()
    const res = await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'fixed', payload)
    expect(res).toMatchObject({ held: false, delivered: ['in_app'], failed: [] })
    expect(fake.table('reporter_notifications')).toHaveLength(1)
    expect(fake.table('notification_deliveries')[0]).toMatchObject({ channel: 'in_app', status: 'sent' })
  })

  it('is idempotent per (report, type, channel) without a key', async () => {
    const fake = db()
    await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'fixed', payload)
    const again = await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'fixed', payload)
    expect(again.duplicate).toEqual(['in_app'])
    expect(fake.table('reporter_notifications')).toHaveLength(1)
  })

  it('delivers every keyed row on one (report, type, channel) — the conflict lookup filters on the key', async () => {
    const fake = db()
    const a = await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'released', payload, { dedupeKey: 'rel-1' })
    const b = await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'released', payload, { dedupeKey: 'rel-2' })
    expect(a.delivered).toEqual(['in_app'])
    expect(b.delivered).toEqual(['in_app'])
    // Re-running the second one is a no-op, not an error (strictSingle would
    // raise PGRST116 if the lookup ignored dedupe_key).
    const b2 = await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'released', payload, { dedupeKey: 'rel-2' })
    expect(b2).toMatchObject({ duplicate: ['in_app'], failed: [] })
    expect(fake.table('reporter_notifications')).toHaveLength(2)
  })

  it('never stores category or severity', async () => {
    const fake = db()
    await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'classified', {
      message: n.buildNotificationMessage('classified', { category: 'bug', severity: 'high' }),
      category: 'bug',
      severity: 'high',
      reportId: REPORT,
    })
    const row = fake.table('reporter_notifications')[0]
    expect(row.payload).not.toHaveProperty('category')
    expect(row.payload).not.toHaveProperty('severity')
    expect(JSON.stringify(row.payload)).not.toMatch(/bug\/high|high/)
  })

  it('keeps low-value types in-app only even when email and push are on', async () => {
    const fake = db({
      reporter_notification_prefs: [
        { project_id: PROJECT, reporter_token_hash: OWNER, channels: { in_app: true, email: true, push: true }, notification_email: 'a@b.c' },
      ],
    })
    const res = await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'duplicate_linked', payload)
    expect(res.delivered).toEqual(['in_app'])
    expect(fake.table('notification_deliveries').map((d) => d.channel)).toEqual(['in_app'])
  })

  it('holds a reviewable message in review mode — nothing is sent, no ledger row', async () => {
    const fake = db({ project_settings: [{ project_id: PROJECT, reporter_updates_mode: 'review' }] })
    const res = await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'fixed', payload, { reviewable: true })
    expect(res.held).toBe(true)
    expect(fake.table('reporter_notifications')[0]).toMatchObject({ status: 'held' })
    expect(fake.table('notification_deliveries')).toHaveLength(0)
  })

  it('never holds a non-reviewable message (direct replies, the reporter’s own actions)', async () => {
    const fake = db({ project_settings: [{ project_id: PROJECT, reporter_updates_mode: 'review' }] })
    const res = await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'verified', payload)
    expect(res).toMatchObject({ held: false, delivered: ['in_app'] })
  })

  it('fails CLOSED when the review-mode setting can not be read: the message is held, not sent', async () => {
    const fake = failingTable(db(), 'project_settings')
    const res = await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'fixed', payload, { reviewable: true })
    expect(res.held).toBe(true)
    expect(fake.table('notification_deliveries')).toHaveLength(0)
  })
})

describe('followers', () => {
  it('owner and follower both get a row on the canonical report', async () => {
    const fake = db({
      reporter_report_follows: [{ report_id: REPORT, project_id: PROJECT, reporter_token_hash: FOLLOWER, source_report_id: 'r2' }],
    })
    await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'fixed', payload)
    const followers = await n.notifyFollowers(fake as never, PROJECT, REPORT, 'fixed', payload)
    expect(followers).toHaveLength(1)
    expect(followers[0].delivered).toEqual(['in_app'])
    const rows = fake.table('reporter_notifications')
    expect(rows.map((r) => r.reporter_token_hash).sort()).toEqual([FOLLOWER, OWNER])
    expect(rows.find((r) => r.reporter_token_hash === FOLLOWER)?.dedupe_key).toBe(n.followerDedupeKey(FOLLOWER, null))
  })
})

describe('status transitions', () => {
  const follow = { report_id: REPORT, project_id: PROJECT, reporter_token_hash: FOLLOWER, source_report_id: 'r2' }

  it('followers get a plain fix_started, never the owner’s points', async () => {
    const fake = db({ reporter_report_follows: [follow] })
    await statusNotify.notifyReportStatusTransition(fake as never, {
      projectId: PROJECT,
      reportId: REPORT,
      reporterTokenHash: OWNER,
      previousStatus: 'classified',
      newStatus: 'fixing',
    })
    const rows = fake.table('reporter_notifications')
    const owner = rows.find((r) => r.reporter_token_hash === OWNER)
    const follower = rows.find((r) => r.reporter_token_hash === FOLLOWER)
    expect(owner).toMatchObject({ notification_type: 'confirmed' })
    expect(follower).toMatchObject({ notification_type: 'fix_started' })
    expect(follower?.payload).not.toHaveProperty('points')
  })

  it.each([
    ['gave 80', 80, 'Your bug report was confirmed! +80 points', { points: 80 }],
    ['gave none, or gave them before', null, 'Your bug report was confirmed!', {}],
    ['is worth 0', 0, 'Your bug report was confirmed!', {}],
  ])('the notice names points only when this confirmation gave some: it %s', async (_name, given, message, points) => {
    const { awardReportPointsOnce } = await import('../../supabase/functions/_shared/reputation.ts')
    vi.mocked(awardReportPointsOnce).mockResolvedValueOnce(given)
    const fake = db()
    await statusNotify.notifyReportStatusTransition(fake as never, { projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, previousStatus: 'classified', newStatus: 'fixing' })
    expect(fake.table('reporter_notifications')[0]!.payload).toEqual({ message, reportId: REPORT, ...points })
  })

  it('a spam close sends nothing at all', async () => {
    const fake = db({ reporter_report_follows: [follow] })
    await statusNotify.notifyReportStatusTransition(fake as never, {
      projectId: PROJECT,
      reportId: REPORT,
      reporterTokenHash: OWNER,
      previousStatus: 'classified',
      newStatus: 'dismissed',
      closedReason: 'spam',
    })
    expect(fake.table('reporter_notifications')).toHaveLength(0)
  })

  it('a false alarm tells nobody and awards no points', async () => {
    const { awardReportPointsOnce } = await import('../../supabase/functions/_shared/reputation.ts')
    vi.mocked(awardReportPointsOnce).mockClear()
    const silent = db({ reporter_report_follows: [follow] })
    await statusNotify.notifyReportStatusTransition(silent as never, {
      projectId: PROJECT,
      reportId: REPORT,
      reporterTokenHash: 'site-audit',
      previousStatus: 'classified',
      newStatus: 'dismissed',
      closedReason: 'false_alarm',
    })
    expect(silent.table('reporter_notifications')).toHaveLength(0)
    expect(awardReportPointsOnce).not.toHaveBeenCalled()
  })

  describe('duplicate close — exactly one notice', () => {
    const CANONICAL = 'r-canonical'
    const grouped = {
      reports: [{ id: REPORT, project_id: PROJECT, report_group_id: 'g1' }],
      report_groups: [{ id: 'g1', canonical_report_id: CANONICAL }],
    }
    const close = (fake: FakeDb) =>
      statusNotify.notifyReportStatusTransition(fake as never, {
        projectId: PROJECT,
        reportId: REPORT,
        reporterTokenHash: OWNER,
        previousStatus: 'classified',
        newStatus: 'dismissed',
        closedReason: 'duplicate',
      })
    // reporter_notifications: unique (report_id, notification_type, dedupe_key) where dedupe_key is not null
    const dbWithNotifUnique = (seed: Record<string, Row[]>) =>
      makeFakeDb(
        { project_settings: [{ project_id: PROJECT, reporter_updates_mode: 'auto' }], ...seed },
        {
          autoId: true,
          strictSingle: true,
          uniques: {
            notification_deliveries: ['report_id', 'notification_type', 'channel', 'dedupe_key'],
            reporter_notifications: ['report_id', 'notification_type', 'dedupe_key'],
          },
        },
      )

    it('closed without prior grouping notice: one duplicate_linked, keyed by the canonical id, nothing for followers', async () => {
      const fake = dbWithNotifUnique({ ...grouped, reporter_report_follows: [follow] })
      await close(fake)
      const rows = fake.table('reporter_notifications')
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        reporter_token_hash: OWNER,
        notification_type: 'duplicate_linked',
        dedupe_key: CANONICAL,
      })
      expect(rows[0].payload).toMatchObject({ canonicalReportId: CANONICAL })
      expect(fake.table('notification_deliveries')[0]).toMatchObject({ channel: 'in_app', status: 'sent', dedupe_key: CANONICAL })
    })

    it('grouped first (the trigger already wrote the notice), then closed: still one row', async () => {
      const fake = dbWithNotifUnique({
        ...grouped,
        reporter_notifications: [
          { id: 'trig', report_id: REPORT, reporter_token_hash: OWNER, notification_type: 'duplicate_linked', status: 'sent', dedupe_key: CANONICAL, payload: {} },
        ],
      })
      await close(fake)
      expect(fake.table('reporter_notifications')).toHaveLength(1)
      expect(fake.table('reporter_notifications').some((r) => r.notification_type === 'dismissed')).toBe(false)
    })

    it('closing again is a no-op', async () => {
      const fake = dbWithNotifUnique(grouped)
      await close(fake)
      await close(fake)
      expect(fake.table('reporter_notifications')).toHaveLength(1)
    })

    describe('reopened in between (BL-306)', () => {
      const reopened = { ...grouped, reports: [{ ...grouped.reports[0], reopened_at: '2026-12-20T00:00:00Z' }] }
      /** What the database trigger writes, with now(): once per canonical report. */
      const byTrigger = (created_at: string) => ({ id: 'trig', report_id: REPORT, reporter_token_hash: OWNER, notification_type: 'duplicate_linked', status: 'sent', dedupe_key: CANONICAL, payload: {}, created_at })

      it('closed as a duplicate of the same report again: the reporter is told again, once', async () => {
        const fake = dbWithNotifUnique({ ...reopened, reporter_notifications: [byTrigger('2026-12-10T00:00:00Z')] })
        await close(fake)
        await close(fake)
        const rows = fake.table('reporter_notifications')
        expect(rows).toHaveLength(2)
        expect(rows[1]).toMatchObject({ notification_type: 'duplicate_linked', status: 'sent', payload: { canonicalReportId: CANONICAL } })
      })

      it('its first close as a duplicate comes after the reopening: the trigger told it, and nothing is added', async () => {
        const fake = dbWithNotifUnique({ ...reopened, reporter_notifications: [byTrigger('2026-12-20T00:00:01Z')] })
        await close(fake)
        expect(fake.table('reporter_notifications')).toHaveLength(1)
      })

      it('the same when the trigger could not write it: one notice, under the key the trigger uses', async () => {
        const fake = dbWithNotifUnique(reopened)
        await close(fake)
        expect(fake.table('reporter_notifications').map((r) => r.dedupe_key)).toEqual([CANONICAL])
      })
    })
  })

  it('holds pipeline messages in review mode', async () => {
    const fake = db({ project_settings: [{ project_id: PROJECT, reporter_updates_mode: 'review' }] })
    await statusNotify.notifyReportStatusTransition(fake as never, {
      projectId: PROJECT,
      reportId: REPORT,
      reporterTokenHash: OWNER,
      previousStatus: 'fixing',
      newStatus: 'fixed',
    })
    expect(fake.table('reporter_notifications')[0]).toMatchObject({ notification_type: 'fixed', status: 'held' })
  })

  const reopen = async (mode: 'auto' | 'review', previousStatus: string, byReporter?: boolean) => {
    const fake = db({ project_settings: [{ project_id: PROJECT, reporter_updates_mode: mode }] })
    await statusNotify.notifyReportStatusTransition(fake as never, { projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, previousStatus, newStatus: 'reopened', byReporter })
    return fake.table('reporter_notifications').map((r) => [r.notification_type, r.status])
  }

  it('a held reopening goes out when a person releases it', async () => {
    const fake = db({ project_settings: [{ project_id: PROJECT, reporter_updates_mode: 'review' }] })
    await statusNotify.notifyReportStatusTransition(fake as never, { projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, previousStatus: 'fixed', newStatus: 'reopened' })
    const res = await n.releaseHeldNotification(fake as never, { notificationId: fake.table('reporter_notifications')[0]!.id as string, projectId: PROJECT, releasedBy: 'u1' })
    expect(res).toMatchObject({ ok: true, type: 'reopened', result: { delivered: ['in_app'] } })
    expect(fake.table('reporter_notifications')[0]).toMatchObject({ status: 'sent', released_by: 'u1' })
  })

  it('a reopening waits in the Outbox in review mode, unless the reporter asked for it', async () => {
    expect(await reopen('review', 'fixed')).toEqual([['reopened', 'held']])
    expect(await reopen('review', 'dismissed', true)).toEqual([['reopened', 'sent']])
    expect(await reopen('auto', 'dismissed')).toEqual([['reopened', 'sent']])
  })

  it.each(['classified', 'triaged', 'fixing'])('no notice of a reopening for a report that was not closed (%s)', async (status) => {
    expect(await reopen('auto', status)).toEqual([])
  })
})

// ADR 0131 N4: a merged fix is not in the app yet. The merge says `merged`; `fixed` waits for Live.
describe('merged, then fixed once it is live', () => {
  const follow = { report_id: REPORT, project_id: PROJECT, reporter_token_hash: FOLLOWER, source_report_id: 'r2' }
  const keyed = (seed: Record<string, Row[]> = {}, mode: 'auto' | 'review' = 'auto') =>
    makeFakeDb(
      { project_settings: [{ project_id: PROJECT, reporter_updates_mode: mode }], ...seed },
      {
        autoId: true,
        strictSingle: true,
        uniques: {
          notification_deliveries: ['report_id', 'notification_type', 'channel', 'dedupe_key'],
          reporter_notifications: ['report_id', 'notification_type', 'dedupe_key'],
        },
      },
    )

  it('a fix merge sends `merged`, never `fixed`, to the owner and followers', async () => {
    const fake = keyed({ reporter_report_follows: [follow] })
    await statusNotify.notifyReportStatusTransition(fake as never, {
      projectId: PROJECT,
      reportId: REPORT,
      reporterTokenHash: OWNER,
      previousStatus: 'fixing',
      newStatus: 'fixed',
      via: 'fix_merge',
    })
    const rows = fake.table('reporter_notifications')
    expect(rows.map((r) => r.notification_type)).toEqual(['merged', 'merged'])
    expect((rows[0].payload as { message: string }).message).toBe("We merged a fix for your report. We'll tell you once it's in the app.")
    // In-app only: no email / push slot is claimed for it.
    expect(fake.table('notification_deliveries').every((d) => d.channel === 'in_app')).toBe(true)
  })

  it('a person marking it fixed by hand still sends `fixed`', async () => {
    const fake = keyed()
    await statusNotify.notifyReportStatusTransition(fake as never, {
      projectId: PROJECT,
      reportId: REPORT,
      reporterTokenHash: OWNER,
      previousStatus: 'fixing',
      newStatus: 'fixed',
    })
    expect(fake.table('reporter_notifications').map((r) => r.notification_type)).toEqual(['fixed'])
    // ADR 0139 / D14: a fix to try, never "fixed" before the reporter's answer.
    expect((fake.table('reporter_notifications')[0].payload as { message: string }).message).toBe(
      'The developer made a fix for your report. Does it work for you now?',
    )
  })

  // Promise health N4: a hand close while Mushi Mushi's shipped fix is not in the app yet told the
  // reporter "fixed" before it was live. It says `merged` now; fix-verifier's live notice follows.
  it('a person closing it as fixed while its shipped fix is not live yet sends `merged`', async () => {
    const shipped = new Date(Date.now() - 3_600_000).toISOString()
    const fake = keyed({ fix_attempts: [{ id: 'a1', report_id: REPORT, shipped_at: shipped, live_at: null }] })
    await statusNotify.notifyReportStatusTransition(fake as never, {
      projectId: PROJECT,
      reportId: REPORT,
      reporterTokenHash: OWNER,
      previousStatus: 'fixing',
      newStatus: 'fixed',
    })
    expect(fake.table('reporter_notifications').map((r) => r.notification_type)).toEqual(['merged'])
  })

  // 2027-01-02: of 394 questions "does it work for you?" 335 went to reports an agent had filed.
  describe('only people hear of a fix', () => {
    const KINDS: Array<[string, Row, boolean]> = [
      ['a person', { reporter_kind: 'end_user', source: 'widget' }, true],
      ['a signed-in person', { reporter_kind: 'end_user', source: 'widget', reporter_user_id: 'u1' }, true],
      ['a paid tester', { reporter_kind: 'tester', source: 'widget' }, true],
      ['a member of the team', { reporter_kind: 'operator', source: 'widget' }, true],
      ['a report from before the kind was stored', { reporter_kind: null, source: 'widget' }, true],
      ['nobody knows who', { reporter_kind: null, source: null }, true],
      ['an agent', { reporter_kind: 'agent', source: 'widget' }, false],
      ['an import of a backlog', { reporter_kind: null, source: 'widget', custom_metadata: { source: 'audit-loop' } }, false],
      ['an automatic check', { reporter_kind: 'machine', source: 'sentry' }, false],
    ]
    it.each(KINDS)('%s', async (_who, who, told) => {
      for (const via of ['fix_merge', undefined] as const) {
        const fake = keyed({ reports: [{ id: REPORT, status: 'fixed', reopened_at: null, custom_metadata: null, ...who }] })
        await statusNotify.notifyReportStatusTransition(fake as never, {
          projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, previousStatus: 'fixing', newStatus: 'fixed', via,
        })
        expect(fake.table('reporter_notifications').map((r) => r.notification_type)).toEqual(told ? [via ? 'merged' : 'fixed'] : [])
      }
    })

    it('a person who follows a report an agent filed is told, an agent that follows is not', async () => {
      const agent = { reporter_kind: 'agent', source: 'widget', custom_metadata: null }
      const fake = keyed({
        reports: [{ id: REPORT, status: 'fixed', reopened_at: null, ...agent }, { id: 'r2', reporter_kind: 'end_user', source: 'widget', custom_metadata: null }, { id: 'r3', ...agent }],
        reporter_report_follows: [follow, { ...follow, reporter_token_hash: 'rk1_agent_2', source_report_id: 'r3' }],
      })
      await statusNotify.notifyReportStatusTransition(fake as never, {
        projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, previousStatus: 'fixing', newStatus: 'fixed', via: 'fix_merge',
      })
      await statusNotify.notifyReporterFixReached(fake as never, { projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, reason: 'live', followersOnly: true })
      expect(fake.table('reporter_notifications').map((r) => [r.reporter_token_hash, r.notification_type])).toEqual([[FOLLOWER, 'merged'], [FOLLOWER, 'fixed']])
    })

    it('a close without a fix still answers as before', async () => {
      const fake = keyed({ reports: [{ id: REPORT, status: 'dismissed', reopened_at: null, reporter_kind: 'agent', source: 'widget', custom_metadata: null }] })
      await statusNotify.notifyReportStatusTransition(fake as never, {
        projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, previousStatus: 'new', newStatus: 'dismissed', closedReason: 'wont_fix',
      })
      expect(fake.table('reporter_notifications').map((r) => r.notification_type)).toEqual(['dismissed'])
    })
  })

  it('a person closing it as fixed once its fix is live sends `fixed`', async () => {
    const at = new Date(Date.now() - 3_600_000).toISOString()
    const fake = keyed({ fix_attempts: [{ id: 'a1', report_id: REPORT, shipped_at: at, live_at: at }] })
    await statusNotify.notifyReportStatusTransition(fake as never, {
      projectId: PROJECT,
      reportId: REPORT,
      reporterTokenHash: OWNER,
      previousStatus: 'fixing',
      newStatus: 'fixed',
    })
    expect(fake.table('reporter_notifications').map((r) => r.notification_type)).toEqual(['fixed'])
  })

  it('fixedNoticeType: merge or a fix still on its way says merged', () => {
    expect(statusNotify.fixedNoticeType('fix_merge', null)).toBe('merged')
    expect(statusNotify.fixedNoticeType(undefined, 'checking')).toBe('merged')
    expect(statusNotify.fixedNoticeType(undefined, 'live')).toBe('fixed')
    expect(statusNotify.fixedNoticeType(undefined, 'unproven')).toBe('fixed')
    expect(statusNotify.fixedNoticeType(undefined, null)).toBe('fixed')
  })

  it('the live notice reaches the owner and followers exactly once', async () => {
    const fake = keyed({ reporter_report_follows: [follow] })
    const notice = { projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, reason: 'live' as const }
    await statusNotify.notifyReporterFixReached(fake as never, notice)
    await statusNotify.notifyReporterFixReached(fake as never, notice)
    await statusNotify.notifyReporterFixReached(fake as never, { ...notice, reason: 'unproven' })
    const rows = fake.table('reporter_notifications')
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.notification_type)).toEqual(['fixed', 'fixed'])
    expect(rows.find((r) => r.reporter_token_hash === OWNER)).toMatchObject({ dedupe_key: 'shipped' })
    expect((rows[0].payload as { message: string }).message).toBe('A fix is now in the app — does it work for you?')
  })

  it('in review mode the live notice is held once, not once per tick', async () => {
    const fake = keyed({}, 'review')
    const notice = { projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, reason: 'unproven' as const }
    await statusNotify.notifyReporterFixReached(fake as never, notice)
    await statusNotify.notifyReporterFixReached(fake as never, notice)
    const rows = fake.table('reporter_notifications')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ notification_type: 'fixed', status: 'held', dedupe_key: 'shipped' })
    expect((rows[0].payload as { message: string }).message).toBe('A fix for your report was merged 7 days ago. Tap to tell us if it works for you.')
  })
})

// A bug that comes back is a new round: its reporter hears each real change of it, once.
describe('after a reopening', () => {
  const FIRST = '2026-12-01T00:00:00.000Z'
  const AGAIN = '2026-12-05T00:00:00.000Z'
  const start = (mode: 'auto' | 'review' = 'auto', seed: Record<string, Row[]> = {}) => {
    const fake = db({
      project_settings: [{ project_id: PROJECT, reporter_updates_mode: mode }],
      reports: [{ id: REPORT, project_id: PROJECT, status: 'classified', reopened_at: null, reporter_token_hash: OWNER }],
      ...seed,
    })
    const move = async (newStatus: string, over: Record<string, unknown> = {}) => {
      const row = fake.table('reports')[0]
      const previousStatus = row.status as string
      row.status = newStatus
      if (newStatus === 'reopened') row.reopened_at = row.reopened_at ? AGAIN : FIRST
      await statusNotify.notifyReportStatusTransition(fake as never, { projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, previousStatus, newStatus, ...over })
      return previousStatus
    }
    const rows = () => fake.table('reporter_notifications').map((r) => [r.notification_type, r.status])
    return { fake, move, rows }
  }

  it.each(['fixed', 'dismissed'])('the second "%s" and the second "reopened" are sent too; the first round keeps no key', async (closed) => {
    const { fake, move, rows } = start('auto', { reporter_report_follows: [{ report_id: REPORT, project_id: PROJECT, reporter_token_hash: FOLLOWER, source_report_id: 'r2' }] })
    for (const s of [closed, 'reopened', closed, 'reopened', closed]) await move(s)
    const own = fake.table('reporter_notifications').filter((r) => r.reporter_token_hash === OWNER)
    expect(own.map((r) => [r.notification_type, r.dedupe_key])).toEqual([
      [closed, null],
      ['reopened', `round:${Date.parse(FIRST)}`],
      [closed, `round:${Date.parse(FIRST)}`],
      ['reopened', `round:${Date.parse(AGAIN)}`],
      [closed, `round:${Date.parse(AGAIN)}`],
    ])
    expect(rows()).toHaveLength(5 + 3) // the follower hears each close
  })

  it('two paths that report the same change still send it once', async () => {
    const { fake, move, rows } = start()
    for (const s of ['fixed', 'reopened', 'fixed']) await move(s)
    await statusNotify.notifyReportStatusTransition(fake as never, { projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, previousStatus: 'reopened', newStatus: 'fixed' })
    expect(rows().map((r) => r[0])).toEqual(['fixed', 'reopened', 'fixed'])
  })

  it('a second merge says "merged" again, and its live notice "fixed" again, once', async () => {
    const { fake, move, rows } = start()
    const live = (reopenedAt?: string) => statusNotify.notifyReporterFixReached(fake as never, { projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, reason: 'live', reopenedAt })
    await move('fixed', { via: 'fix_merge' })
    await live()
    await move('reopened')
    await move('fixed', { via: 'fix_merge' })
    await live(FIRST)
    await live(FIRST)
    expect(rows().map((r) => r[0])).toEqual(['merged', 'fixed', 'reopened', 'merged', 'fixed'])
  })

  it('the notices of a second round give no points of their own', async () => {
    const { awardReportPointsOnce } = await import('../../supabase/functions/_shared/reputation.ts')
    vi.mocked(awardReportPointsOnce).mockClear()
    const { fake, move, rows } = start()
    fake.table('reports')[0].status = 'fixed'
    await move('reopened')
    await statusNotify.notifyReporterFixReached(fake as never, { projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, reason: 'live', reopenedAt: FIRST })
    expect(rows().map((r) => r[0])).toEqual(['reopened', 'fixed'])
    expect(awardReportPointsOnce).not.toHaveBeenCalled()
  })

  // Asked each time; the database remembers which report paid (report-point-awards.runtime.test.ts).
  it('each time a report is fixed the award is asked for by report, so the second one can be refused', async () => {
    const { awardReportPointsOnce } = await import('../../supabase/functions/_shared/reputation.ts')
    vi.mocked(awardReportPointsOnce).mockClear()
    const { move } = start()
    for (const s of ['fixed', 'reopened', 'fixed']) await move(s)
    expect(vi.mocked(awardReportPointsOnce).mock.calls.map((c) => c.slice(1))).toEqual([[PROJECT, REPORT, 'fixed'], [PROJECT, REPORT, 'fixed']])
  })

  it('a "fixed" still in the Outbox or in the daily email is withdrawn, and does not block the next one', async () => {
    const { fake, move, rows } = start('review')
    await move('fixed')
    fake.table('notification_deliveries').push(
      { id: 'd1', report_id: REPORT, notification_type: 'fixed', channel: 'email', status: 'deferred' },
      { id: 'd2', report_id: REPORT, notification_type: 'comment_reply', channel: 'email', status: 'deferred' },
      { id: 'd3', report_id: 'other', notification_type: 'fixed', channel: 'email', status: 'deferred' },
    )
    await move('reopened')
    await move('fixed')
    expect(rows()).toEqual([['fixed', 'discarded'], ['reopened', 'held'], ['fixed', 'held']])
    expect(fake.table('notification_deliveries').map((d) => d.status)).toEqual(['skipped', 'deferred', 'deferred'])
  })

  it('a late "fixed" is not sent once the report is open again', async () => {
    const { fake, move, rows } = start()
    const before = await move('fixed')
    await move('reopened')
    await statusNotify.notifyReportStatusTransition(fake as never, { projectId: PROJECT, reportId: REPORT, reporterTokenHash: OWNER, previousStatus: before, newStatus: 'fixed' })
    expect(rows().map((r) => r[0])).toEqual(['fixed', 'reopened'])
  })

  // Sentry, a scan or the reporter's own "still broken" reopen without coming through the notice.
  it.each([
    ['fixed', { status: 'reopened', reopened_at: '2099-01-01T00:00:00Z' }],
    ['fixed', { status: 'fixed', reopened_at: '2099-01-01T00:00:00Z' }],
    ['reopened', { status: 'fixed', reopened_at: FIRST }],
  ] as const)('releasing a held "%s" that is out of date sends nothing (%o)', async (type, now) => {
    const { fake, move } = start('review')
    await move('fixed')
    if (type === 'reopened') await move('reopened')
    Object.assign(fake.table('reports')[0], now)
    const held = fake.table('reporter_notifications').find((r) => r.notification_type === type)!
    held.created_at = '2026-12-10T00:00:00Z'
    const res = await n.releaseHeldNotification(fake as never, { notificationId: held.id as string, projectId: PROJECT, releasedBy: 'u1' })
    expect(res).toMatchObject({ ok: false, code: 'NOT_HELD', message: expect.stringContaining('was discarded and not sent') })
    expect(held.status).toBe('discarded')
    expect(fake.table('notification_deliveries')).toHaveLength(0)
  })

  it('releasing a held "fixed" of this round sends it', async () => {
    const { fake, move } = start('review')
    for (const s of ['fixed', 'reopened', 'fixed']) await move(s)
    const held = fake.table('reporter_notifications')[2]
    held.created_at = '2026-12-10T00:00:00Z'
    expect(await n.releaseHeldNotification(fake as never, { notificationId: held.id as string, projectId: PROJECT, releasedBy: 'u1' })).toMatchObject({ ok: true, type: 'fixed' })
  })
})

describe('Outbox', () => {
  it('release flips held → sent once, then stamps the in-app ledger', async () => {
    const fake = db({ project_settings: [{ project_id: PROJECT, reporter_updates_mode: 'review' }] })
    await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'fixed', payload, { reviewable: true })
    const id = fake.table('reporter_notifications')[0].id as string

    const first = await n.releaseHeldNotification(fake as never, { notificationId: id, projectId: PROJECT, releasedBy: 'u1', bodyOverride: 'Fixed for you!' })
    expect(first.ok && first.result.delivered).toEqual(['in_app'])
    expect(fake.table('reporter_notifications')[0]).toMatchObject({ status: 'sent', body_override: 'Fixed for you!', released_by: 'u1' })
    expect(fake.table('notification_deliveries')[0]).toMatchObject({ channel: 'in_app', status: 'sent' })

    const second = await n.releaseHeldNotification(fake as never, { notificationId: id, projectId: PROJECT, releasedBy: 'u1' })
    expect(second).toMatchObject({ ok: false, code: 'NOT_HELD' })
  })

  it('discard hides it for good; another project can not touch it', async () => {
    const fake = db({ project_settings: [{ project_id: PROJECT, reporter_updates_mode: 'review' }] })
    await n.createNotification(fake as never, PROJECT, REPORT, OWNER, 'dismissed', payload, { reviewable: true })
    const id = fake.table('reporter_notifications')[0].id as string
    expect(await n.discardHeldNotification(fake as never, { notificationId: id, projectId: 'other', discardedBy: null })).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(await n.discardHeldNotification(fake as never, { notificationId: id, projectId: PROJECT, discardedBy: null })).toMatchObject({ ok: true })
    expect(fake.table('reporter_notifications')[0].status).toBe('discarded')
  })
})

describe('reporter-notify-fanout', () => {
  // PostgREST coerces the string id for the bigint column; the fake compares strictly.
  const comment = { id: '42', report_id: REPORT, project_id: PROJECT, author_kind: 'admin', visible_to_reporter: true }
  const report = { id: REPORT, project_id: PROJECT, reporter_token_hash: OWNER }

  it('stamps in_app sent only because the trigger row exists, and never inserts a second row', async () => {
    const fake = db({
      report_comments: [comment],
      reports: [report],
      reporter_notifications: [
        { id: 'n1', report_id: REPORT, reporter_token_hash: OWNER, notification_type: 'comment_reply', status: 'sent', dedupe_key: '42', payload: { message: 'hi' } },
      ],
    })
    const out = await fanout.fanOutCommentNotification(fake as never, '42')
    expect(out).toMatchObject({ ok: true, type: 'comment_reply' })
    expect(fake.table('reporter_notifications')).toHaveLength(1)
    expect(fake.table('notification_deliveries')[0]).toMatchObject({ channel: 'in_app', status: 'sent', dedupe_key: '42' })
  })

  it('reports IN_APP_ROW_MISSING instead of stamping a delivery that did not happen', async () => {
    const fake = db({ report_comments: [comment], reports: [report] })
    const out = await fanout.fanOutCommentNotification(fake as never, '42')
    expect(out).toMatchObject({ ok: false, code: 'IN_APP_ROW_MISSING' })
    expect(fake.table('notification_deliveries')).toHaveLength(0)
  })

  it('skips internal notes and token-less reports', async () => {
    const internal = db({ report_comments: [{ ...comment, visible_to_reporter: false }], reports: [report] })
    expect(await fanout.fanOutCommentNotification(internal as never, '42')).toMatchObject({ ok: true, skipped: 'not_reporter_visible' })
    const tokenless = db({ report_comments: [comment], reports: [{ ...report, reporter_token_hash: null }] })
    expect(await fanout.fanOutCommentNotification(tokenless as never, '42')).toMatchObject({ ok: true, skipped: 'no_reporter' })
  })

  it('rejects a malformed trigger body', () => {
    expect(fanout.parseFanoutBody({ comment_id: 7 })).toEqual({ commentId: '7' })
    expect(fanout.parseFanoutBody({ comment_id: '7' })).toEqual({ commentId: '7' })
    expect(fanout.parseFanoutBody({ comment_id: '7; drop' })).toBeNull()
    expect(fanout.parseFanoutBody(null)).toBeNull()
  })
})

describe('DB contract', () => {
  const migrations = resolve(HERE, '../../supabase/migrations')
  const v2 = readFileSync(resolve(migrations, '20261002120100_reporter_notifications_v2.sql'), 'utf8')
  // The newest definition wins: 20261213200000 re-creates the CHECK with 'merged' (ADR 0131 N4).
  const merged = readFileSync(resolve(migrations, '20261213200000_reporter_merged_notice.sql'), 'utf8')
  const trigger = readFileSync(resolve(migrations, '20261002120200_reporter_comments_fanout_v2.sql'), 'utf8')
  const typesIn = (block: string) => new Set([...block.split(');')[0].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]))
  const v2Allowed = typesIn(v2.split('reporter_notifications_type_check')[2] ?? '')
  const allowed = typesIn(merged.split('add constraint reporter_notifications_type_check')[1] ?? '')

  it('the newest CHECK only widens the one before it', () => {
    for (const type of v2Allowed) expect(allowed, type).toContain(type)
    expect(allowed).toContain('merged')
  })

  it('the type CHECK allows every type createNotification can write', () => {
    for (const type of n.NOTIFICATION_TYPES) expect(allowed, type).toContain(type)
  })

  it('the type CHECK allows every type the SQL triggers write', () => {
    for (const type of ['comment_reply', 'info_requested', 'duplicate_linked']) {
      expect(trigger).toContain(`'${type}'`)
      expect(allowed, type).toContain(type)
    }
  })

  it('keeps every type production already holds', () => {
    // From prod (2026-10-02): reporter_notifications has classified, confirmed, points_awarded.
    for (const type of ['classified', 'confirmed', 'points_awarded']) expect(allowed).toContain(type)
  })

  it('the trigger never lets a fan-out failure roll back the reply', () => {
    expect(trigger).toMatch(/perform mushi\.edge_function_post\([\s\S]*?exception when others then\s+raise warning/)
  })
})
