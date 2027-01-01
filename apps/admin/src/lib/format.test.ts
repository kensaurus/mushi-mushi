import { describe, expect, it } from 'vitest'
import { consoleDate, consoleTimeSpan, withConsoleDates, withoutAddresses, roundLongDecimals, splitTrackerId, trackerIdLast } from './format'
import { reportHeadline } from './plainTitle'

describe('roundLongDecimals', () => {
  // Owner's walkthrough, 2026-11-17: "The alarm recorded 15.341893476 GB".
  it('rounds raw values for reading, and leaves whole numbers, short decimals and versions alone', () => {
    expect(roundLongDecimals('The alarm recorded 15.341893476 GB, above the 15 GB threshold')).toBe('The alarm recorded 15.34 GB, above the 15 GB threshold')
    expect(roundLongDecimals('0.000123456 · 1234.56789 · 7444 ms · v1.2.3 · 3442.8 ms · 15.0')).toBe('0.000123 · 1234.6 · 7444 ms · v1.2.3 · 3442.8 ms · 15.0')
  })
})

// Live walk 2026-12-01 (N11): internal ids led the bug titles ("BL-014: e2e specs …").
describe('trackerIdLast', () => {
  it('moves a leading tracker id to the end, for display', () => {
    expect(trackerIdLast('BL-014: e2e specs time out on the slow runner')).toBe('e2e specs time out on the slow runner (BL-014)')
    expect(trackerIdLast('[ABC-12] Save button fires twice')).toBe('Save button fires twice (ABC-12)')
    expect(trackerIdLast('GH-7 — Login loops')).toBe('Login loops (GH-7)')
    expect(reportHeadline('BL-014: e2e specs time out')).toBe('e2e specs time out (BL-014)')
  })

  it('leaves a title with no separated id as it is', () => {
    expect(trackerIdLast('UTF-8 encoding breaks the export')).toBe('UTF-8 encoding breaks the export')
    expect(trackerIdLast('Save fails after BL-014 landed')).toBe('Save fails after BL-014 landed')
  })

  // Re-check 2026-12-01 (N11): the plain title leads; the id is small secondary text.
  it('splits the title from its id for <TitleWithId>', () => {
    expect(splitTrackerId('BL-014: e2e specs sentinel-number-parity')).toEqual({ title: 'e2e specs sentinel-number-parity', id: 'BL-014' })
    expect(splitTrackerId('Save fails after BL-014 landed')).toEqual({ title: 'Save fails after BL-014 landed', id: null })
    // The live titles of 2026-12-01: a summary led by the id, and the backlog import's "Backlog item BL-014: …".
    expect(trackerIdLast('BL-014: e2e specs sentinel-number-parity and banner-race are not referenced')).toBe('e2e specs sentinel-number-parity and banner-race are not referenced (BL-014)')
    expect(splitTrackerId('Backlog item BL-014: decide what to do with 34 unused exports')).toEqual({ title: 'decide what to do with 34 unused exports', id: 'BL-014' })
  })
})

// Re-check 2026-12-01 (N7): "2026-11-09" and "4/18/2026" sat beside Screens' "1 Dec 22:07".
describe('reportHeadline of a known security hole', () => {
  it('puts the package and the upgrade first, so a cut row still says which one', () => {
    expect(reportHeadline('Known security hole in ws 7.5.14: upgrade to 7.5.16')).toBe('ws 7.5.14 → 7.5.16: known security hole')
    expect(reportHeadline('Known security holes in @scope/pkg 10.2.5, 10.2.6: upgrade to 10.2.7 — Two advisories')).toBe('@scope/pkg 10.2.5, 10.2.6 → 10.2.7: known security holes')
    expect(reportHeadline('Known security hole in our login page')).toBe('Known security hole in our login page')
  })
})

describe('consoleDate', () => {
  const now = new Date('2026-12-02T10:00:00Z')
  it('reads "1 Dec", with the time "1 Dec 22:07", and adds the year only when it is not this one', () => {
    expect(consoleDate('2026-12-01T22:07:00Z', { now, timeZone: 'UTC' })).toBe('1 Dec')
    expect(consoleDate('2026-12-01T22:07:00Z', { now, timeZone: 'UTC', time: true })).toBe('1 Dec 22:07')
    expect(consoleDate('2026-11-09T03:04:00Z', { now, timeZone: 'UTC' })).toBe('9 Nov')
    expect(consoleDate('2025-04-18T09:05:00Z', { now, timeZone: 'UTC', time: true })).toBe('18 Apr 2025 09:05')
  })

  it('is empty for a missing or unreadable date', () => {
    expect(consoleDate(null)).toBe('')
    expect(consoleDate('')).toBe('')
    expect(consoleDate('not a date')).toBe('')
  })
})

// Walk r8 #42: the activity log printed "12/11/2026, 9:01:45 AM" beside "11 Dec 09:00" elsewhere.
describe('consoleTimeSpan', () => {
  const now = new Date(2026, 11, 11, 12)
  const t = (h: number, m: number, day = 11) => new Date(2026, 11, day, h, m).toISOString()
  it('one time, a run within a day, and a run across days, all in the console format', () => {
    expect(consoleTimeSpan(t(9, 1), t(9, 1), { now })).toBe('11 Dec 09:01')
    expect(consoleTimeSpan(t(9, 0), t(9, 1), { now })).toBe('11 Dec 09:00–09:01')
    expect(consoleTimeSpan(t(23, 0, 10), t(9, 1), { now })).toBe('10 Dec – 11 Dec')
    expect(consoleTimeSpan(t(9, 0), t(9, 1), { now })).not.toMatch(/\d+\/\d+\/\d{4}|AM|PM/)
    // A run inside one minute reads as that minute, never "09:01–09:01".
    expect(consoleTimeSpan(t(9, 1), new Date(2026, 11, 11, 9, 1, 40).toISOString(), { now })).toBe('11 Dec 09:01')
  })
})

// Walk r8 #40: Research showed a stored query with a server's private address.
describe('withoutAddresses', () => {
  it('replaces IPv4 addresses and ports with "[address]", nothing else', () => {
    expect(withoutAddresses('TypeError: error sending request from 10.32.49.242 for (104.18.38.10:443): client error')).toBe(
      'TypeError: error sending request from [address] for ([address]): client error',
    )
    // Walk r9 #40: the hand-scrubbed row read "error sending request from for (): client error".
    expect(withoutAddresses('TypeError: error sending request from  for (): client error (SendRequest)')).toBe(
      'TypeError: error sending request from [address] for ([address]): client error (SendRequest)',
    )
    expect(withoutAddresses('subscribe() failed')).toBe('subscribe() failed')
    expect(withoutAddresses('version 1.2.3 failed')).toBe('version 1.2.3 failed')
  })
})

// Walk r8 #34: the server doctor said "(last sweep 2026-12-10T02:19:29.515+00:00)".
describe('withConsoleDates', () => {
  it('turns ISO timestamps in server text into the console format, and leaves the rest', () => {
    const now = new Date(2026, 11, 11)
    const iso = new Date(2026, 11, 10, 2, 19, 29, 515).toISOString()
    expect(withConsoleDates(`Partly indexed: 5,000 of 6,577 files (last sweep ${iso}).`, { now })).toBe('Partly indexed: 5,000 of 6,577 files (last sweep 10 Dec 02:19).')
    expect(withConsoleDates('last sweep 2026-12-10T02:19:29.515+00:00', { now })).not.toMatch(/\d{4}-\d\d-\d\dT/)
    expect(withConsoleDates('version 1.2.3, 2026 items', { now })).toBe('version 1.2.3, 2026 items')
  })
})
