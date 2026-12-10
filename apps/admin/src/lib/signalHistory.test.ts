/**
 * What the Signals tab collects and which guesses keep coming back (review r7
 * S3, 2026-12-10). Measured that day: 7 of mushi-mushi's 929 sessions counted
 * rage clicks in 7 days and no other app's did, while the tab said only
 * "No signals.".
 */
import { describe, expect, it } from 'vitest'
import { comingBack, daysAgo, emptyCopy, kindLabel, sourceLines, type CollectionSource, type PersistenceGroup } from './signalHistory'

const NOW = Date.parse('2026-12-10T12:00:00Z')
const at = (days: number, hour = 12) => new Date(NOW - days * 86_400_000 + (hour - 12) * 3_600_000).toISOString()

describe('sourceLines', () => {
  it('rage clicks: not collected (with the SDK it needs), collecting on N of M, found', () => {
    const [off, on, found] = sourceLines(
      [
        { id: 'sdk_rage', state: 'not_collected', reason: 'needs_sdk', windowDays: 7, sessions: 929, counted: 0 },
        { id: 'sdk_rage', state: 'collecting', windowDays: 7, sessions: 929, counted: 7, found: 0 },
        { id: 'sdk_rage', state: 'found', windowDays: 7, sessions: 929, counted: 7, found: 1 },
      ],
      NOW,
    )
    expect(off).toMatchObject({ tone: 'off', glyph: '○', text: "Not collected yet: needs Mushi Mushi web SDK 1.47 or later. None of this week's 929 sessions counted them." })
    expect(on).toMatchObject({ tone: 'on', text: 'Collecting on 7 of 929 sessions this week, none found.' })
    expect(found).toMatchObject({ tone: 'found', text: '1 rage click this week, counted on 7 of 929 sessions. Counted, not listed here.' })
  })

  it('could not read is its own state, never "none"', () => {
    const [line] = sourceLines([{ id: 'sentry_kinds', state: 'error', windowDays: 30 }], NOW)
    expect(line).toMatchObject({ tone: 'error', glyph: '!', text: 'Could not read this. Try again in a moment.' })
  })

  it('Sentry: not connected, connected but not importing, and the kinds found', () => {
    const lines = sourceLines(
      [
        { id: 'sentry_behaviour', state: 'not_collected', reason: 'needs_sentry', windowDays: 30 },
        { id: 'sentry_behaviour', state: 'not_collected', reason: 'sentry_not_importing', windowDays: 30 },
        { id: 'sentry_kinds', state: 'found', windowDays: 30, found: 14, byKind: { title_pattern: 2, web_vital: 12 } },
      ],
      NOW,
    )
    expect(lines.map((l) => l.text)).toEqual([
      'Not collected: Sentry is not connected.',
      'Not collected: Sentry is connected but has not brought anything in for a day.',
      '14 signals in the last 30 days (12 slow pages, 2 noise titles).',
    ])
  })

  it('code audit: cannot tell "ran and found nothing" from "did not run", and says so', () => {
    const [line] = sourceLines([{ id: 'code_audit', state: 'unknown', windowDays: 30, found: 0, lastAt: at(38) }], NOW)
    expect(line!.tone).toBe('unknown')
    expect(line!.text).toBe('None in the last 30 days. The last finding came 38 days ago. A run that finds nothing leaves no trace, so this cannot tell whether it ran.')
  })
})

