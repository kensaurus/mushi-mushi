import { describe, expect, it } from 'vitest'
import {
  auditActionLabel,
  auditActorLabel,
  auditCountTone,
  auditPagerVisible,
  auditResourceView,
  groupAuditRuns,
  type AuditRowLike,
} from './auditView'

const row = (id: string, over: Partial<AuditRowLike> = {}): AuditRowLike => ({
  id,
  action: 'settings.updated',
  resource_type: 'github_repo',
  resource_id: '84f3eba2',
  actor_id: 'u1',
  actor_email: null,
  actor_name: 'Kenji',
  created_at: '2026-10-30T10:00:00Z',
  ...over,
})

describe('groupAuditRuns', () => {
  it('collapses consecutive identical rows and keeps them in order', () => {
    const groups = groupAuditRuns([
      row('a', { action: 'api_key.created', resource_type: 'project_api_key', resource_id: 'k1' }),
      row('b'),
      row('c'),
      row('d'),
      row('e'),
      row('f', { action: 'api_key.created', resource_type: 'project_api_key', resource_id: 'k2' }),
    ])
    expect(groups.map((g) => [g.id, g.entries.length])).toEqual([
      ['a', 1],
      ['b', 4],
      ['f', 1],
    ])
  })

  it('never merges across a different resource, actor or an event in between', () => {
    const groups = groupAuditRuns([
      row('a'),
      row('b', { resource_id: 'other' }),
      row('c', { actor_name: 'Test' }),
      row('d'),
      row('e', { action: 'report.created' }),
      row('f'),
    ])
    expect(groups).toHaveLength(6)
  })
})

describe('audit helpers', () => {
  it('labels actors by name or email, never by raw id', () => {
    expect(auditActorLabel(row('a', { actor_name: null, actor_display_email: 'x@y.z' }))).toBe('x@y.z')
    expect(auditActorLabel(row('a', { actor_name: null }))).toBe('Unnamed actor')
    expect(auditActorLabel(row('a', { actor_name: null, actor_id: null }))).toBe('system')
  })
  it('hides the pager on a single page', () => {
    expect(auditPagerVisible(1)).toBe(false)
    expect(auditPagerVisible(2)).toBe(true)
  })
  it('draws a zero failure or warning count neutral', () => {
    expect(auditCountTone('failure', 0)).toBe('neutral')
    expect(auditCountTone('warning', 0)).toBe('neutral')
    expect(auditCountTone('failure', 2)).toBe('danger')
    expect(auditCountTone('warning', 1)).toBe('warn')
  })
})

const REPORT = '0dd17364-9811-40c8-b190-12ac548db78a'
const FIX = '84f3eba2-1111-4222-8333-444455556666'

describe('auditActionLabel', () => {
  it('names a fix review in plain English, including which request it was', () => {
    expect(auditActionLabel('fix.reviewed')).toBe('Reviewed a fix')
    expect(auditActionLabel('fix.reviewed', { requested: 'verification_rerun' })).toBe('Re-checked a fix')
    expect(auditActionLabel('fix.reviewed', { requested: 'agent_pr_review_rerun' })).toBe('Re-ran the review of a fix')
    expect(auditActionLabel('fix.merge')).toBe('Merged a fix')
    expect(auditActionLabel('fix.failed')).toBe('A fix failed')
  })

  it('turns other event codes into words and keeps acronyms', () => {
    expect(auditActionLabel('settings.updated')).toBe('Settings updated')
    expect(auditActionLabel('api_key.created')).toBe('API key created')
    expect(auditActionLabel('widget.theme_set')).toBe('Widget theme set')
  })
})

describe('auditResourceView', () => {
  it('names a fix by its pull request or report instead of the attempt id', () => {
    const byReport = auditResourceView({
      resource_type: 'fix_attempt',
      resource_id: FIX,
      metadata: { report_id: REPORT, requested: 'agent_pr_review_rerun' },
    })
    expect(byReport.label).toBe('Fix · report 0dd17364')
    expect(byReport.href).toBe(`/reports/${REPORT}`)
    expect(byReport.label).not.toContain('84f3eba2')
    expect(byReport.title).toContain(FIX)

    const byPr = auditResourceView({
      resource_type: 'fix_attempt',
      resource_id: FIX,
      metadata: { report_id: REPORT, pr_number: 1284 },
    })
    expect(byPr.label).toBe('Fix · PR #1284')
    expect(byPr.href).toBe(`/reports/${REPORT}`)
  })

  it("shows the report's title, with the ids in the hover text", () => {
    const report = auditResourceView({ resource_type: 'report', resource_id: REPORT, report_id: REPORT, report_title: 'Checkout button does nothing' })
    expect(report).toEqual({ label: 'Report · Checkout button does nothing', title: `Checkout button does nothing\nreport ${REPORT}`, href: `/reports/${REPORT}` })
    // The fix row names no report itself: the server traced it.
    const fix = auditResourceView({ resource_type: 'fix_attempt', resource_id: FIX, metadata: { pr_number: 1284 }, report_id: REPORT, report_title: 'Checkout button does nothing' })
    expect(fix.label).toBe('Fix · PR #1284 · Checkout button does nothing')
    expect(fix.title).toBe(`Checkout button does nothing\nfix_attempt ${FIX}\nreport ${REPORT}`)
    expect(fix.href).toBe(`/reports/${REPORT}`)
    // No title came (restricted, deleted): the id stays.
    expect(auditResourceView({ resource_type: 'report', resource_id: REPORT, report_id: REPORT, report_title: null }).label).toBe('Report · 0dd17364')
  })

  it('keeps a readable id and links a report row to that report', () => {
    expect(auditResourceView({ resource_type: 'github_repo', resource_id: 'kensaurus/mushi-mushi' })).toEqual({
      label: 'Repository · kensaurus/mushi-mushi',
      title: 'github_repo kensaurus/mushi-mushi',
      href: null,
    })
    expect(auditResourceView({ resource_type: 'report', resource_id: REPORT }).label).toBe('Report · 0dd17364')
    expect(auditResourceView({ resource_type: 'report', resource_id: REPORT }).href).toBe(`/reports/${REPORT}`)
    // Nothing names it: only the kind. The full id is in the hover text and the opened row.
    const bare = auditResourceView({ resource_type: 'fix_attempt', resource_id: FIX })
    expect(bare.label).toBe('Fix')
    expect(bare.title).toBe(`fix_attempt ${FIX}`)
  })

  it('uses the name the change recorded when the id says nothing', () => {
    expect(auditResourceView({ resource_type: 'project_persona', resource_id: FIX, metadata: { name: 'Night-shift nurse' } }).label).toBe('Project persona · Night-shift nurse')
    expect(auditResourceView({ resource_type: 'api_key', resource_id: FIX, metadata: { label: 'Build server' } }).label).toBe('API key · Build server')
    expect(auditResourceView({ resource_type: 'project_settings', resource_id: FIX, metadata: { name: FIX } }).label).toBe('Settings')
  })

  it('reads a code that is also an object method as words', () => {
    expect(auditActionLabel('constructor')).toBe('Constructor')
    expect(auditActionLabel('fix.reviewed', { requested: 'toString' })).toBe(auditActionLabel('fix.reviewed'))
    expect(auditResourceView({ resource_type: 'constructor', resource_id: null }).label).toBe('Constructor')
  })
})
