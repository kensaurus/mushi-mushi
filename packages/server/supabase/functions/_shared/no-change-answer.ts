/**
 * FILE: packages/server/supabase/functions/_shared/no-change-answer.ts
 * PURPOSE: The reason fix-worker stores when its model changed nothing,
 *          without the sentences that only repeat the report (report
 *          818d37be). Apart from no-change-reason.ts so `api`, which bundles
 *          that file through bug-state.ts, does not carry this code.
 *
 * USAGE: fix-worker/index.ts recordNoChangeVerdict.
 *
 * NOTES: Pure, no Deno globals: vitest imports it directly. Sentences end as
 *        in bug-state.ts agentReasonHead: never inside a file name.
 */

import { restatesReport, type ReportWords } from './no-change-reason.ts'

/** Stored when the whole answer repeated the report; bug-state.ts THIN_EVIDENCE reads "could not find a cause". */
export const NO_CAUSE_REASON = 'Could not find a cause in the code it read; its answer only repeated the report.'

/** The answer without the sentences that repeat the report. */
export function dropRestated(answer: string, report: ReportWords | null | undefined): string {
  return answer
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])/)
    .map((s) => s.trim())
    .filter((s) => s && !restatesReport(s, report))
    .join(' ')
}

/** The reason fix-worker stores for a no-change answer; NO_CAUSE_REASON when nothing else is left. */
export function noChangeReason(answer: string, report: ReportWords | null | undefined): string {
  return dropRestated(answer, report) || NO_CAUSE_REASON
}
