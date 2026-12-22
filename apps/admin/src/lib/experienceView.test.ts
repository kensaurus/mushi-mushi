/**
 * The console side of the Experience Breakdown Taxonomy (ADR 0131): the Bugs list filter value,
 * Home's grid model (a cell's link lists exactly the reports it counts), and the layer marks.
 */

import { describe, expect, it } from 'vitest'
import {
  breakdownFilterLabel,
  breakdownWords,
  cellSplitWords,
  feltIntentLine,
  firstReadChange,
  isPredictedFinding,
  modelVerdictHint,
  traceAbsence,
  flowBreaksHref,
  flowBreaksModel,
  hasBreakdown,
  heatHasSplit,
  hypothesisMark,
  sanitizeBreakdown,
  type ExperienceHeatRow,
} from './experienceView'

const row = (over: Partial<ExperienceHeatRow>): ExperienceHeatRow => ({
  area: 'Checkout',
  family: 'T',
  code: 'ack',
  reporter_kind: 'end_user',
  n: 1,
  ...over,
})

describe('sanitizeBreakdown', () => {
  it('keeps a code or a family letter and drops anything else', () => {
    expect(sanitizeBreakdown('ack')).toBe('ack')
    expect(sanitizeBreakdown('R')).toBe('R')
    expect(sanitizeBreakdown('crash')).toBe('')
    expect(sanitizeBreakdown('r')).toBe('')
    expect(sanitizeBreakdown(null)).toBe('')
  })

  it('labels a filter value in plain words', () => {
    expect(breakdownFilterLabel('mis')).toBe("Numbers don't agree")
    expect(breakdownFilterLabel('T')).toBe('Time')
    expect(breakdownFilterLabel('zzz')).toBeNull()
  })
})

describe('flowBreaksModel', () => {
  const data = {
    days: 30,
    rows: [
      row({ n: 3 }),
      row({ code: 'wait', n: 1 }),
      row({ reporter_kind: 'agent', n: 5 }),
      row({ area: 'Settings', family: 'R', code: 'mis', n: 2 }),
      row({ area: null, n: 4 }),
      row({ area: 'Checkout', family: 'N', code: 'none', n: 9 }),
    ],
  }

  it("counts your users' reports by default, worst area first, family by family", () => {
    const m = flowBreaksModel(data, 'users')
    expect(m.rows.map((r) => [r.area, r.total])).toEqual([
      ['Checkout', 4],
      ['Settings', 2],
    ])
    expect(m.rows[0].cells.T).toMatchObject({ n: 4, top: 'ack' })
    expect(m.rows[0].cells.R).toBeUndefined()
    expect(m.noArea).toBe(4)
    expect(m.total).toBe(10)
    expect(m.max).toBe(4)
  })

  it('adds the team, agents and machines when asked', () => {
    const m = flowBreaksModel(data, 'everyone')
    expect(m.rows[0]).toMatchObject({ area: 'Checkout', total: 9 })
    expect(m.max).toBe(9)
  })

  it("links a cell to the Bugs list with the filters the server counted with", () => {
    const m = flowBreaksModel(data, 'users')
    const href = m.rows[0].cells.T!.href
    const q = new URLSearchParams(href.split('?')[1])
    expect(href.startsWith('/reports?')).toBe(true)
    expect(Object.fromEntries(q)).toEqual({ status: 'active', days: '30', area: 'Checkout', breakdown: 'T', reporter_kind: 'end_user' })
    expect(flowBreaksHref({ area: 'A & B', breakdown: 'R', days: 7, scope: 'everyone' })).toBe('/reports?status=active&days=7&area=A+%26+B&breakdown=R')
  })

  it('counts a report with no stored author only under Everyone', () => {
    const d = { days: 30, rows: [row({ reporter_kind: 'unknown', n: 2 })] }
    expect(flowBreaksModel(d, 'users').total).toBe(0)
    expect(flowBreaksModel(d, 'everyone').rows[0]).toMatchObject({ area: 'Checkout', total: 2 })
  })

  it('splits each cell into first reads and checked breakdowns, and can count checked ones only (review r3)', () => {
    const d = {
      days: 30,
      rows: [
        row({ n: 3, first_read: 2, checked: 1 }),
        row({ code: 'wait', n: 2, first_read: 0, checked: 2 }),
        row({ area: 'Settings', family: 'R', code: 'mis', n: 4, first_read: 4, checked: 0 }),
      ],
    }
    expect(heatHasSplit(d)).toBe(true)
    const all = flowBreaksModel(d, 'users')
    expect(all.rows[0].cells.T).toMatchObject({ n: 5, firstRead: 2, checked: 3 })
    expect(cellSplitWords(all.rows[0].cells.T!)).toBe('first read 2 · checked 3')
    // Checked only: first reads leave the counts, the shading and the grid; the link asks the same.
    const checked = flowBreaksModel(d, 'users', 8, true)
    expect(checked.rows.map((r) => [r.area, r.total])).toEqual([['Checkout', 3]])
    expect(checked.rows[0].cells.T).toMatchObject({ n: 3, top: 'wait', firstRead: 0, checked: 3 })
    expect(checked.max).toBe(3)
    expect(checked.total).toBe(3)
    expect(new URLSearchParams(checked.rows[0].cells.T!.href.split('?')[1]).get('breakdown_by')).toBe('checked')
    expect(all.rows[0].cells.T!.href).not.toContain('breakdown_by')
  })

  it('an older server with no split: no split, and nothing to filter by', () => {
    expect(heatHasSplit(data)).toBe(false)
    expect(flowBreaksModel(data, 'users').rows[0].cells.T).toMatchObject({ n: 4, firstRead: null, checked: null })
    expect(cellSplitWords({ firstRead: null, checked: null })).toBeNull()
  })

  it('keeps at most the asked number of rows', () => {
    const many = { days: 30, rows: Array.from({ length: 12 }, (_, i) => row({ area: `Area ${i}`, n: i + 1 })) }
    const m = flowBreaksModel(many, 'users', 8)
    expect(m.rows).toHaveLength(8)
    expect(m.rows[0].area).toBe('Area 11')
  })
})

