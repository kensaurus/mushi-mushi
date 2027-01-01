/**
 * FILE: apps/admin/src/lib/reportsListFilters.test.ts
 * PURPOSE: /reports chips, tiles and links ask the list for exactly what
 *          they count (2026-10-04 console audit, group B #16, #73, #74,
 *          item 229, item 230, item 231, item 233, #87).
 */

import { describe, expect, it } from 'vitest'
import {
  bugsPurpose,
  bugsSourceLine,
  openChipNote,
  DEFAULT_REPORT_STATUS,
  severityChipScope,
  resolveStatusParam,
  statusChipShown,
  statusParamValue,
  PLATFORM_FILTER_OPTIONS,
  SDK_FILTER_OPTIONS,
  SEVERITY_CHIPS,
  STATUS_CHIPS,
  bulkConfirmCopy,
  defaultSortDir,
  kpiTileFilter,
  reporterReportsHref,
  componentReportsHref,
  otherTabsMatch,
  sanitizeListFilters,
  statusChipCount,
  statusFilterLabel,
  chipStats,
  hiddenTestNote,
  sampleListNote,
} from './reportsListFilters'

describe('an app with no real report lists its sample (ADR 0075 §10)', () => {
  it('says what the sample is when the server listed test rows, and nothing otherwise', () => {
    expect(sampleListNote(true)).toBe('This is a sample bug, so you can see what a diagnosis looks like.')
    expect(sampleListNote(true, 7)).toBe('These are test and sample bugs. The numbers above count only real ones.')
    expect(sampleListNote(false, 7)).toBeNull()
    expect(sampleListNote(false)).toBeNull()
    expect(sampleListNote(undefined)).toBeNull()
  })
})

const STORED_SEVERITIES = ['critical', 'high', 'medium', 'low']

describe('quick filter chips', () => {
  it('only offer severities a report can have (#73: "major" matched nothing)', () => {
    for (const chip of SEVERITY_CHIPS) expect(STORED_SEVERITIES).toContain(chip.value)
    // The chips are the only severity filter now that the select is gone.
    expect(SEVERITY_CHIPS.map((c) => c.value)).toEqual(STORED_SEVERITIES)
  })

  it('count New the way status=new lists it: new plus queued (item 230)', () => {
    const stats = { total: 9, openCount: 7, byStatus: { new: 3, queued: 2, classified: 2, dismissed: 2 } }
    expect(statusChipCount('new', stats)).toBe(5)
    expect(statusChipCount('', stats)).toBe(9)
    expect(statusChipCount('open', stats)).toBe(7)
    expect(statusChipCount('classified', stats)).toBe(2)
    expect(statusChipCount('verified', stats)).toBe(0)
  })
})

describe('Status chips (item 229)', () => {
  it('offer verified and reopened, with readable labels', () => {
    const values = STATUS_CHIPS.map((c) => c.value)
    expect(values).toContain('verified')
    expect(values).toContain('reopened')
    expect(statusFilterLabel('open')).toBe('Open (needs a decision)')
    expect(statusFilterLabel('active')).toBe('Not dismissed')
    expect(statusFilterLabel('reopened')).toBe('Came back')
  })
})

describe('Platform and SDK selects (#16)', () => {
  it('offer only values the server filters on', () => {
    expect(PLATFORM_FILTER_OPTIONS.map((o) => o.value)).toEqual(['ios', 'android', 'web', 'macos', 'windows', 'linux'])
    // React / Capacitor never stamp sdk_package: they report as the web SDK.
    expect(SDK_FILTER_OPTIONS.map((o) => o.value)).toEqual(['@mushi-mushi/web', '@mushi-mushi/react-native'])
  })
})

describe('severity KPI tiles (item 231)', () => {
  it('open the list the tile counted: severity, window and still unresolved', () => {
    expect(kpiTileFilter('high', 14)).toEqual({ severity: 'high', days: '14', status: 'unresolved' })
  })

  it('clearing the tile removes only what the tile set', () => {
    expect(kpiTileFilter(null, 14, { status: 'unresolved', days: '14' })).toEqual({ severity: '', days: '', status: '' })
    expect(kpiTileFilter(null, 14, { status: 'active', days: '14' })).toEqual({ severity: '', days: '', status: '' })
    expect(kpiTileFilter(null, 14, { status: 'fixed', days: '30' })).toEqual({ severity: '', days: '30', status: 'fixed' })
  })
})

