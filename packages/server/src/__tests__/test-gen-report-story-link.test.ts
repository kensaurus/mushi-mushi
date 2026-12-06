/**
 * FILE: packages/server/src/__tests__/test-gen-report-story-link.test.ts
 * PURPOSE: The QA story test-gen-from-report writes points back at its report. It was inserted
 *          without origin_report_id or source (both columns exist; source defaulted to 'manual'),
 *          so the story could not be traced to the report or the draft PR it came from.
 */
import { describe, expect, it } from 'vitest'

import { reportQaStoryRow } from '../../supabase/functions/test-gen-from-report/story-row.ts'

const input = {
  projectId: 'p1',
  reportId: '11111111-2222-3333-4444-555555555555',
  summary: 'Checkout button does nothing',
  prompt: 'x'.repeat(2500),
  script: "import { test } from '@playwright/test'\n",
  prUrl: 'https://github.com/o/r/pull/7',
}

describe('reportQaStoryRow', () => {
  it('links the story to its report and its draft PR', () => {
    const row = reportQaStoryRow(input) as unknown as Record<string, unknown>
    expect(row.origin_report_id).toBe(input.reportId)
    expect(row.source).toBe('test_gen_from_report')
    expect(row.generated_pr_url).toBe(input.prUrl)
  })

  it('keeps the existing name, prompt cap and schedule', () => {
    const row = reportQaStoryRow(input)
    expect(row.name).toBe('Regression: Checkout button does nothing')
    expect(row.prompt).toHaveLength(2000)
    expect(row.schedule_cron).toBe('0 6 * * 1')
    expect(reportQaStoryRow({ ...input, summary: null }).name).toBe('Regression test from report 11111111')
  })
})
