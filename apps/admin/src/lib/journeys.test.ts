/**
 * Journey optimizer helpers (owner, 2026-11-18): the score waits for a scan,
 * and the common paths rank by visits so they read without the flow map.
 */
import { describe, expect, it } from 'vitest'
import { journeyScoreStat, journeySdkState, journeyStartSteps, pageChangesNote, rankedPaths, type JourneyMap } from './journeys'

describe('journeyScoreStat', () => {
  it('says not scanned yet, never "100 · no problems found", before a scan', () => {
    expect(journeyScoreStat(100, 0, false)).toEqual({ value: '—', detail: 'not scanned yet', tone: 'off' })
  })

  it('shows the score and what to look at once scanned', () => {
    expect(journeyScoreStat(100, 0, true)).toEqual({ value: '100', detail: 'no problems found', tone: 'ok' })
    expect(journeyScoreStat(42, 3, true)).toEqual({ value: '42', detail: '3 to look at', tone: 'danger' })
  })
})

describe('rankedPaths', () => {
  it('ranks most visits first with a share of all visits, capped at the limit', () => {
    const flows = [
      { pages: ['/', '/a'], sessions: 3 },
      { pages: ['/', '/b'], sessions: 9 },
      { pages: ['/', '/c'], sessions: 5 },
    ]
    const ranked = rankedPaths(flows, 20, 2)
    expect(ranked.map((r) => r.sessions)).toEqual([9, 5])
    expect(ranked[0].share).toBeCloseTo(0.45)
    expect(rankedPaths(flows, 0)[0].share).toBeNull()
  })
})

// Round-2 review: the empty state told an app with its SDK installed and
// sending to "Install the Mushi Mushi SDK", and the address field sat empty.
describe('journeySdkState', () => {
  const step = (complete: boolean, origin: string | null, seen: string | null = null) => [
    { id: 'project_created', complete: true },
    { id: 'sdk_installed', complete, diagnostic: { last_sdk_seen_at: seen, last_sdk_origin: origin } },
  ]
  it('reads installed and the public origin from the sdk_installed step', () => {
    expect(journeySdkState(step(true, 'https://kensaur.us'))).toEqual({ installed: true, origin: 'https://kensaur.us' })
    expect(journeySdkState(step(false, null, '2026-11-18T00:00:00Z')).installed).toBe(true)
    expect(journeySdkState(step(false, null))).toEqual({ installed: false, origin: null })
    expect(journeySdkState(null)).toEqual({ installed: false, origin: null })
  })
  it('never offers a localhost or app-scheme origin as the live site', () => {
    expect(journeySdkState(step(true, 'http://localhost:5173')).origin).toBeNull()
    expect(journeySdkState(step(true, 'capacitor://localhost')).origin).toBeNull()
  })
})

describe('journeyStartSteps', () => {
  it('asks to turn on session tracking, not to install, when the SDK is in', () => {
    const [visits, scan] = journeyStartSteps({ hasScan: false, hasVisits: false, sdkInstalled: true })
    expect(visits).toMatchObject({ id: 'visits', done: false })
    expect(visits!.title).toMatch(/^Turn on session tracking/)
    expect(`${visits!.title} ${visits!.how}`).not.toMatch(/Install the Mushi Mushi SDK/)
    // The scan is optional, and only the scan needs a key.
    expect(scan!.title).toMatch(/^Optional/)
    expect(scan!.how).toContain('Only the scan needs a key')
    expect(journeyStartSteps({ hasScan: false, hasVisits: false, sdkInstalled: false })[0]!.title).toMatch(/^Install the Mushi Mushi SDK/)
    expect(journeyStartSteps({ hasScan: true, hasVisits: true, sdkInstalled: true })).toEqual([
      { id: 'visits', done: true, title: 'Visits are arriving', how: null },
      { id: 'scan', done: true, title: 'Your site is scanned', how: null },
    ])
  })
})

// Review r9 NEW 5 (2026-12-11): "Pages per visit 1.06 · Leave after one page 98%" while 66 visits of
// about three hours each counted one page.
describe('pageChangesNote', () => {
  const stats = (missing: boolean): JourneyMap['stats'] => ({ sessions: 1132, pageViews: 1200, pages: 40, avgPagesPerSession: missing ? null : 1.06, bounceRate: missing ? null : 0.98, sampled: false, ...(missing ? { pageChangesMissing: true } : {}) })
  const map = (missing: boolean) => ({ stats: stats(missing), score: 0, rootPath: '/', nodes: [], edges: [], flows: [], findings: [] })

  const missing = { longVisits: 70, longOnePage: 66, missing: true }

  it('says not measured yet, why, and how many newer visits it still waits for', () => {
    const note = pageChangesNote({ map: map(true), pageChanges: { ...missing, countsFrom: null, newerVisits: 6 } })!
    expect(note.kind).toBe('missing')
    expect(note.label).toBe('Ways between pages: not measured yet')
    expect(note.sentence).toBe('66 of the 70 longer visits show only their first page. Mushi Mushi may have missed pages opened by a full page load (new visits count them); an app with only one page looks like this too. Pages per visit and the map follow once 10 newer ones are in (6 of 10).')
    expect(note.hint).toContain('5 minutes or more')
    // Never the app's fault, and no call to send a bug report about it.
    expect(note.sentence).not.toMatch(/98%|1\.06|your app|SDK|report/i)
    // Visits switched off: no new visit will come, so nothing is promised.
    expect(pageChangesNote({ map: map(true), pageChanges: missing }, true)!.sentence).toBe('66 of the 70 longer visits show only their first page.')
  })

  it('once enough newer visits are in, says the day the numbers count from', () => {
    const note = pageChangesNote({ map: map(false), pageChanges: { ...missing, countsFrom: '2026-12-26T05:02:00Z' } })!
    expect(note.kind).toBe('counted')
    expect(note.label).toMatch(/^Counted since 26 Dec( 2026)?$/)
    expect(note.sentence).toContain('Older visits recorded only their first page.')
  })

  it('with fewer than ten long visits, most with one page, says that it cannot tell yet', () => {
    const few = (longVisits: number, longOnePage: number) => pageChangesNote({ map: map(false), pageChanges: { longVisits, longOnePage, missing: false } })
    expect(few(6, 6)).toMatchObject({ kind: 'few', label: 'Not enough longer visits yet to tell (6 of 10)' })
    expect(few(6, 2)).toBeNull()
    expect(few(0, 0)).toBeNull()
  })

  it('stays out of the way when page changes arrive, or an older server did not check', () => {
    expect(pageChangesNote({ map: map(false), pageChanges: { longVisits: 70, longOnePage: 4, missing: false } })).toBeNull()
    expect(pageChangesNote({ map: map(false) })).toBeNull()
  })
})