describe('Severity sort (#74)', () => {
  it('starts worst first', () => {
    expect(defaultSortDir('severity')).toBe('desc')
    expect(defaultSortDir('created_at')).toBe('desc')
    expect(defaultSortDir('status')).toBe('asc')
  })
})

describe('reporter links (item 233)', () => {
  // Every status (live walk 2026-12-05): the default Open tab hid a reporter's fixed and fixing bugs.
  it('prefer the identified user, then the device token, on every status', () => {
    expect(reporterReportsHref({ end_user_id: 'eu 1', reporter_token_hash: 'rk1_abc' })).toBe('/reports?end_user=eu%201&status=all')
    expect(reporterReportsHref({ end_user_id: null, reporter_token_hash: 'rk1_abc' })).toBe('/reports?reporter=rk1_abc&status=all')
  })

  it('give no link for a report without a reporter (was ?reporter=null)', () => {
    expect(reporterReportsHref({ end_user_id: null, reporter_token_hash: null })).toBeNull()
  })
})

// Live walk 2026-12-05: "View all reports filed against <component>" opened the Open tab, which
// said "No reports match" while the component had 2 reports under Fixing.
describe('component links', () => {
  it('open the list on every status', () => {
    expect(componentReportsHref('Checkout page')).toBe('/reports?component=Checkout%20page&status=all')
    expect(resolveStatusParam('all')).toBe('')
  })
})

describe('an empty list says when other tabs hold matches', () => {
  it('counts the matches the status filter hides', () => {
    expect(otherTabsMatch('open', '', { total: 2 })).toEqual({ total: 2, line: '2 reports match under other statuses.' })
    expect(otherTabsMatch('fixed', '', { total: 1 })).toEqual({ total: 1, line: '1 report matches under other statuses.' })
  })

  it('says nothing on All, with none hidden, before the counts load, or under a severity chip', () => {
    expect(otherTabsMatch('', '', { total: 2 })).toBeNull()
    expect(otherTabsMatch('open', '', { total: 0 })).toBeNull()
    expect(otherTabsMatch('open', '', null)).toBeNull()
    // The counts lift the severity filter too, so they would not match what "All" then lists.
    expect(otherTabsMatch('open', 'high', { total: 2 })).toBeNull()
  })
})

describe('bulk confirm copy (#87)', () => {
  it('says the reporter messages cannot be taken back', () => {
    const dismiss = bulkConfirmCopy({ action: 'dismiss' }, 3)
    expect(dismiss.title).toBe('Dismiss 3 reports?')
    expect(dismiss.body).toMatch(/cannot take those messages back/)
    const fixed = bulkConfirmCopy({ action: 'set_status', value: 'fixed' }, 1)
    expect(fixed.title).toBe('Mark 1 report fixed?')
    expect(fixed.confirmLabel).toBe('Mark fixed')
  })

  // ADR 0104: close many "already fixed" reports at once, with one note.
  it('"Close as fixed" says running fixes stop and closed reports are skipped', () => {
    const close = bulkConfirmCopy({ action: 'close_fixed' }, 11)
    expect(close.title).toBe('Close 11 reports as fixed?')
    expect(close.body).toMatch(/a fix still running on one is stopped/)
    expect(close.body).toMatch(/already closed are skipped/)
    expect(close.confirmLabel).toBe('Close as fixed')
  })

  // Undo restores fields only; the dialog names what it cannot reverse.
  it('names every side effect undo cannot reverse, and asks before "being fixed" too', () => {
    const fixed = bulkConfirmCopy({ action: 'set_status', value: 'fixed' }, 2)
    expect(fixed.body).toMatch(/linked GitHub, Linear, Jira and Sentry issues are marked resolved/)
    expect(fixed.body).toMatch(/cannot take those messages back, reopen those issues or restart the fixes/)
    expect(bulkConfirmCopy({ action: 'dismiss' }, 2).body).toMatch(/a fix still running on one is stopped/)
    const fixing = bulkConfirmCopy({ action: 'set_status', value: 'fixing' }, 2)
    expect(fixing.title).toBe('Mark 2 reports as being fixed?')
    expect(fixing.body).toMatch(/told their bug was confirmed/)
  })
})