describe('emptyCopy', () => {
  const s = (over: Partial<CollectionSource>): CollectionSource => ({ id: 'sentry_behaviour', state: 'collecting', windowDays: 30, ...over })
  it('separates not collected, collecting and none found, and could not read', () => {
    expect(emptyCopy(null).title).toBe('No signals listed')
    expect(emptyCopy([s({ state: 'not_collected' }), s({ id: 'code_audit', state: 'not_collected' })]).title).toBe('Nothing is collected yet')
    expect(emptyCopy([s({}), s({ id: 'code_audit', state: 'not_collected' })])).toEqual({
      title: 'No signals in the last 14 days',
      description: 'Looking in 1 place (above), none found. A signal shows here for 14 days.',
    })
    expect(emptyCopy([s({}), s({ id: 'sentry_kinds', state: 'error' })]).description).toContain('could not be read')
    // Rage clicks are counted, not listed: a count there does not mean rows left the list.
    expect(emptyCopy([s({ id: 'sdk_rage', state: 'found', found: 3 })]).title).toBe('No signals in the last 14 days')
    expect(emptyCopy([s({ state: 'found', found: 3 })]).title).toBe('No signals on the list now')
    // Points at "Keeps coming back" only when it lists something (every code-audit group of Dec 2026 came on one day).
    expect(emptyCopy([s({ state: 'found', found: 3 })]).description).not.toContain('below')
    expect(emptyCopy([s({ state: 'found', found: 3 })], { comingBack: true }).description).toContain('Those that keep coming back are below.')
  })
})

describe('comingBack', () => {
  const g = (over: Partial<PersistenceGroup>): PersistenceGroup => ({
    projectId: 'p1',
    projectName: 'glot.it',
    kind: 'code_audit',
    leadId: 'r',
    headline: 'h',
    hours: [],
    arrivals: 1,
    onList: 0,
    expired: 0,
    dismissed: 0,
    cleared: 0,
    promoted: 0,
    firstAt: at(1),
    lastAt: at(1),
    ...over,
  })

  it('counts days in the viewer’s own time zone', () => {
    // 23:30 and 00:30 UTC: two UTC days, one day in Los Angeles (UTC-8).
    const group = g({ hours: ['2026-12-01T23:30:00Z', '2026-12-02T00:30:00Z'], firstAt: '2026-12-01T23:30:00Z', lastAt: '2026-12-02T00:30:00Z' })
    const p = { windowDays: 30, groups: [group], truncated: false }
    expect(comingBack(p, { now: NOW, timeZone: 'UTC' }).rows).toHaveLength(1)
    expect(comingBack(p, { now: NOW, timeZone: 'America/Los_Angeles' })).toEqual({ rows: [], oneDay: 1, more: 0 })
  })

  it('sorts by days seen, then the newest; caps the list and counts the rest', () => {
    const p = {
      windowDays: 30,
      truncated: false,
      groups: [
        g({ leadId: 'two-old', hours: [at(20), at(19)], lastAt: at(19) }),
        g({ leadId: 'two-new', hours: [at(3), at(2)], lastAt: at(2) }),
        g({ leadId: 'three', hours: [at(9), at(5), at(1)], firstAt: at(9), lastAt: at(1), onList: 1, promoted: 1, dismissed: 1 }),
        g({ leadId: 'one', hours: [at(1)] }),
      ],
    }
    const out = comingBack(p, { now: NOW, timeZone: 'UTC', max: 2 })
    expect(out.rows.map((r) => r.group.leadId)).toEqual(['three', 'two-new'])
    expect(out.rows[0]).toMatchObject({
      days: 3,
      line: 'Arrived on 3 of the last 30 days, first 9 days ago, most recently yesterday',
      status: 'on the list now, promoted to a bug, dismissed once',
      label: 'Code audit · glot.it',
    })
    expect(out.more).toBe(1)
    expect(out.oneDay).toBe(1)
  })

  it('nothing to add up (or unreadable): no rows', () => {
    expect(comingBack(null)).toEqual({ rows: [], oneDay: 0, more: 0 })
  })
})

describe('words', () => {
  it('daysAgo and kindLabel', () => {
    expect(daysAgo(at(0), NOW)).toBe('today')
    expect(daysAgo(at(1), NOW)).toBe('yesterday')
    expect(daysAgo(at(9), NOW)).toBe('9 days ago')
    expect(kindLabel('web_vital')).toBe('Slow-page web vital (Sentry)')
    expect(kindLabel('behaviour')).toBe('Rage or dead clicks (Sentry)')
  })
})
