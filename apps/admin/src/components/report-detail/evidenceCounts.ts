/**
 * FILE: apps/admin/src/components/report-detail/evidenceCounts.ts
 * PURPOSE: What each row of the bug page's Evidence area holds, counted, so a folded row still
 *          says it ("Console · 3 errors"), and whether it shows an error. A row that shows an
 *          error never starts folded (console review 2026-12-18, P1).
 *
 * Errors are counted the way the panels draw them: a console line by its level, or the level
 * written in its message (ReportEvidence's ConsoleLogs); a request by an error status or a
 * transport error.
 */

import { inferLevelFromMessage, normaliseConsoleLevel } from './reportLogFormat'
import type { ReportDetail } from './types'

interface EvidenceCounts {
  consoleLines: number
  consoleErrors: number
  networkRequests: number
  networkFailed: number
  backendSpans: number
  vitals: number
  vitalsAboveNormal: number
  reproSteps: number
}

type CountedReport = Pick<ReportDetail, 'console_logs' | 'network_logs' | 'performance_metrics' | 'repro_timeline'> &
  Partial<Pick<ReportDetail, 'backend_spans' | 'anomalies'>>

/** A request failed: an HTTP error status, or a transport error. Status 0 alone is not one: an opaque
 *  no-cors response reads 0, and the panel draws it neutral. */
function requestFailed(r: { status: number; error?: string }): boolean {
  return r.status >= 400 || Boolean(r.error)
}

export function evidenceCounts(report: CountedReport): EvidenceCounts {
  const logs = report.console_logs ?? []
  const requests = report.network_logs ?? []
  return {
    consoleLines: logs.length,
    consoleErrors: logs.filter((l) => inferLevelFromMessage(l.message, normaliseConsoleLevel(l.level)) === 'error').length,
    networkRequests: requests.length,
    networkFailed: requests.filter(requestFailed).length,
    backendSpans: report.backend_spans?.length ?? 0,
    vitals: report.performance_metrics ? Object.keys(report.performance_metrics).length : 0,
    vitalsAboveNormal: report.anomalies?.length ?? 0,
    reproSteps: Array.isArray(report.repro_timeline) ? report.repro_timeline.length : 0,
  }
}

/** "1 error", "3 errors". */
export function countWords(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}
