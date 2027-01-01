/**
 * FILE: packages/server/src/__tests__/fix-report-truth.test.ts
 * PURPOSE: Regression guard for glot.it 2026-10-04. Fix counts were built
 *          from attempts, so 4 reports fixed by merged PRs read "8 auto-fixes
 *          failed / OPEN PRS 7 / Retry 8 failed". Counts are now per report
 *          and from the report's current state; the dispatch guard refuses
 *          to re-run a fixed or dismissed report.
 */
import { describe, expect, it } from 'vitest'

import {
  countFixesForArea,
  credentialFailureProvider,
  deriveReportFixTruth,
  deriveReportFixTruths,
  fixDispatchResolvedBlock,
  summarizeFixTruths,
  type TruthAttempt,
  type TruthReport,
} from '../../supabase/functions/_shared/fix-report-truth.ts'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  failedFixPreviews,
  fixTruthWindowStart,
  FIX_TRUTH_WINDOW_DAYS,
} from '../../supabase/functions/_shared/fix-report-truth-load.ts'
import { reportTitle, reportTitleByAi } from '../../supabase/functions/_shared/report-display-title.ts'
import { GLOT_ATTEMPTS, GLOT_REPORT_IDS, GLOT_REPORTS } from './fixtures/glot-fix-attempts.ts'

const reportsById = new Map<string, TruthReport>(GLOT_REPORTS.map((r) => [r.id, r]))

describe('glot.it 2026-10-04 (real rows)', () => {
  it('counts 0 open PRs, 4 fixed and 1 report needing attention (the skipped one)', () => {
    const truths = deriveReportFixTruths({ attempts: GLOT_ATTEMPTS, reportsById })
    const s = summarizeFixTruths(truths.values())
    expect(s).toMatchObject({ reports: 5, fixed: 4, prOpen: 0, inFlight: 0, failed: 1 })
    // The old attempt-level numbers the console showed.
    expect(GLOT_ATTEMPTS.filter((a) => a.status === 'failed')).toHaveLength(8)
  })

  it('never offers a fixed report for retry, and points the 401 at the key, not Retry', () => {
    const truths = deriveReportFixTruths({
      attempts: GLOT_ATTEMPTS,
      reportsById,
      checkedKeyProviders: new Set(['openai']),
    })
    const s = summarizeFixTruths(truths.values())
    expect(s.retryable).toBe(0)
    const audio = truths.get(GLOT_REPORT_IDS.R_AUDIO)!
    expect(audio.state).toBe('failed')
    expect(audio.credential).toEqual({ provider: 'openai', keyHealthy: false })
    expect(audio.failureBucket).toBe('openai_key_rejected')
    for (const id of [GLOT_REPORT_IDS.R_SKIP, GLOT_REPORT_IDS.R_FETCH, GLOT_REPORT_IDS.R_LCP, GLOT_REPORT_IDS.R_CLS]) {
      expect(truths.get(id)!.state).toBe('resolved')
      expect(truths.get(id)!.retryable).toBe(false)
    }
    expect(truths.get(GLOT_REPORT_IDS.R_SKIP)!.mergedPrNumber).toBe(141)
  })

  it('makes the 401 report retryable once a working OpenAI key is on file', () => {
    const truths = deriveReportFixTruths({
      attempts: GLOT_ATTEMPTS,
      reportsById,
      healthyKeyProviders: new Set(['openai']),
      checkedKeyProviders: new Set(['openai']),
    })
    const audio = truths.get(GLOT_REPORT_IDS.R_AUDIO)!
    expect(audio.credential).toEqual({ provider: 'openai', keyHealthy: true })
    expect(audio.retryable).toBe(true)
    expect(summarizeFixTruths(truths.values()).retryable).toBe(1)
  })

  it('says "not checked yet" when no key row exists for the provider', () => {
    const truths = deriveReportFixTruths({ attempts: GLOT_ATTEMPTS, reportsById })
    expect(truths.get(GLOT_REPORT_IDS.R_AUDIO)!.credential).toEqual({ provider: 'openai', keyHealthy: null })
    expect(truths.get(GLOT_REPORT_IDS.R_AUDIO)!.retryable).toBe(false)
  })

  it('refuses to dispatch any of the 4 fixed reports, naming the merged PR', () => {
    const byReport = (id: string) => GLOT_ATTEMPTS.filter((a) => a.report_id === id)
    expect(fixDispatchResolvedBlock(reportsById.get(GLOT_REPORT_IDS.R_LCP)!, byReport(GLOT_REPORT_IDS.R_LCP))).toEqual({
      code: 'ALREADY_FIXED',
      message: 'Already fixed by PR #140 — reopen the report to dispatch again.',
    })
    expect(fixDispatchResolvedBlock(reportsById.get(GLOT_REPORT_IDS.R_AUDIO)!, byReport(GLOT_REPORT_IDS.R_AUDIO))).toBeNull()
  })

  it('previews only the unfixed report, with its title', () => {
    const truths = deriveReportFixTruths({ attempts: GLOT_ATTEMPTS, reportsById })
    const loaded = {
      truths,
      reports: new Map(GLOT_REPORTS.map((r) => [r.id, { ...r, project_id: 'p1', summary: `Title ${r.id.slice(0, 4)}` }])),
      attemptsByReport: new Map<string, TruthAttempt[]>(),
    }
    for (const a of GLOT_ATTEMPTS) {
      loaded.attemptsByReport.set(a.report_id, [...(loaded.attemptsByReport.get(a.report_id) ?? []), a])
    }
    const previews = failedFixPreviews(loaded, { projectId: 'p1' })
    expect(previews).toHaveLength(1)
    expect(previews[0]).toMatchObject({ report_id: GLOT_REPORT_IDS.R_AUDIO, id: '68b85f04', report_title: 'Title 030b' })
    expect(previews[0].error_head).toContain('401')
  })
})

