/**
 * FILE: packages/server/supabase/functions/test-gen-from-report/story-row.ts
 * PURPOSE: The qa_stories row test-gen-from-report writes next to its draft PR, so the
 *          generated test also shows in the QA Coverage suite. Pure, for tests.
 */

interface ReportQaStoryRow {
  project_id: string
  name: string
  prompt: string
  script: string
  script_lang: 'playwright-ts'
  browser_provider: 'local'
  schedule_cron: string
  byok_provider: null
  enabled: boolean
  user_story_node_id: null
  source: 'test_gen_from_report'
  origin_report_id: string
  generated_pr_url: string
}

export function reportQaStoryRow(input: {
  projectId: string
  reportId: string
  summary: string | null | undefined
  prompt: string
  script: string
  prUrl: string
}): ReportQaStoryRow {
  return {
    project_id: input.projectId,
    name: input.summary
      ? `Regression: ${input.summary.slice(0, 100)}`
      : `Regression test from report ${input.reportId.slice(0, 8)}`,
    prompt: input.prompt.slice(0, 2000),
    script: input.script,
    script_lang: 'playwright-ts',
    browser_provider: 'local',
    schedule_cron: '0 6 * * 1', // weekly Monday 06:00: regression guards are low-frequency
    byok_provider: null,
    // ADR 0129: off until a person turns it on. The cloud runner skips `local` stories, so an
    // enabled one would read as a guard that runs weekly when it never does.
    enabled: false,
    user_story_node_id: null,
    // The link back: which report this story guards, and the draft PR that carries the spec.
    source: 'test_gen_from_report',
    origin_report_id: input.reportId,
    generated_pr_url: input.prUrl,
  }
}
