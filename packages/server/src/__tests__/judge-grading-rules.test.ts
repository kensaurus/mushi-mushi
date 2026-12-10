/**
 * FILE: judge-grading-rules.test.ts
 * PURPOSE: The grader's rules live in the user prompt, in code, so the active managed judge row
 *          (global v1-baseline, which says "score a missing field 0") cannot drop them. On
 *          2026-12-08 the grader disagreed with 15 of 15 Sentry diagnoses, 13 of them only for
 *          reproduction steps a monitoring event cannot have.
 */

import { describe, expect, it } from 'vitest'
import { buildJudgeUserPrompt, JUDGE_GRADING_RULES, judgeSchema, type JudgeReportInput } from '../../supabase/functions/_shared/judge-prompt.ts'

const sentry: JudgeReportInput = {
  description: 'Failed to store embedding (captured by Sentry — no user description)',
  source: 'sentry',
  user_category: null,
  category: 'bug',
  severity: 'medium',
  summary: 'Embedding storage failed during generateAndStoreEmbedding',
  component: 'packages/server/supabase/functions/_shared/embeddings.ts: generateAndStoreEmbedding',
  confidence: 0.62,
  stage2_analysis: {},
  reproduction_steps: ['Trigger embedding generation for a report.'],
  console_logs: null,
}

describe('the grading rules', () => {
  it('are in every judge prompt, after both untrusted blocks', () => {
    const p = buildJudgeUserPrompt(sentry)
    expect(p).toContain(JUDGE_GRADING_RULES)
    expect(p.indexOf(JUDGE_GRADING_RULES)).toBeGreaterThan(p.indexOf('</pipeline_output>'))
  })

  it('keep repro out of agreement, accept an honest Unknown, and trust code-named areas the report supports', () => {
    expect(JUDGE_GRADING_RULES).toMatch(/Weak reproduction steps lower repro_quality; they never make classification_agreed false/)
    expect(JUDGE_GRADING_RULES).toMatch(/"Unknown" is an answer, not a missing field/)
    expect(JUDGE_GRADING_RULES).toMatch(/wrong only when the report contradicts it/)
    expect(JUDGE_GRADING_RULES).toMatch(/Never put "unknown" or a hedge in a correction/)
  })

  it('names the source inside the report block, and only when there is one', () => {
    const p = buildJudgeUserPrompt(sentry)
    const block = p.slice(p.indexOf('<bug_report'), p.indexOf('</bug_report>'))
    expect(block).toContain('Source: sentry')
    expect(buildJudgeUserPrompt({ ...sentry, source: null })).not.toContain('Source:')
  })

  it('the schema says agreement is severity and component, never the category or repro (review r3 P1-4)', () => {
    const agreed = judgeSchema.shape.classification_agreed.description ?? ''
    expect(agreed).toMatch(/the severity and the component\?/)
    expect(agreed).toMatch(/The category and reproduction steps never decide this/)
    expect(JUDGE_GRADING_RULES).toMatch(/classification_agreed is about the severity and the component only\. The category \(bug, slow, visual, confusing, other\) never decides it/)
    expect(judgeSchema.shape.disagreement_reason.description).toMatch(/never wrong_category/)
  })
})
