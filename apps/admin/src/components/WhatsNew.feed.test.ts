/**
 * The "What's new" popover fetches public/changelog.json and silently shows
 * nothing when it fails to parse, so a broken feed never surfaces in the UI.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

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
})

describe('upgrade notes (scripts/check-behaviour-change-note.mjs)', () => {
  it('every upgrade block says what changes, how it defaults and how to turn it off', () => {
    const raw = readFileSync(join(__dirname, '../../public/changelog.json'), 'utf8')
    const feed = JSON.parse(raw) as { entries: Array<{ id: string; upgrade?: { change?: unknown; default?: unknown; turnOff?: unknown } }> }
    for (const e of feed.entries.filter((x) => x.upgrade)) {
      expect(typeof e.upgrade!.change === 'string' && (e.upgrade!.change as string).length >= 10, `${e.id} change`).toBe(true)
      expect(['safer', 'opt-in', 'unchanged'], `${e.id} default`).toContain(e.upgrade!.default)
      expect(typeof e.upgrade!.turnOff === 'string' && (e.upgrade!.turnOff as string).length >= 10, `${e.id} turnOff`).toBe(true)
    }
  })
})
