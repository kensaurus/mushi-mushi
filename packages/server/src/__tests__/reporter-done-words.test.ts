/**
 * A reporter never hears "fixed" before the fix is confirmed (ADR 0139, decision D14, 2026-12-09).
 *
 * Promise health N4 counted reporters told "fixed" before the fix was live (3 of 39 in 30 days):
 * all three heard "The bug you reported has been fixed!" when a fold agent shipped their fix,
 * minutes before it was live, from code that predates the merged / fixed split. A person marking
 * a report fixed by hand still sent those words on 2026-12-09. Only the reporter's own "it works"
 * (status `verified`) or another E4 route confirms a fix; every message before that says a fix is
 * on its way, in the app, or ready to try.
 *
 * Runs the real builders for every notice type but `verified`, the email subjects for each reason,
 * and the server's timeline copy (pinned to core's by reporter-loop-copy.test.ts; core's own
 * guard, reporter-ui-done-words.test.ts, covers every locale).
 * A project's own `reporter_templates` text is the operator's and is not checked.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/email.ts', () => ({ sendTransactionalEmail: vi.fn(async () => ({ ok: true })) }))
vi.mock('../../supabase/functions/_shared/web-push.ts', () => ({ getVapidConfig: () => null, sendWebPushToSubscription: vi.fn() }))

import { fixNoticeMessage } from '../../supabase/functions/_shared/reporter-fix-notice.ts'
import { reporterUpdateSubject } from '../../supabase/functions/_shared/reporter-email.ts'
import { REPORTER_COPY_EN, buildReporterTimeline, renderReporterEventText, reporterSafePayload, type ReporterTimelineKind } from '../../supabase/functions/_shared/reporter-copy.ts'

type Notifications = typeof import('../../supabase/functions/_shared/notifications.ts')
let n: Notifications
beforeAll(async () => {
  n = await import('../../supabase/functions/_shared/notifications.ts')
})

/** "Fixed" as a claim. "Fix", "a fix is ready", "fix merged" name the change, not the outcome. */
const DONE = /\bfixed\b|\bresolved\b/i

describe('no reporter message says "fixed" before it is confirmed', () => {
  it('every notice type but verified', () => {
    for (const type of n.NOTIFICATION_TYPES) {
      if (type === 'verified') continue
      expect(n.buildNotificationMessage(type, { points: 25, version: '1.4.0' }), type).not.toMatch(DONE)
    }
  })

  it('the live and 7-day notices', () => {
    expect(fixNoticeMessage('live')).toBe('A fix is now in the app — does it work for you?')
    expect(fixNoticeMessage('unproven')).not.toMatch(DONE)
  })

  it('a fix marked done by hand', () => {
    expect(n.buildNotificationMessage('fixed', {})).toBe('The developer made a fix for your report. Does it work for you now?')
  })

  it('every email subject but verified', () => {
    for (const type of n.NOTIFICATION_TYPES) {
      if (type === 'verified') continue
      for (const reason of [undefined, 'live', 'unproven'] as const) {
        expect(reporterUpdateSubject(type, reason), `${type}/${reason}`).not.toMatch(DONE)
      }
    }
  })

  it('every timeline event but verified, for each reason a fix notice went', () => {
    for (const kind of Object.keys(REPORTER_COPY_EN.timeline) as ReporterTimelineKind[]) {
      if (kind === 'verified') continue
      for (const fixReason of [null, 'live', 'unproven']) {
        expect(renderReporterEventText(kind, { version: '1.4.0', fixReason }), `${kind}/${fixReason}`).not.toMatch(DONE)
      }
    }
  })

  // Lead 2026-12-09: the timeline's `fixed` entry carries why its notice went, with the notice's own words.
  it('the fixed timeline entry says what its notice said, per case', () => {
    const row = (payload: Record<string, unknown>) => ({ id: 'n1', report_id: 'r1', notification_type: 'fixed', payload: { reportId: 'r1', message: 'stored', ...payload }, created_at: '2026-12-09T00:00:00Z' })
    const timeline = buildReporterTimeline({
      reportCreatedAt: '2026-12-01T00:00:00Z',
      notifications: [row({ fixReason: 'live' }), row({ fixReason: 'unproven' }), row({})],
      comments: [],
    }).filter((t) => t.kind === 'fixed')
    expect(timeline.map((t) => [t.text, t.fix_reason])).toEqual([
      [fixNoticeMessage('live'), 'live'],
      [fixNoticeMessage('unproven'), 'unproven'],
      [n.buildNotificationMessage('fixed', {}), undefined],
    ])
    expect(reporterSafePayload(row({ fixReason: 'live' }))).toMatchObject({ message: fixNoticeMessage('live'), fixReason: 'live' })
  })
})
