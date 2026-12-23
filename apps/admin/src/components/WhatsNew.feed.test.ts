/**
 * The "What's new" popover fetches public/changelog.json and silently shows
 * nothing when it fails to parse, so a broken feed never surfaces in the UI.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { settledLastSeen, unreadOf } from './WhatsNew'

describe('public/changelog.json', () => {
  it('parses, and every entry has a unique id and a date', () => {
    const raw = readFileSync(join(__dirname, '../../public/changelog.json'), 'utf8')
    const feed = JSON.parse(raw) as { entries: Array<{ id?: string; date?: string }> }
    expect(feed.entries.length).toBeGreaterThan(0)
    for (const e of feed.entries) {
      expect(e.id).toBeTruthy()
      expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
    expect(new Set(feed.entries.map((e) => e.id)).size).toBe(feed.entries.length)
  })

  it('no entry is dated after today, and the feed is newest first', () => {
    // The unread dot compares dates: a future date hides every later entry from people who opened it.
    // Today is the latest calendar date anywhere (UTC+14), as in scripts/whats-new-dates.mjs.
    const today = new Date(Date.now() + 14 * 3600 * 1000).toISOString().slice(0, 10)
    const raw = readFileSync(join(__dirname, '../../public/changelog.json'), 'utf8')
    const feed = JSON.parse(raw) as { entries: Array<{ id: string; date: string }> }
    expect(feed.entries.filter((e) => e.date > today).map((e) => e.id)).toEqual([])
    const outOfOrder = feed.entries.filter((e, i) => i > 0 && e.date > feed.entries[i - 1]!.date).map((e) => e.id)
    expect(outOfOrder).toEqual([])
  })
})

describe('upgrade notes (scripts/check-behaviour-change-note.mjs)', () => {
  it('every upgrade block says what changes, how it defaults and how to turn it off', () => {
    const raw = readFileSync(join(__dirname, '../../public/changelog.json'), 'utf8')
    const feed = JSON.parse(raw) as { entries: Array<{ id: string; upgrade?: { change?: unknown; default?: unknown; turnOff?: unknown } }> }
    for (const e of feed.entries.filter((x) => x.upgrade)) {
      expect(typeof e.upgrade!.change === 'string' && (e.upgrade!.change as string).length >= 10, `${e.id} change`).toBe(true)
      expect(['safer', 'opt-in', 'unchanged', 'applies'], `${e.id} default`).toContain(e.upgrade!.default)
      expect(typeof e.upgrade!.turnOff === 'string' && (e.upgrade!.turnOff as string).length >= 10, `${e.id} turnOff`).toBe(true)
    }
  })
})

describe('unreadOf', () => {
  const feed = [{ date: '2026-12-08' }, { date: '2026-12-07' }, { date: '2026-12-06' }]
  it('counts entries newer than the last one seen', () => {
    expect(unreadOf(feed, '2026-12-06')).toEqual({ hasUnread: true, unreadCount: 2 })
    expect(unreadOf(feed, '2026-12-08')).toEqual({ hasUnread: false, unreadCount: 0 })
    expect(unreadOf(feed, null)).toEqual({ hasUnread: true, unreadCount: 3 })
  })
})

describe('settledLastSeen', () => {
  const feed2 = [{ date: '2026-12-08' }, { date: '2026-12-07' }, { date: '2026-12-06' }]
  it('a last-seen date stored from a future-dated feed is brought back to the newest entry', () => {
    // Opened while an entry said 2026-12-11; the fixed feed's newest is 2026-12-06.
    expect(settledLastSeen('2026-12-11', '2026-12-06')).toBe('2026-12-06')
    // The next release (2026-12-07, 2026-12-08) then shows as unread.
    expect(unreadOf(feed2, settledLastSeen('2026-12-11', '2026-12-06'))).toEqual({ hasUnread: true, unreadCount: 2 })
  })
  it('keeps a normal last-seen date', () => {
    expect(settledLastSeen('2026-12-05', '2026-12-06')).toBe('2026-12-05')
    expect(settledLastSeen(null, '2026-12-06')).toBeNull()
    expect(settledLastSeen('2026-12-06', null)).toBe('2026-12-06')
  })
})
