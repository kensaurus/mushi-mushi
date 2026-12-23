/**
 * FILE: apps/admin/src/components/report-detail/bugCause.ts
 * PURPOSE: What the open bug says right under its title: what is going on, and why it broke. The cards
 *          further down ask here what is already said, so each sentence is on the page once.
 */

import { roundLongDecimals } from '../../lib/format'
import { reportDiagnosisView } from '../../lib/reportDiagnosis'
import { bugStory, sentenceStart } from '../reports/bugStory'
import type { ReportDetail } from './types'

/** Below this the cause is offered as a guess (the diagnosis card's own bar). */
export const LOW_CONFIDENCE = 0.7

export interface BugCause {
  /** The whole summary, less the title it often opens with; null when the title already says it, or there is none. */
  story: string | null
  /** The full diagnosis's root cause. */
  cause: string | null
  /** The cause is a guess: the page says so beside it. */
  unsure: boolean
}

/** "Title — the same with more detail" without the title: the heading is right above. */
function afterTitle(summary: string, title: string): string {
  const rest = summary.toLowerCase().startsWith(title.toLowerCase()) ? /^\s*[—–:-]\s+(\S[\s\S]*)$/.exec(summary.slice(title.length))?.[1] : null
  return rest ? sentenceStart(rest) : summary
}

/** `shownTitle` is the heading as drawn. */
export function bugCause(report: ReportDetail, shownTitle: string): BugCause {
  const view = reportDiagnosisView(report)
  const cause = view.kind === 'full' || view.kind === 'streaming' ? view.diagnosis.rootCause?.trim() || null : null
  const summary = report.summary?.trim() || null
  // With no title the heading is the summary itself, whole on hover.
  const news = summary && report.title?.trim() ? bugStory({ title: report.title, summary, description: '' }, shownTitle) : null
  return {
    story: news ? roundLongDecimals(afterTitle(summary!, shownTitle)) : null,
    cause: cause ? roundLongDecimals(cause) : null,
    unsure: report.confidence != null && report.confidence < LOW_CONFIDENCE,
  }
}
