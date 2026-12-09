/**
 * FILE: packages/server/src/__tests__/acceptance-check.test.ts
 * PURPOSE: D20 (owner's reviewer, 2026-12-09): an acceptance check made at triage from a report's
 *          criteria. Its criteria, its address (never from report text alone), its row, and what
 *          the bug page says about it.
 */
import { describe, expect, it } from 'vitest'
import {
  ACCEPTANCE_CRITERIA_MAX,
  acceptanceCriteriaFrom,
  acceptanceState,
  acceptanceStoryRow,
  acceptanceTarget,
  criteriaForCheck,
} from '../../supabase/functions/_shared/acceptance-check.ts'

// The shape of report 156e1414's description (paraphrased; four criteria after "Acceptance:").
const DESCRIPTION =
  'The fix page shows a long SQL block first. Expected: the objects table comes first. ' +
  'Acceptance: no inline SQL or code block over 20 lines on the page; the table is shown before any SQL; ' +
  '"View SQL" is collapsed by default and copies the full SQL; a test fails on the current page.'

describe('acceptanceCriteriaFrom', () => {
  it('reads the list after "Acceptance:", one per ";"', () => {
    expect(acceptanceCriteriaFrom(DESCRIPTION)).toEqual([
      'no inline SQL or code block over 20 lines on the page',
      'the table is shown before any SQL',
      '"View SQL" is collapsed by default and copies the full SQL',
      'a test fails on the current page',
    ])
  })

  it('reads a bullet list up to the blank line, and the other headings', () => {
    expect(acceptanceCriteriaFrom('Broken.\n\nAcceptance criteria:\n- Save shows a toast\n- The list updates\n\nThanks')).toEqual(['Save shows a toast', 'The list updates'])
    expect(acceptanceCriteriaFrom('Done when: the badge says 3.')).toEqual(['the badge says 3'])
    expect(acceptanceCriteriaFrom('受け入れ条件：ボタンが表示される；保存できる')).toEqual(['ボタンが表示される', '保存できる'])
  })

  it('nothing when the reporter wrote no criteria', () => {
    expect(acceptanceCriteriaFrom('It broke when I clicked save.')).toEqual([])
    expect(acceptanceCriteriaFrom(null)).toEqual([])
    expect(acceptanceCriteriaFrom('Acceptance: ;;')).toEqual([])
  })

  it('keeps at most the cap', () => {
    const many = `Acceptance: ${Array.from({ length: 20 }, (_, i) => `item number ${i}`).join('; ')}`
    expect(acceptanceCriteriaFrom(many)).toHaveLength(ACCEPTANCE_CRITERIA_MAX)
  })
})

describe('criteriaForCheck', () => {
  const expected = { stage1_classification: { expected: 'The table should appear first.' } }
  it('prefers the reporter list; Stage 1 "expected" only for the console action', () => {
    expect(criteriaForCheck({ description: DESCRIPTION, ...expected }, { allowExpected: true })?.from).toBe('reporter')
    expect(criteriaForCheck({ description: 'x', ...expected }, { allowExpected: true })).toEqual({ criteria: ['The table should appear first.'], from: 'expected' })
    expect(criteriaForCheck({ description: 'x', ...expected }, { allowExpected: false })).toBeNull()
    expect(criteriaForCheck({ description: 'x', stage1_classification: { expected: 'unknown' } }, { allowExpected: true })).toBeNull()
  })
})

describe('acceptanceTarget', () => {
  it('the app address with the report page path on the same host', () => {
    expect(acceptanceTarget('https://app.example.com', 'https://app.example.com/settings/security?token=x')).toBe('https://app.example.com/settings/security')
  })
  it('never another host from the report, and nothing without an address', () => {
    expect(acceptanceTarget('https://app.example.com', 'https://evil.example.net/steal')).toBe('https://app.example.com/')
    expect(acceptanceTarget(null, 'https://app.example.com/x')).toBeNull()
    expect(acceptanceTarget('http://localhost:3000', 'http://localhost:3000/x')).toBeNull()
  })
})

