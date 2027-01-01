/**
 * FILE: packages/server/src/__tests__/bug-notices.test.ts
 * PURPOSE: What a phone is told and when (ADR 0159): only what is new in "Needs you", one notice per
 *          bug, several as one, none in quiet hours (critical bugs if the person lets them), and nothing
 *          old on the first look or after a failed read.
 */
import { describe, expect, it } from 'vitest'
import type { FixQueueRow } from '../../supabase/functions/_shared/fix-queue.ts'
import { MAX_TOLD, isQuietHour, noticeItems, noticeText, planNotices, type NoticeItem, type NoticeSettings } from '../../supabase/functions/_shared/bug-notices.ts'

const NOON = new Date('2026-12-24T12:00:00Z')
const settings = (over: Partial<NoticeSettings> = {}): NoticeSettings => ({
  serious: true,
  ready: true,
  stuck: true,
  critical_at_night: false,
  time_zone: 'UTC',
  quiet_from: 22,
  quiet_to: 8,
  last_sent_at: null,
  told: {},
  ...over,
})
const row = (id: string, state: string, over: Partial<FixQueueRow> = {}): FixQueueRow => ({
  report_id: id,
  title: `Bug ${id}`,
  severity: 'high',
  bug_state: { state, label: '', line: '', action: { kind: 'none', label: '' }, fix_offered: true },
  attempt: state === 'diagnosed' ? null : { id: `a-${id}` },
  at: null,
  ...over,
})
const items = (...rows: FixQueueRow[]): NoticeItem[] => noticeItems('p1', 'Shop', rows)
const later = (h: number) => new Date(NOON.getTime() + h * 3_600_000)

const CRITICAL = { severity: 'critical' }
const ids = (list: readonly NoticeItem[]) => list.map((i) => i.report_id)

describe('planNotices', () => {
  it('tells nothing on the first look, however much is there, and then only what is new', () => {
    const old = items(row('1', 'ready_to_review'), row('2', 'fix_failed'), row('3', 'diagnosed', CRITICAL))
    const first = planNotices(settings({ told: null }), old, NOON)
    expect(first.batch).toEqual([])
    const more = [...old, ...items(row('4', 'ready_to_review'))]
    const next = planNotices(settings({ told: first.told }), more, later(1))
    expect(ids(next.batch)).toEqual(['4'])
    expect(planNotices(settings({ told: next.told }), more, later(9)).batch).toEqual([])
    // It reached no device: the memory without it, so it is still news.
    expect(ids(planNotices(settings({ told: next.known }), more, later(9)).batch)).toEqual(['4'])
  })

  it('ten fixes within two hours are at most two notices: the first at once, the rest together', () => {
    const ten = Array.from({ length: 10 }, (_, i) => row(String(i), 'ready_to_review'))
    expect(rounds(settings(), NOON, 24, (tick) => items(...ten.slice(0, tick + 1)))).toEqual([1, 9])
  })

  it('a critical bug waits ten minutes at most, and several of them are one more notice', () => {
    const five = Array.from({ length: 5 }, (_, i) => row(String(i), 'diagnosed', CRITICAL))
    expect(rounds(settings(), NOON, 6, (tick) => items(...five.slice(0, tick * 3 + 1)))).toEqual([1, 4])
    // It takes along what waits, so the person looks at the phone once.
    const plan = planNotices(settings({ last_sent_at: later(-1).toISOString() }), items(row('1', 'ready_to_review'), row('2', 'diagnosed', CRITICAL)), NOON)
    expect(ids(plan.batch)).toEqual(['2', '1'])
  })

  it('quiet hours hold critical bugs too; the first round after them sends one notice for all that waited', () => {
    const all = items(row('1', 'ready_to_review'), row('2', 'diagnosed', CRITICAL), row('3', 'fix_failed'))
    const night = planNotices(settings(), all, new Date('2026-12-24T23:30:00Z'))
    expect(night.batch).toEqual([])
    const morning = planNotices(settings({ told: night.told }), all, new Date('2026-12-25T08:01:00Z'))
    expect(ids(morning.batch).sort()).toEqual(['1', '2', '3'])
  })

  it('a person who lets critical bugs through at night gets those and nothing else', () => {
    const s = settings({ critical_at_night: true })
    const all = items(row('1', 'ready_to_review'), row('2', 'diagnosed', CRITICAL))
    const night = planNotices(s, all, new Date('2026-12-24T23:30:00Z'))
    expect(ids(night.batch)).toEqual(['2'])
    expect(ids(planNotices({ ...s, told: night.told }, all, new Date('2026-12-25T08:01:00Z')).batch)).toEqual(['1'])
  })

  it('a kind that is switched off is never told, and switching it on brings no old news', () => {
    const plan = planNotices(settings({ ready: false }), items(row('1', 'ready_to_review'), row('2', 'fix_failed')), NOON)
    expect(ids(plan.batch)).toEqual(['2'])
    expect(planNotices(settings({ told: plan.told }), items(row('1', 'ready_to_review')), later(5)).batch).toEqual([])
  })

  it('a read that came back empty once does not announce everything again', () => {
    const known = planNotices(settings({ told: null }), items(row('1', 'ready_to_review')), NOON).told
    const empty = planNotices(settings({ told: known }), [], later(0.1)).told
    expect(planNotices(settings({ told: empty }), items(row('1', 'ready_to_review')), later(0.2)).batch).toEqual([])
    // Gone for days: forgotten.
    expect(planNotices(settings({ told: empty }), [], later(24 * 4)).told).toEqual({})
  })

  it('the memory has an upper limit: the longest gone go first, and nothing is told that could not be kept', () => {
    const yesterday = Object.fromEntries(Array.from({ length: MAX_TOLD }, (_, i) => [`ready:old-${i}`, '2026-12-23']))
    const plan = planNotices(settings({ told: yesterday }), items(row('new', 'ready_to_review')), NOON)
    expect(ids(plan.batch)).toEqual(['new'])
    expect(Object.keys(plan.told)).toHaveLength(MAX_TOLD)
    expect(plan.told['ready:a-new']).toBe('2026-12-24')
    const many = Array.from({ length: MAX_TOLD + 5 }, (_, i) => row(String(i), 'ready_to_review'))
    const first = planNotices(settings({ told: null }), items(...many), NOON)
    expect(Object.keys(first.told)).toHaveLength(MAX_TOLD)
    expect(planNotices(settings({ told: first.told }), items(...many), later(3)).batch).toEqual([])
  })

  it('another report of a serious bug is no news; a new fix of the same bug is', () => {
    const told = planNotices(settings({ told: null }), items(row('1', 'diagnosed', { group_id: 'g' }), row('9', 'fix_failed')), NOON).told
    expect(planNotices(settings({ told }), items(row('2', 'diagnosed', { group_id: 'g' })), later(1)).batch).toEqual([])
    expect(planNotices(settings({ told }), items(row('9', 'fix_failed', { attempt: { id: 'second' } })), later(1)).batch).toHaveLength(1)
  })
})