describe('deriveReportFixTruth precedence', () => {
  const base = { id: 'a', report_id: 'r', created_at: '2026-10-01T00:00:00Z' }

  it('a live attempt is in flight even after an earlier failure', () => {
    const t = deriveReportFixTruth({
      reportId: 'r',
      report: { id: 'r', status: 'fixing' },
      attempts: [
        { ...base, id: 'old', status: 'failed' },
        { ...base, id: 'new', status: 'running', created_at: '2026-10-02T00:00:00Z' },
      ],
    })
    expect(t.state).toBe('in_flight')
  })

  it('an open PR is pr_open, a closed one on the latest attempt is failed but not retryable', () => {
    const open = deriveReportFixTruth({
      reportId: 'r',
      report: { id: 'r', status: 'fixing' },
      attempts: [{ ...base, status: 'completed', pr_url: 'u', pr_number: 3, pr_state: 'open' }],
    })
    expect(open.state).toBe('pr_open')
    const closed = deriveReportFixTruth({
      reportId: 'r',
      report: { id: 'r', status: 'classified' },
      attempts: [{ ...base, status: 'completed', pr_url: 'u', pr_number: 3, pr_state: 'closed' }],
    })
    expect(closed).toMatchObject({ state: 'failed', retryable: false, failureBucket: 'pr_closed_unmerged' })
  })

  it('a plain failed latest attempt on an unfixed report is retryable', () => {
    const t = deriveReportFixTruth({
      reportId: 'r',
      report: { id: 'r', status: 'classified' },
      attempts: [{ ...base, status: 'failed', error: 'review_failed: flagged for human review' }],
    })
    expect(t).toMatchObject({ state: 'failed', retryable: true, credential: null })
  })

  it("an agent's own no-PR verdict is failed but not retryable: a new run gives the same answer", () => {
    for (const failure_category of ['needs_human', 'already_fixed', 'wrong_repo', 'not_actionable']) {
      const t = deriveReportFixTruth({
        reportId: 'r',
        report: { id: 'r', status: 'classified' },
        attempts: [{ ...base, status: 'failed', failure_category, error: 'Agent says this needs a person: pick a copy.' }],
      })
      expect(t).toMatchObject({ state: 'failed', retryable: false })
    }
    const api = deriveReportFixTruth({
      reportId: 'r',
      report: { id: 'r', status: 'classified' },
      attempts: [{ ...base, status: 'failed', failure_category: 'cursor_api_error', error: 'Cursor 500' }],
    })
    expect(api.retryable).toBe(true)
  })

  it('a dismissed report never counts, and a reopened one ignores its old merge', () => {
    const merged = { ...base, status: 'completed', pr_url: 'u', pr_number: 9, pr_state: 'merged', merged_at: 'x' }
    expect(deriveReportFixTruth({ reportId: 'r', report: { id: 'r', status: 'dismissed' }, attempts: [{ ...base, status: 'failed' }] }).state).toBe('resolved')
    expect(deriveReportFixTruth({ reportId: 'r', report: { id: 'r', status: 'reopened' }, attempts: [merged] }).state).toBe('none')
    expect(fixDispatchResolvedBlock({ id: 'r', status: 'reopened' }, [merged])).toBeNull()
    expect(fixDispatchResolvedBlock({ id: 'r', status: 'dismissed' }, [])).toMatchObject({ code: 'REPORT_DISMISSED' })
    expect(fixDispatchResolvedBlock({ id: 'r', status: 'fixed' }, [])).toEqual({
      code: 'ALREADY_FIXED',
      message: 'Already fixed — reopen the report to dispatch again.',
    })
  })
})