describe('acceptanceStoryRow', () => {
  const base = {
    projectId: 'p1', reportId: 'r1234567-aaaa', summary: 'SQL shown first', criteria: ['the table is shown before any SQL'],
    targetUrl: 'https://app.example.com/fix', approvalStatus: 'approved' as const, automationMode: 'auto' as const,
    generationModel: 'm', approvedBy: null as string | null, approvedAt: null as string | null,
  }
  const PERSON = '6000000d-0000-4000-8000-000000000000'
  const YAML = 'htmlOnly: true\nassertContains: ["View SQL"]\n'
  it('a person who asked on the bug page is its approver; a check triage made has none', () => {
    expect(acceptanceStoryRow({ ...base, firecrawlActions: YAML, approvedBy: PERSON, approvedAt: '2026-12-10T00:00:00.000Z' })).toMatchObject({
      acceptance_approved_by: PERSON, acceptance_approved_at: '2026-12-10T00:00:00.000Z',
    })
    // auto mode: approved to run, but no person approved it, so it does not count yet.
    expect(acceptanceStoryRow({ ...base, firecrawlActions: YAML })).toMatchObject({ approval_status: 'approved', enabled: true, acceptance_approved_by: null, acceptance_approved_at: null })
  })
  it('fails closed on an approver that is not a person\'s id, or no time', () => {
    for (const [by, at] of [['system', '2026-12-10T00:00:00.000Z'], ['', '2026-12-10T00:00:00.000Z'], [PERSON, null], [PERSON, 'not a date']] as const) {
      expect(acceptanceStoryRow({ ...base, firecrawlActions: YAML, approvedBy: by, approvedAt: at })).toMatchObject({ acceptance_approved_by: null, acceptance_approved_at: null })
    }
  })
  it('a runnable cloud row, flagged as an acceptance check, run daily', () => {
    const row = acceptanceStoryRow({ ...base, firecrawlActions: 'actions:\n  - type: wait\n    milliseconds: 500\nmustNotContain: ["CREATE POLICY"]\n' })
    expect(row).toMatchObject({
      browser_provider: 'firecrawl_actions', target_url: 'https://app.example.com/fix', source: 'test_gen_from_report', origin_report_id: 'r1234567-aaaa',
      acceptance_check: true, acceptance_criteria: base.criteria, enabled: true, approval_status: 'approved', schedule_cron: '0 6 * * *',
    })
    // Left null: the database's clock decides which run came first.
    expect(row).not.toHaveProperty('acceptance_script_at')
  })
  it('waits for approval in review mode', () => {
    const row = acceptanceStoryRow({ ...base, approvalStatus: 'pending_review', automationMode: 'review', firecrawlActions: 'htmlOnly: true\nassertContains: ["View SQL"]\n' })
    expect(row).toMatchObject({ enabled: false, approval_status: 'pending_review' })
  })
  it('no row when the actions cannot run, or check nothing (a check that always passes)', () => {
    expect(acceptanceStoryRow({ ...base, firecrawlActions: 'actions:\n  - type: executeJavascript\n' })).toBeNull()
    expect(acceptanceStoryRow({ ...base, firecrawlActions: 'actions:\n  - type: wait\n' })).toBeNull()
  })
})

describe('acceptanceState: what the bug page says', () => {
  const LIVE = '2026-12-05T00:00:00.000Z'
  const h = (n: number) => new Date(Date.parse(LIVE) + n * 3_600_000).toISOString()
  const cloud = { approval_status: 'approved', enabled: true, browser_provider: 'firecrawl_actions', target_url: 'https://app.example.com/x' }

  it('before the fix is live', () => {
    expect(acceptanceState({ ...cloud, approval_status: 'pending_review', enabled: false, liveAt: null, runsAfterLive: [] })).toBe('needs_approval')
    expect(acceptanceState({ ...cloud, liveAt: null, runsAfterLive: [] })).toBe('waiting_first')
    expect(acceptanceState({ ...cloud, last_run_status: 'error', liveAt: null, runsAfterLive: [] })).toBe('cannot_run')
    expect(acceptanceState({ ...cloud, last_run_status: 'timeout', liveAt: null, runsAfterLive: [] })).toBe('cannot_run')
    expect(acceptanceState({ ...cloud, baseline_status: 'failed', baseline_at: h(-5), liveAt: null, runsAfterLive: [] })).toBe('caught_bug')
    expect(acceptanceState({ ...cloud, baseline_status: 'passed', baseline_at: h(-5), liveAt: null, runsAfterLive: [] })).toBe('passed_first')
    expect(acceptanceState({ ...cloud, browser_provider: 'local', liveAt: null, runsAfterLive: [] })).toBe('not_in_cloud')
  })

  it('after the fix went live', () => {
    const failedFirst = { ...cloud, baseline_status: 'failed', baseline_at: h(-5), liveAt: LIVE }
    expect(acceptanceState({ ...failedFirst, runsAfterLive: [] })).toBe('waiting_after')
    expect(acceptanceState({ ...failedFirst, runsAfterLive: [{ status: 'passed', finished_at: h(2) }] })).toBe('confirmed')
    expect(acceptanceState({ ...failedFirst, runsAfterLive: [{ status: 'passed', finished_at: h(2) }, { status: 'failed', finished_at: h(3) }] })).toBe('failing_after')
    expect(acceptanceState({ ...failedFirst, runsAfterLive: [{ status: 'timeout', finished_at: h(2) }] })).toBe('failing_after')
    expect(acceptanceState({ ...cloud, baseline_status: 'passed', baseline_at: h(-5), liveAt: LIVE, runsAfterLive: [{ status: 'passed', finished_at: h(2) }] })).toBe('passed_first')
  })

  it('made, or first run, only after the fix went live: it cannot prove this fix', () => {
    expect(acceptanceState({ ...cloud, liveAt: LIVE, runsAfterLive: [] })).toBe('too_late')
    expect(acceptanceState({ ...cloud, baseline_status: 'failed', baseline_at: h(1), liveAt: LIVE, runsAfterLive: [{ status: 'passed', finished_at: h(2) }] })).toBe('too_late')
    expect(acceptanceState({ ...cloud, baseline_status: 'passed', baseline_at: h(1), liveAt: LIVE, runsAfterLive: [] })).toBe('too_late')
  })
})