/** One round every five minutes; how many bugs each notice held. */
function rounds(start: NoticeSettings, from: Date, ticks: number, at: (tick: number) => NoticeItem[]): number[] {
  let s = start
  const sent: number[] = []
  for (let tick = 0; tick <= ticks; tick++) {
    const now = new Date(from.getTime() + tick * 5 * 60_000)
    const plan = planNotices(s, at(tick), now)
    if (plan.batch.length > 0) sent.push(plan.batch.length)
    s = { ...s, told: plan.told, last_sent_at: plan.batch.length > 0 ? now.toISOString() : s.last_sent_at }
  }
  return sent
}

describe('a bug Mushi stopped trying on', () => {
  it('is told as a decision, never as a serious or a critical bug nobody looked at', () => {
    const [item] = items(row('1', 'diagnosed', { ...CRITICAL, stopped_trying: true, attempt: { id: 'a-1' } }))
    expect(item).toMatchObject({ key: 'stuck:a-1', kind: 'stuck', urgent: false })
    expect(noticeText([item!]).title).toBe('A bug needs your decision in Shop')
  })
})

describe('isQuietHour', () => {
  it("reads the person's own clock, over midnight or not", () => {
    const at = new Date('2026-12-24T14:00:00Z')
    expect(isQuietHour({ time_zone: 'Asia/Tokyo', quiet_from: 22, quiet_to: 8 }, at)).toBe(true)
    expect(isQuietHour({ time_zone: 'Europe/Berlin', quiet_from: 22, quiet_to: 8 }, at)).toBe(false)
    expect(isQuietHour({ time_zone: 'Europe/Berlin', quiet_from: 13, quiet_to: 16 }, at)).toBe(true)
    expect(isQuietHour({ time_zone: 'UTC', quiet_from: 0, quiet_to: 0 }, at)).toBe(false)
  })
})

describe('noticeText', () => {
  it('one bug: which app, the bug, and a tap opens it', () => {
    expect(noticeText(items(row('1', 'diagnosed')))).toEqual({ title: 'Serious bug in Shop', body: 'Bug 1', url: '/reports/1?project=p1', tag: 'bug-1', quotesBug: true })
    expect(noticeText(items(row('1', 'diagnosed', CRITICAL))).title).toBe('Critical bug in Shop')
    expect(noticeText(items(row('1', 'ready_to_review'))).title).toBe('A fix is ready in Shop')
    expect(noticeText(items(row('1', 'fix_failed'))).title).toBe('A fix failed in Shop')
    expect(noticeText(items(row('1', 'needs_you'))).title).toBe('A bug needs your decision in Shop')
  })

  it('several of one app open its Needs you; of several apps, the Apps page', () => {
    const shop = items(row('1', 'diagnosed'), row('2', 'ready_to_review'), row('3', 'ready_to_review'))
    expect(noticeText(shop)).toMatchObject({ title: '3 things need you in Shop', body: '1 serious bug, 2 fixes ready', url: '/fixes?project=p1', tag: 'needs-you' })
    expect(noticeText([...shop, ...items(row('5', 'diagnosed', CRITICAL))]).body).toBe('1 critical bug, 1 serious bug, 2 fixes ready')
    const both = [...shop, ...noticeItems('p2', 'Blog', [row('4', 'fix_failed')])]
    expect(noticeText(both)).toMatchObject({ title: '4 things need you', body: '1 serious bug, 2 fixes ready, 1 fix stuck. Shop 3, Blog 1', url: '/portfolio' })
  })
})