describe('layer marks and visibility', () => {
  it("never fills the mark from the model's own verdict (review r7)", () => {
    for (const test_result of ['supports', 'refutes', 'inconclusive', null] as const) {
      expect(hypothesisMark({ test_result })).toBe('untested')
    }
    expect(modelVerdictHint({ test_result: 'supports' })).toContain('nothing has tested it')
    expect(modelVerdictHint({ test_result: null })).toBeNull()
  })

  it('fills it only for the named cause once the check that found the bug passed after the fix', () => {
    expect(hypothesisMark({ test_result: 'supports' }, { live_confirmation: { by: 'check' } })).toBe('confirmed')
    expect(hypothesisMark({ test_result: 'refutes' }, { live_confirmation: { by: 'check' } })).toBe('untested')
    for (const by of ['person', 'acceptance', 'signal']) {
      expect(hypothesisMark({ test_result: 'supports' }, { live_confirmation: { by } })).toBe('untested')
    }
  })

  it('shows the strip only for a real breakdown', () => {
    expect(hasBreakdown({ eb_primary: 'dup' })).toBe(true)
    expect(hasBreakdown({ eb_primary: 'none' })).toBe(false)
    expect(hasBreakdown({ eb_primary: null })).toBe(false)
    expect(hasBreakdown({ eb_primary: 'crash' })).toBe(false)
  })
})

describe('breakdown words (review r7 S4)', () => {
  const firstRead = { eb_primary: 'dead', experience: { source: 'stage1' } }

  it('a first read names only its family below the bar, in full at or above it', () => {
    expect(breakdownWords(firstRead, false)).toEqual({ mark: 'first_read', words: 'Failure', familyOnly: true, filter: 'F' })
    expect(breakdownWords(firstRead, true)).toEqual({ mark: 'first_read', words: 'Stuck, no way forward', familyOnly: false, filter: 'dead' })
  })

  it('a checked breakdown always uses the full words', () => {
    expect(breakdownWords({ eb_primary: 'dead', experience: { source: 'stage2' } }, false)).toMatchObject({ mark: 'checked', words: 'Stuck, no way forward', familyOnly: false })
  })

  it("a check's finding is a prediction; a person's report never is", () => {
    expect(breakdownWords({ eb_primary: 'mis', source: 'ux_scorecard', experience: { source: 'stage2' } }, false)).toMatchObject({ mark: 'predicted', words: "Would show as: Numbers don't agree" })
    // A check's finding never uses the first-read gate, first read or not.
    expect(breakdownWords({ eb_primary: 'mis', source: 'ux_scorecard', experience: { source: 'stage1' } }, false)).toEqual({ mark: 'predicted', words: "Would show as: Numbers don't agree", familyOnly: false, filter: 'mis' })
    expect(isPredictedFinding({ source: 'site_audit', reporter_kind: 'machine' })).toBe(true)
    expect(isPredictedFinding({ source: 'ux_scorecard', reporter_kind: 'operator' })).toBe(false)
    expect(isPredictedFinding({ source: 'sentry', reporter_kind: 'machine' })).toBe(false)
    expect(isPredictedFinding({ source: 'widget', reporter_kind: 'end_user' })).toBe(false)
  })

  it('no words for no breakdown or an unknown code', () => {
    expect(breakdownWords({ eb_primary: 'none' })).toBeNull()
    expect(breakdownWords({ eb_primary: 'crash' })).toBeNull()
  })
})