describe('sanitizeListFilters (stale bookmarks)', () => {
  it('maps the old React and Capacitor SDK values to the web SDK', () => {
    expect(sanitizeListFilters({ platform: '', sdkPackage: '@mushi-mushi/react', days: '' }).sdkPackage).toBe('@mushi-mushi/web')
    expect(sanitizeListFilters({ platform: '', sdkPackage: '@mushi-mushi/capacitor', days: '' }).sdkPackage).toBe('@mushi-mushi/web')
  })

  it('maps the one-package mushi-mushi name to the web SDK it reports as', () => {
    expect(sanitizeListFilters({ platform: '', sdkPackage: 'mushi-mushi', days: '' }).sdkPackage).toBe('@mushi-mushi/web')
  })

  it('drops values the list cannot apply instead of failing the page', () => {
    expect(sanitizeListFilters({ platform: 'playstation', sdkPackage: 'left-pad', days: '400', origin: 'moon', source: 'carrier-pigeon' })).toEqual({
      platform: '',
      sdkPackage: '',
      days: '',
      origin: '',
      source: '',
    })
    expect(sanitizeListFilters({ platform: 'ios', sdkPackage: '@mushi-mushi/react-native', days: '14', origin: 'local', source: 'alarm' })).toEqual({
      platform: 'ios',
      sdkPackage: '@mushi-mushi/react-native',
      days: '14',
      origin: 'local',
      source: 'alarm',
    })
  })
})

describe('default status (R2 sweep 2026-11-18)', () => {
  it('opens on Open; ?status=all lists every bug', () => {
    expect(resolveStatusParam(null)).toBe(DEFAULT_REPORT_STATUS)
    expect(resolveStatusParam('')).toBe('open')
    expect(resolveStatusParam('all')).toBe('')
    expect(resolveStatusParam('fixed')).toBe('fixed')
  })

  it('round-trips through the URL', () => {
    expect(statusParamValue('open')).toBeNull()
    expect(statusParamValue('')).toBe('all')
    expect(statusParamValue('new')).toBe('new')
    for (const v of ['open', '', 'new', 'dismissed']) {
      expect(resolveStatusParam(statusParamValue(v))).toBe(v)
    }
  })

  it('no status chip is amber or violet: counts are not warnings or selections', () => {
    for (const value of ['open', 'new', 'classified']) {
      expect(STATUS_CHIPS.find((c) => c.value === value)?.tone).toBe('default')
    }
  })
})

describe('statusChipShown', () => {
  const stats = { total: 10, openCount: 4, byStatus: { new: 2, fixed: 6, verified: 0, reopened: 0 } }
  it('hides empty buckets ("Verified 0", "Reopened 0")', () => {
    expect(statusChipShown('verified', false, stats)).toBe(false)
    expect(statusChipShown('reopened', false, stats)).toBe(false)
    expect(statusChipShown('fixed', false, stats)).toBe(true)
  })
  it('always shows All, Open and the active chip, and everything before counts load', () => {
    expect(statusChipShown('', false, { total: 0 })).toBe(true)
    expect(statusChipShown('open', false, { openCount: 0 })).toBe(true)
    expect(statusChipShown('verified', true, stats)).toBe(true)
    expect(statusChipShown('verified', false, null)).toBe(true)
  })
})

describe('severityChipScope (live walk 2026-12-01: "High 145" over an Open list of 34)', () => {
  const stats = { bySeverity: { critical: 16, high: 145 }, bySeverityOpen: { critical: 0, high: 34 } }

  it('under Open, counts the open bugs a click lists', () => {
    expect(severityChipScope('open', stats)).toEqual({ label: 'Open:', counts: { critical: 0, high: 34 } })
  })

  it('under any other status (or All), counts every status and says so', () => {
    expect(severityChipScope('', stats)).toEqual({ label: 'Any status:', counts: { critical: 16, high: 145 } })
    expect(severityChipScope('fixed', stats).label).toBe('Any status:')
  })

  it('an older API without open counts keeps the every-status label', () => {
    expect(severityChipScope('open', { bySeverity: { high: 145 } })).toEqual({ label: 'Any status:', counts: { high: 145 } })
  })
})

