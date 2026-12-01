/**
 * Where a report came from (owner's walkthrough, 2026-11-17): CloudWatch
 * alarms and a setup task read as user bugs. GET /v1/admin/reports filters by
 * `?source=` with these clauses, and the console tags each bug the same way
 * (apps/admin/src/lib/reportSourceKind.ts).
 */
import { describe, expect, it } from 'vitest'
import {
  REPORT_SOURCE_KINDS,
  SOURCE_VALUES_BY_KIND,
  isReportSourceKind,
  reportSourceKindFilter,
  reportSourceKindOf,
} from '../../supabase/functions/_shared/report-source-kind.ts'
import { combineOrGroups } from '../../supabase/functions/_shared/report-list-filters.ts'

describe('reportSourceKindOf', () => {
  it('a test wins, then a known source, then a check by its metadata or platform, else a user', () => {
    expect(reportSourceKindOf({ source: 'code_audit', metadata_source: 'admin_test_report' })).toBe('test')
    expect(reportSourceKindOf({ source: 'sentry', platform: 'audit' })).toBe('sentry')
    expect(reportSourceKindOf({ source: 'widget', metadata_source: 'audit-loop-2026-10-26', platform: 'audit' })).toBe('check')
    expect(reportSourceKindOf({ source: 'widget', metadata_source: 'audit-loop-2026-10-26' })).toBe('check')
    expect(reportSourceKindOf({ source: 'widget', platform: 'audit' })).toBe('check')
    expect(reportSourceKindOf({ source: null, metadata_source: 'code_audit' })).toBe('check')
    expect(reportSourceKindOf({ source: 'widget', metadata_source: 'admin_file', platform: 'web' })).toBe('user')
    expect(reportSourceKindOf({})).toBe('user')
  })

  // Re-check 2026-12-01 night: 10 of glot.it's 15 open bugs were BACKLOG.md rows a
  // backlog importer filed through the widget (platform 'repo'); they read "User report · 1 person".
  it('a backlog item is its own kind, by its repo platform, under any check or known source', () => {
    expect(reportSourceKindOf({ source: 'widget', platform: 'repo' })).toBe('backlog')
    expect(reportSourceKindOf({ source: 'sentry', platform: 'repo' })).toBe('sentry')
    expect(reportSourceKindOf({ source: 'widget', metadata_source: 'audit-loop-1', platform: 'repo' })).toBe('check')
    expect(reportSourceKindOf({ source: 'widget', platform: 'web' })).toBe('user')
  })
})

describe('reportSourceKindFilter', () => {
  it('maps alarms, Sentry and setup tasks to their reports.source values', () => {
    expect(reportSourceKindFilter('alarm')).toEqual({ kind: 'in', values: ['cloudwatch'] })
    expect(reportSourceKindFilter('sentry')).toEqual({ kind: 'in', values: ['sentry'] })
    expect(reportSourceKindFilter('task')).toEqual({ kind: 'in', values: ['sdk_health'] })
  })

  // Live walk 2026-12-01: an older audit loop filed findings through the widget
  // (source 'widget', metadata 'audit-loop-…', platform 'audit'); 49 read "User report".
  it('a check is its source, or a check metadata source or platform under no other kind', () => {
    const f = reportSourceKindFilter('check')
    if (f.kind !== 'or') throw new Error('expected or groups')
    for (const v of SOURCE_VALUES_BY_KIND.check) expect(f.groups[0]).toContain(v)
    expect(f.groups[0]).toContain('custom_metadata->>source.like.audit-loop*')
    expect(f.groups[0]).toContain('environment->>platform.in.(audit,code_audit)')
    expect(f.groups[0]).toContain('source.not.in.(sentry,cloudwatch,sdk_health)')
    expect(f.groups[1]).toContain('custom_metadata->>source.neq.admin_test_report')
  })

  it('a test is the "Send a test report" sample, by its metadata', () => {
    expect(reportSourceKindFilter('test')).toEqual({ kind: 'eq_meta', value: 'admin_test_report' })
  })

  it('user reports are everything else, never an alarm, a task or a test', () => {
    const f = reportSourceKindFilter('user')
    if (f.kind !== 'or') throw new Error('expected or groups')
    expect(f.groups[0]).toContain('source.is.null')
    for (const v of ['cloudwatch', 'sentry', 'sdk_health', 'site_watch']) expect(f.groups[0]).toContain(v)
    expect(f.groups[1]).toContain('custom_metadata->>source.not.in.(admin_test_report,')
    expect(f.groups[1]).toContain('custom_metadata->>source.not.like.audit-loop*')
    expect(f.groups[2]).toBe('environment->>platform.is.null,environment->>platform.not.in.(audit,code_audit,repo)')
    // ANDed with a search group as one or= value, the PostgREST form.
    expect(combineOrGroups(['summary.ilike.%x%', ...f.groups])).toMatch(/^and\(or\(summary/)
  })

  it('backlog is the repo platform, under no other kind', () => {
    const f = reportSourceKindFilter('backlog')
    if (f.kind !== 'or') throw new Error('expected or groups')
    expect(f.groups[0]).toContain('source.not.in.(sentry,cloudwatch,sdk_health,site_watch')
    expect(f.groups[1]).toContain('custom_metadata->>source.not.like.audit-loop*')
    expect(f.groups[2]).toBe('environment->>platform.eq.repo')
  })

  it('accepts only the known kinds', () => {
    expect(REPORT_SOURCE_KINDS.every(isReportSourceKind)).toBe(true)
    expect(isReportSourceKind('widget')).toBe(false)
  })
})