describe('a replaced first read (review r7 S4)', () => {
  const report = (history: unknown, eb_primary = 'exp') => ({ eb_primary, experience: { source: 'stage1', history } })

  it('says it changed, from what and when; the reason goes to the hover', () => {
    const h = [{ code: 'dead', at: '2026-12-10T05:00:00Z', why: 'Quick sort: blocked' }]
    expect(firstReadChange(report(h), { speciesShown: true, timeZone: 'UTC' })).toEqual({ text: 'First read changed from Stuck, no way forward on 10 Dec', why: 'Quick sort: blocked' })
    expect(firstReadChange(report(h), { speciesShown: false, timeZone: 'UTC' })!.text).toBe('First read changed from Failure on 10 Dec')
  })

  it('below the bar, a change inside one family does not name it twice', () => {
    const h = [{ code: 'void', at: '2026-12-10T05:00:00Z' }]
    expect(firstReadChange(report(h, 'dead'), { speciesShown: false, timeZone: 'UTC' })).toEqual({ text: 'First read changed on 10 Dec, within Failure', why: null })
  })

  it('reads the newest valid entry, and nothing when there is none', () => {
    const h = [{ code: 'dead', at: '2026-12-08T00:00:00Z' }, { code: 'body', at: '2026-12-10T00:00:00Z' }, { code: 'x', at: '2026-12-11T00:00:00Z' }]
    expect(firstReadChange(report(h), { speciesShown: true, timeZone: 'UTC' })!.text).toBe('First read changed from Hard to use on 10 Dec')
    expect(firstReadChange(report(undefined))).toBeNull()
    expect(firstReadChange({ eb_primary: 'exp', experience: null })).toBeNull()
  })
})

describe('why there is no trace (review r7)', () => {
  it('logs that came empty are "collected, no errors"', () => {
    expect(traceAbsence({ source: 'widget', console_logs: [], network_logs: null }).state).toBe('collected')
  })

  it('no logs at all: not collected, saying whether the SDK or the report kind is why', () => {
    const sdk = traceAbsence({ source: 'widget', sdk_package: '@mushi-mushi/web', console_logs: null, network_logs: null })
    expect(sdk).toMatchObject({ state: 'not_collected', short: 'not collected' })
    expect(sdk.hint).toContain('capture is off')
    const check = traceAbsence({ source: 'ux_scorecard', console_logs: null })
    expect(check.state).toBe('not_collected')
    expect(check.hint).toContain('a check')
  })
})

// Completion review 2026-12-14: a monitor's report read "Trying to The app attempted to fetch word-sync data."
describe('the Felt column\'s intent line', () => {
  it('shows a sentence with its own subject as it is, with no lead', () => {
    for (const s of ['The app attempted to fetch word-sync data. (expected: The fetch would complete)', 'A visitor reads the support page after stopping at the site.', 'An offline review mutation was being replayed.', 'I tried to pay twice']) {
      expect(feltIntentLine(s)).toEqual({ lead: null, text: s })
    }
  })

  it('puts "Trying to" before a verb phrase, in lower case unless it is a name', () => {
    expect(feltIntentLine('sign in to my account from my iPad in bed')).toEqual({ lead: 'Trying to ', text: 'sign in to my account from my iPad in bed' })
    expect(feltIntentLine('Save a new display name on the profile page')).toEqual({ lead: 'Trying to ', text: 'save a new display name on the profile page' })
    expect(feltIntentLine('to check out')).toEqual({ lead: 'Trying to ', text: 'check out' })
    expect(feltIntentLine('iPad sync after sign-in')?.text).toBe('iPad sync after sign-in')
    expect(feltIntentLine('API key rotation')?.text).toBe('API key rotation')
  })

  it('shows a bare reference as it is, and nothing when there is no intent', () => {
    expect(feltIntentLine('backlog:BL-014')).toEqual({ lead: null, text: 'backlog:BL-014' })
    expect(feltIntentLine('  ')).toBeNull()
    expect(feltIntentLine(null)).toBeNull()
  })
})