describe('credentialFailureProvider', () => {
  it.each([
    ['Embedding API error: 401 from api.openai.com', null, 'openai'],
    ['claude_code_agent requires an Anthropic API key', null, 'anthropic'],
    ['Cursor API error 401: unauthorized', null, 'cursor'],
    ['GitHub 401 Bad credentials', null, 'github'],
    ['Cursor API 400 validation_error: envVars cannot be combined', null, null],
    ['review_failed: the fix model flagged its own change', null, null],
  ] as const)('%s → %s', (error, category, expected) => {
    expect(credentialFailureProvider(error, category)).toBe(expected)
  })
})

describe('reportTitle', () => {
  it('REGRESSION (2027-01-01): prefers the title, as the Bugs page does', () => {
    expect(reportTitle({ title: 'The cart forgets a voucher', summary: 'applyVoucher() drops state on re-render', description: 'x' })).toBe('The cart forgets a voucher')
    expect(reportTitle({ title: ' ', summary: 'applyVoucher() drops state', description: 'x' })).toBe('applyVoucher() drops state')
    expect(reportTitleByAi({ title: 'The cart forgets a voucher', summary: null })).toBe(true)
    expect(reportTitleByAi({ title: null, summary: ' ', description: 'my voucher is gone' })).toBe(false)
  })

  it('prefers the summary, else the description', () => {
    expect(reportTitle({ summary: '  Audio breaks ', description: 'x' })).toBe('Audio breaks')
    // Was cut at 80 with "…"; since 2026-12-04 the whole first sentence goes out and the console clamps it.
    expect(reportTitle({ summary: null, description: 'a'.repeat(90) })).toBe('a'.repeat(90))
    expect(reportTitle(null)).toBeNull()
  })

  // Owner 2026-12-04: "Trash controls in the Team members Actions column have no visible labels and…".
  it('never cuts a long one-sentence title at 80 characters', () => {
    const long = 'Trash controls in the Team members Actions column have no visible labels and give no hint of what they delete'
    expect(long.length).toBeGreaterThan(80)
    expect(reportTitle({ summary: long })).toBe(long)
    expect(reportTitle({ summary: null, description: `${long}. Steps: open Team.` })).toBe(long)
    expect(reportTitle({ summary: 'x '.repeat(400) })!.length).toBeLessThanOrEqual(300)
  })

  // Scorecard 2026-12-02: Fixes rows read an audit finding's whole "Title. — Description…" as the title.
  it('keeps one line: the title of a "title — description" summary, cut at its first sentence', () => {
    expect(reportTitle({ summary: 'Small icon-only controls are hard to identify across pages — The controls are small icons without labels' })).toBe(
      'Small icon-only controls are hard to identify across pages',
    )
    expect(reportTitle({ summary: 'Across 12 pages, the copy control is an icon only. — The control appears as an icon' })).toBe('Across 12 pages, the copy control is an icon only')
    expect(reportTitle({ summary: 'Audio breaks on iOS. It happens after a call.' })).toBe('Audio breaks on iOS')
    expect(reportTitle({ summary: 'A — b' })).toBe('A — b')
  })
})

describe('countFixesForArea', () => {
  it('counts open and merged PRs in that area, not failed attempts or other areas', () => {
    const failed = Array.from({ length: 95 }, (_, i) => ({
      component: 'Checkout',
      state: 'failed' as const,
      mergedPrNumber: null,
      id: i,
    }))
    const counts = countFixesForArea('Checkout', [
      ...failed,
      { component: ' Checkout ', state: 'pr_open', mergedPrNumber: null },
      { component: 'Checkout', state: 'resolved', mergedPrNumber: 8 },
      { component: 'Billing', state: 'pr_open', mergedPrNumber: null },
      { component: 'Checkout', state: 'in_flight', mergedPrNumber: null },
    ])
    expect(counts).toEqual({ drafted: 1, merged: 1 })
  })
})

describe('one window for every fix count', () => {
  it('starts 29 UTC days before today at midnight (30 days inclusive)', () => {
    expect(FIX_TRUTH_WINDOW_DAYS).toBe(30)
    expect(fixTruthWindowStart(new Date('2026-10-04T15:00:00Z'))).toBe('2026-09-05T00:00:00.000Z')
  })

  it('is the only way the dashboard, /inbox, /fixes and project rows pick reports to count', () => {
    const read = (f: string) => readFileSync(resolve(__dirname, '../../supabase/functions/api/routes', f), 'utf8')
    expect(read('dashboard.ts').match(/loadRecentFixTruths\(/g)?.length).toBe(3)
    expect(read('query-fixes-repo.ts').match(/loadRecentFixTruths\(/g)?.length).toBe(2)
    expect(read('projects-crud.ts').match(/loadRecentFixTruths\(/g)?.length).toBe(1)
  })
})