// Live walk 2026-12-01: test rows were listed but not counted, and no chip followed "From".
describe('chip counts from the list (facets)', () => {
  it('the list’s facets win over /v1/admin/stats; without them the stats stay', () => {
    const stats = { total: 9, openCount: 7 }
    const facets = { total: 2, openCount: 1, hiddenTest: 4 }
    expect(chipStats(facets, stats)).toBe(facets)
    expect(chipStats(null, stats)).toBe(stats)
    expect(chipStats(undefined, null)).toBeNull()
  })


  it('names the test reports the list leaves out, except under "From: Test"', () => {
    expect(hiddenTestNote({ hiddenTest: 3 }, '')).toBe('3 test reports hidden')
    expect(hiddenTestNote({ hiddenTest: 1 }, 'user')).toBe('1 test report hidden')
    expect(hiddenTestNote({ hiddenTest: 3 }, 'test')).toBeNull()
    expect(hiddenTestNote({ hiddenTest: 0 }, '')).toBeNull()
    expect(hiddenTestNote(null, '')).toBeNull()
  })
})

// Re-check 2026-12-01 night (R2, R3): the subtitle said "Bugs your users ran into" over a
// list with no person's report, and the Open tab did not add up with Fixing beside it.
describe('the line under the Bugs title', () => {
  it('counts where the rows came from, and never claims people ran into them', () => {
    const live = { backlog: 10, sentry: 2, check: 1 }
    expect(bugsSourceLine(live)).toBe('Of the 13 bugs listed: 0 reported by people · 2 from Sentry · 11 from checks and backlog')
    expect(bugsPurpose(live)).not.toMatch(/your users ran into/i)
    // The split is counted in the From filter; the subtitle keeps only how the list is ranked.
    expect(bugsPurpose(live)).toBe("Fix first lists bugs people ran into before check findings, numbers that don't agree and lost money or data first. Open one to see the proof and fix it.")
    expect(bugsSourceLine({ user: 1, alarm: 2 })).toBe('Of the 3 bugs listed: 1 reported by people · 0 from Sentry · 0 from checks and backlog · 2 from alarms and setup tasks')
    expect(bugsSourceLine(undefined)).toBeNull()
    // An empty list says no zeros (new developer, live walk 2026-12-05).
    expect(bugsSourceLine({})).toBeNull()
    expect(bugsSourceLine({ user: 0, sentry: 0 })).toBeNull()
    expect(bugsPurpose({})).toBe("Bugs in your app. Fix first lists bugs people ran into before check findings, numbers that don't agree and lost money or data first. Open one to see the proof and fix it.")
    expect(bugsPurpose(undefined)).toBe("Bugs in your app. Fix first lists bugs people ran into before check findings, numbers that don't agree and lost money or data first. Open one to see the proof and fix it.")
  })

  // Scorecard 2026-12-02: "Worst first" over a Fix first card that (by design) leads with a
  // person's Medium bug ahead of a High check finding. The subtitle says the real order.
  it('names the order Fix first uses: people before checks, then the breakdown, not severity (ADR 0139 §5)', () => {
    const purpose = bugsPurpose({ user: 3, sentry: 1, check: 48 })
    expect(purpose).toContain('bugs people ran into before check findings')
    expect(purpose).toContain("numbers that don't agree and lost money or data first")
    expect(purpose).not.toMatch(/(^|\. )Worst first\./)
  })
})

describe('openChipNote', () => {
  it('says what Open adds up to and what it leaves out', () => {
    expect(openChipNote({ openCount: 13, byStatus: { classified: 12, reopened: 1, fixing: 5, fixed: 315 } })).toBe(
      'Open 13: 12 sorted and 1 came back. 5 bugs have a fix under way, so they are under Fixing, not Open.',
    )
    // Scorecard 2026-12-02: "Open 53 = Classified 53." restated the chip as an equation.
    expect(openChipNote({ openCount: 53, byStatus: { classified: 53, fixing: 1 } })).toBe('1 bug has a fix under way, so it is under Fixing, not Open.')
    expect(openChipNote({ openCount: 4, byStatus: { classified: 4 } })).toBeNull()
    expect(openChipNote(null)).toBeNull()
  })

  it('says where the library updates are, which Open leaves out, and only where the counts know them', () => {
    const facets = { openCount: 3, byStatus: { classified: 3 }, bySourceKind: { user: 3, update: 8 } }
    expect(openChipNote(facets)).toBe('8 library updates are not counted: pick Library updates under From.')
    expect(openChipNote({ ...facets, bySourceKind: { update: 1 } })).toBe('1 library update is not counted: pick Library updates under From.')
    // On another tab, and with a source picked, the counts by source are of other rows.
    expect(openChipNote(facets, 'fixed')).toBeNull()
    expect(openChipNote(facets, 'open', 'update')).toBeNull()
  })
})
