/**
 * FILE: apps/admin/src/components/report-detail/bugCause.ts
 * PURPOSE: What the open bug says right under its title: what is going on, and why it broke. The cards
 *          further down ask here what is already said, so each sentence is on the page once.
 */

import { LOW_CONFIDENCE } from '../../lib/reportDiagnosisModel'
import { roundLongDecimals } from '../../lib/format'
import { reportDiagnosisView } from '../../lib/reportDiagnosis'
import { bugStory, sentenceStart } from '../reports/bugStory'
import { pickPrimaryFixAttempt } from '../../lib/mergeFix'
import type { ReportDetail } from './types'

export { LOW_CONFIDENCE }

export interface BugCause {
  /** The whole summary, less the title it often opens with; null when the title already says it, or there is none. */
  story: string | null
  /** The full diagnosis's root cause. */
  cause: string | null
  /** What to change, from the same diagnosis. */
  fix: string | null
  /** The cause is a guess: the page says so beside it. */
  unsure: boolean
}

/** "Title — the same with more detail" without the title: the heading is right above. */
function afterTitle(summary: string, title: string): string {
  const rest = summary.toLowerCase().startsWith(title.toLowerCase()) ? /^\s*[—–:-]\s+(\S[\s\S]*)$/.exec(summary.slice(title.length))?.[1] : null
  return rest ? sentenceStart(rest) : summary
}

/** "One sentence. — Another one." is two sentences: the dash between them says nothing. */
const withoutJoins = (text: string) => text.replace(/([.!?…。])\s+[—–]\s+/g, '$1 ')

/** `shownTitle` is the heading as drawn. */
export function bugCause(report: ReportDetail, shownTitle: string): BugCause {
  const view = reportDiagnosisView(report)
  const cause = view.kind === 'full' || view.kind === 'streaming' ? view.diagnosis.rootCause?.trim() || null : null
  const fix = view.kind === 'full' || view.kind === 'streaming' ? view.diagnosis.suggestedFix?.trim() || null : null
  const summary = report.summary?.trim() || null
  // With no title the heading is the summary itself, whole on hover.
  const news = summary && report.title?.trim() ? bugStory({ title: report.title, summary, description: '' }, shownTitle) : null
  return {
    story: news ? roundLongDecimals(withoutJoins(afterTitle(summary!, shownTitle))) : null,
    cause: cause ? roundLongDecimals(cause) : null,
    fix: fix ? roundLongDecimals(fix) : null,
    unsure: report.confidence != null && report.confidence < LOW_CONFIDENCE,
  }
}

/** When the bug reached each step of its way; a step the server has no time for shows none. */
export function stepTimes(report: ReportDetail) {
  const fix = pickPrimaryFixAttempt(report.fix_attempts)
  return {
    received: report.created_at,
    classified: report.classified_at,
    fixing: fix ? (fix.started_at ?? fix.created_at) : null,
    live: report.fixed_at ?? null,
    confirmed: report.verified_at ?? null,
  }
}
