/**
 * FILE: packages/server/supabase/functions/_shared/stage1-prompt.ts
 * PURPOSE: Stage 1's user prompt (fast-filter): the scrubbed report as the
 * model reads it. Moved out of fast-filter/index.ts so it can be tested
 * without booting the edge function.
 */

import { appDiagnosticsSection } from './host-diagnostics.ts'
import { reporterCategoryHint } from './report-category.ts'

export function buildStage1UserPrompt(scrubbedReport: any, nativePlaybook: string): string {
  const consoleErrors = (scrubbedReport.console_logs ?? [])
    .filter((l: any) => l.level === 'error' || l.level === 'warn')
    .slice(0, 10)
    .map((l: any) => `[${l.level}] ${l.message}`)
    .join('\n')

  const failedRequests = (scrubbedReport.network_logs ?? [])
    .filter((l: any) => l.status >= 400 || l.error)
    .slice(0, 5)
    .map((l: any) => `${l.method} ${l.url} → ${l.status || 'FAILED'}`)
    .join('\n')

  const env = scrubbedReport.environment ?? {}

  return `## User Report
- Category: ${scrubbedReport.user_category}
${reporterCategoryHint(scrubbedReport, { trusted: false })}
- Description: ${scrubbedReport.description}
${scrubbedReport.user_intent ? `- Intent: ${scrubbedReport.user_intent}` : ''}

## Context
- URL: ${env.url || 'unknown'}
- Browser: ${env.userAgent || 'unknown'}
${consoleErrors ? `\n## Console Errors\n${consoleErrors}` : ''}
${failedRequests ? `\n## Failed Requests\n${failedRequests}` : ''}${appDiagnosticsSection(scrubbedReport.custom_metadata)}${nativePlaybook}`
}
