/**
 * FILE: packages/server/supabase/functions/_shared/stage1-prompt.ts
 * PURPOSE: Stage 1's user prompt (fast-filter): the scrubbed report as the
 * model reads it. Everything the reporter's device sent (description,
 * intent, chosen category, URL, browser, console, network, the app's own
 * diagnostics) sits in one <bug_report> fence: the SDK key is public, so any
 * of it can carry text written to steer a model.
 */

import { appDiagnosticsSection } from './host-diagnostics.ts'
import { reporterCategoryHint } from './report-category.ts'
import { sanitizeForLLM } from './sanitize.ts'
import { untrustedBlock, untrustedNote } from './untrusted-fence.ts'

/** Characters of the whole report block; the field caps below keep it well under. */
const REPORT_MAX = 24_000

function one(text: unknown, max: number): string {
  const t = text == null ? '' : String(text)
  return t.length > max ? `${t.slice(0, max)} [cut]` : t
}

export function buildStage1UserPrompt(scrubbedReport: any, nativePlaybook: string): string {
  const consoleErrors = (scrubbedReport.console_logs ?? [])
    .filter((l: any) => l.level === 'error' || l.level === 'warn')
    .slice(0, 10)
    .map((l: any) => `[${one(l.level, 10)}] ${one(l.message, 1000)}`)
    .join('\n')

  const failedRequests = (scrubbedReport.network_logs ?? [])
    .filter((l: any) => l.status >= 400 || l.error)
    .slice(0, 5)
    .map((l: any) => `${one(l.method, 10)} ${one(l.url, 500)} → ${one(l.status, 10) || 'FAILED'}`)
    .join('\n')

  const env = scrubbedReport.environment ?? {}

  const report = [
    `Category: ${one(scrubbedReport.user_category, 128)}`,
    reporterCategoryHint(scrubbedReport, { trusted: false }),
    `Description: ${one(scrubbedReport.description, 8000)}`,
    scrubbedReport.user_intent ? `Intent: ${one(scrubbedReport.user_intent, 1000)}` : '',
    `URL: ${one(env.url, 1000) || 'unknown'}`,
    `Browser: ${one(env.userAgent, 300) || 'unknown'}`,
    consoleErrors ? `\nConsole errors:\n${consoleErrors}` : '',
    failedRequests ? `\nFailed requests:\n${failedRequests}` : '',
    appDiagnosticsSection(scrubbedReport.custom_metadata),
  ].filter(Boolean).join('\n')

  return `## User Report
${untrustedNote(['bug_report'])}

${untrustedBlock('bug_report', report, { max: REPORT_MAX, scrub: (t) => sanitizeForLLM(t).text })}${nativePlaybook}`
}
