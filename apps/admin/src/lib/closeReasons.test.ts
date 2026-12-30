import { describe, expect, it } from 'vitest'
import {
  CLOSE_REASONS,
  QUICK_CLOSE_REASONS,
  closeReasonNotice,
  closeReasonsFor,
  closeReasonSentryNotice,
  closeTakesReporterLine,
  defaultReporterLine,
  duplicateOfId,
  reporterNoticeChoice,
  reporterNoticeFields,
  reporterNoticeReady,
} from './closeReasons'

describe('close reasons', () => {
  it('quick closes leave out only grouping', () => {
    expect(CLOSE_REASONS.map((r) => r.value)).toContain('duplicate')
    expect(QUICK_CLOSE_REASONS.map((r) => r.value)).toEqual(['not_reproducible', 'wont_fix', 'working_as_intended', 'spam', 'false_alarm'])
  })

  // Pentest re-test 2026-12-04: a tester's own SDK report could only close as "No reason".
  it('offers "Test or false alarm" for every report, from a person too', () => {
    const reason = CLOSE_REASONS.find((r) => r.value === 'false_alarm')
    expect(reason?.label).toBe('Test or false alarm (nobody is told)')
    expect(QUICK_CLOSE_REASONS).toContain(reason)
  })

  // User-walk 2026-12-06: the sample bug and "Send a test report" say "dismiss it" and no reason fitted.
  it('offers "Sample data" first on a sample report only, never in lists or bulk', () => {
    expect(closeReasonsFor(true)[0]).toEqual({ value: 'sample_data', label: 'Sample data (nobody is told)' })
    expect(closeReasonsFor(false).map((r) => r.value)).not.toContain('sample_data')
    expect(QUICK_CLOSE_REASONS.map((r) => r.value)).not.toContain('sample_data')
    expect(closeReasonNotice('sample_data')).toBe('Closed as sample data: nobody is told.')
  })

  it('quotes the message the reporter gets', () => {
    expect(closeReasonNotice('not_reproducible')).toBe('The reporter sees “We couldn\'t reproduce it. Reply if it happens again.”')
    expect(closeReasonNotice('', 10)).toBe('Each reporter sees “Closed.”')
    expect(closeReasonNotice('spam', 2)).toBe('Closed as spam: reporters are not told.')
    expect(closeReasonNotice('false_alarm')).toBe('Closed as a test or false alarm: nobody is told.')
  })
})

// P1-E (2026-12-09): a user's report never closes in silence.
describe('what the reporter reads when it closes', () => {
  it('asks for a line on every reason that tells, none on silent ones or a duplicate', () => {
    for (const r of ['', 'not_reproducible', 'wont_fix', 'working_as_intended']) expect(closeTakesReporterLine(r)).toBe(true)
    for (const r of ['spam', 'false_alarm', 'sample_data', 'accepted_risk', 'duplicate']) expect(closeTakesReporterLine(r)).toBe(false)
  })

  it('prefills the line the widget shows, and sends it only when edited', () => {
    expect(reporterNoticeChoice('wont_fix')).toEqual({ tell: true, line: 'We decided not to change this.', why: '' })
    expect(defaultReporterLine('')).toBe('Closed.')
    expect(reporterNoticeFields(reporterNoticeChoice('wont_fix'), 'wont_fix')).toEqual({})
    expect(reporterNoticeFields({ tell: true, line: '  We  moved this to the roadmap. ', why: '' }, 'wont_fix')).toEqual({ reporter_line: 'We moved this to the roadmap.' })
    expect(reporterNoticeFields({ tell: false, line: '', why: ' a test ' }, 'wont_fix')).toEqual({ reporter_silent_why: 'a test' })
    expect(reporterNoticeFields({ tell: false, line: '', why: 'x' }, 'spam')).toEqual({})
  })

  it('needs a line to send or a reason not to', () => {
    expect(reporterNoticeReady({ tell: true, line: ' ', why: '' }, 'wont_fix')).toBe(false)
    expect(reporterNoticeReady({ tell: false, line: 'x', why: '' }, 'wont_fix')).toBe(false)
    expect(reporterNoticeReady({ tell: false, line: '', why: 'test' }, 'wont_fix')).toBe(true)
    expect(reporterNoticeReady({ tell: false, line: '', why: '' }, 'spam')).toBe(true)
  })
})

describe('close reasons and Sentry', () => {
  it('says which reasons archive the linked Sentry issue, matching the server rule', () => {
    expect(closeReasonSentryNotice('working_as_intended')).toContain('archived')
    expect(closeReasonSentryNotice('wont_fix')).toContain('archived')
    expect(closeReasonSentryNotice('false_alarm')).toContain('archived')
    for (const r of ['not_reproducible', 'duplicate', 'spam', '']) {
      expect(closeReasonSentryNotice(r)).toContain('stays open')
    }
  })
})

// Triage 2026-12-05: "Same as another report" said "group it first" and nothing could group a report.
describe('same as which report', () => {
  const OTHER = '13265c4d-0000-4000-8000-000000000001'
  const SELF = '3718d130-0000-4000-8000-000000000002'
  it('reads the id from a console link or a bare id', () => {
    expect(duplicateOfId(`https://mushi.kensaur.us/reports/${OTHER}?tab=triage`, SELF)).toBe(OTHER)
    expect(duplicateOfId(` ${OTHER.toUpperCase()} `, SELF)).toBe(OTHER)
  })
  it('refuses text with no id, and the report itself', () => {
    expect(duplicateOfId('13265c4d', SELF)).toBeNull()
    expect(duplicateOfId('', SELF)).toBeNull()
    expect(duplicateOfId(SELF, SELF)).toBeNull()
  })
})
