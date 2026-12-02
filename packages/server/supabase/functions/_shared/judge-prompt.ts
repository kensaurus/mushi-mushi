/**
 * FILE: packages/server/supabase/functions/_shared/judge-prompt.ts
 * PURPOSE: The nightly judge's user prompt (judge-batch). Moved out of
 * judge-batch/index.ts so it can be tested without booting the edge function.
 */

/** The report columns judge-batch selects, as the prompt reads them. */
export interface JudgePromptReport {
  description: string | null
  user_category: string | null
  category: string | null
  severity: string | null
  summary: string | null
  component: string | null
  confidence: number | null
  stage2_analysis: unknown
  reproduction_steps: unknown
  console_logs: unknown
}

export function buildJudgeUserPrompt(report: JudgePromptReport): string {
  return `Evaluate this classification:

**Original Report:**
Description: ${report.description}
User Category: ${report.user_category}
Console Errors: ${JSON.stringify(report.console_logs ?? []).slice(0, 500)}

**LLM Classification:**
Category: ${report.category}
Severity: ${report.severity ?? 'unset'}
Summary: ${report.summary ?? 'none'}
Component: ${report.component ?? 'none'}
Confidence: ${report.confidence ?? 'unknown'}

**Stage 2 Analysis:**
${JSON.stringify(report.stage2_analysis ?? {}).slice(0, 1000)}

**Reproduction Steps:**
${JSON.stringify(report.reproduction_steps ?? []).slice(0, 500)}

Score each dimension 0-1. Be critical of vague components, miscalibrated severity, and non-actionable repro steps.`
}
