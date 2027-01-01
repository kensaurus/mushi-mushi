import { describe, expect, it } from 'vitest'
import { REPORT_SOURCE_FILTER_OPTIONS, REPORT_SOURCE_META, reportSectionTitle, reportSourceKind, reportSourceLabel, showsSeverity } from './reportSourceKind'

// Live walk 2026-12-01 (W5): 49 code-audit findings an older audit loop filed
// through the widget read "User report" and topped "Fix first".
describe('a check filed under another source', () => {
  it('reads the metadata source and the platform, from the list row or the whole row', () => {
    expect(reportSourceKind({ source: 'widget', metadata_source: 'audit-loop-2026-10-26' })).toBe('check')
    expect(reportSourceKind({ source: 'widget', environment: { platform: 'audit' } })).toBe('check')
    expect(reportSourceKind({ source: 'widget', custom_metadata: { source: 'code_audit' } })).toBe('check')
    expect(reportSourceKind({ source: null, custom_metadata: { source: 'admin_test_report' } })).toBe('test')
    // A known source still wins, and a person's widget report stays a user report.
    expect(reportSourceKind({ source: 'sentry', environment: { platform: 'audit' } })).toBe('sentry')
    expect(reportSourceKind({ source: 'widget', environment: { platform: 'web' } })).toBe('user')
  })

  it('labels a code-audit finding "Code audit" and the bug page section follows the source', () => {
    expect(reportSourceLabel({ source: 'widget', environment: { platform: 'audit' } })).toBe('Code audit')
    expect(reportSourceLabel({ source: 'code_audit' })).toBe('Code audit')
    expect(reportSourceLabel({ source: 'site_watch' })).toBe('Mushi Mushi check')
    expect(reportSourceLabel({ source: 'security_advisory' })).toBe('Library update')
    expect(reportSourceLabel({ source: 'library_modernizer' })).toBe('Library update')
    expect(reportSourceLabel({ source: 'widget' })).toBe('User report')
    expect(reportSectionTitle('user')).toBe('User report')
    expect(reportSectionTitle('check')).toBe('What the check found')
    expect(reportSectionTitle('sentry')).toBe('Sentry error')
  })
})

describe('reportSourceKind', () => {
  // Owner's walkthrough, 2026-11-17: alarms and a setup task read as user bugs.
  it('names alarms, Sentry, setup tasks, checks and tests; everything else is a user report', () => {
    expect(reportSourceKind({ source: 'cloudwatch' })).toBe('alarm')
    expect(reportSourceKind({ source: 'sentry' })).toBe('sentry')
    expect(reportSourceKind({ source: 'sdk_health' })).toBe('task')
    expect(reportSourceKind({ source: 'site_watch' })).toBe('check')
    expect(reportSourceKind({ source: null, metadata_source: 'admin_test_report' })).toBe('test')
    // The new-project sample and the demo seed are tagged Test too (ADR 0075 §10).
    expect(reportSourceKind({ source: 'api', metadata_source: 'mushi_sample' })).toBe('test')
    expect(reportSourceKind({ source: 'api', metadata_source: 'mushi-marketing-seed' })).toBe('test')
    expect(reportSourceKind({ source: 'widget' })).toBe('user')
    expect(reportSourceKind({})).toBe('user')
  })

  it('every kind has a glyph (a shape, not colour alone) and a filter option', () => {
    for (const meta of Object.values(REPORT_SOURCE_META)) expect(meta.glyph.trim()).not.toBe('')
    expect(new Set(Object.values(REPORT_SOURCE_META).map((m) => m.glyph)).size).toBe(7)
    // Library updates are a filter of their own: Open leaves them out (server open-bugs.ts).
    expect(REPORT_SOURCE_FILTER_OPTIONS.map((o) => o.value).sort()).toEqual([...Object.keys(REPORT_SOURCE_META), 'update'].sort())
  })

  it('a setup task or a test gets no bug severity', () => {
    expect(showsSeverity('task')).toBe(false)
    expect(showsSeverity('test')).toBe(false)
    expect(showsSeverity('alarm')).toBe(true)
    expect(showsSeverity('user')).toBe(true)
  })
})

// Re-check 2026-12-01 night (R2): 10 of glot.it's 15 open bugs were BACKLOG.md rows a
// backlog importer filed through the widget, tagged "User report" with an anonymous reporter.
describe('a backlog item', () => {
  it('is its own kind by its repo platform, labelled Backlog, never a user report', () => {
    const row = { source: 'widget', environment: { platform: 'repo', url: 'https://github.com/o/r/blob/main/docs/BACKLOG.md' } }
    expect(reportSourceKind(row)).toBe('backlog')
    expect(reportSourceLabel(row)).toBe('Backlog')
    expect(reportSectionTitle('backlog')).toBe('Backlog item')
    expect(reportSourceKind({ source: 'widget', env_platform: 'repo' })).toBe('backlog')
    // A known source or a check still wins.
    expect(reportSourceKind({ source: 'sentry', environment: { platform: 'repo' } })).toBe('sentry')
    expect(REPORT_SOURCE_FILTER_OPTIONS.find((o) => o.value === 'backlog')?.label).toBe('Backlog')
  })
})
