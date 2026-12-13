/**
 * FILE: packages/server/supabase/functions/_shared/no-change-reason.ts
 * PURPOSE: A fix agent that changes nothing must not hand the report back to
 *          the owner as the question. Its answer often only restated the
 *          symptom ("returns 500 when the handler throws"), and the bug page
 *          quoted that as "The coding agent needs your decision: …", which
 *          nobody can answer (report 818d37be).
 *
 * OVERVIEW:
 * - restatesReport: one sentence whose content words are the report's own.
 * - dropRestated: the answer without those sentences ('' when nothing is left).
 * - noChangeReason: what fix-worker stores; NO_CAUSE_REASON when the answer
 *   only repeated the report.
 * - NO_CAUSE_LINE: what the bug page says instead of quoting the echo.
 *
 * USAGE: bug-state.ts (verdictLine, failedState) screens reasons already
 *        stored; fix-worker/index.ts (recordNoChangeVerdict) screens new ones.
 *
 * NOTES: Pure, no Deno globals: vitest imports it directly. Word overlap only;
 *        a sentence that names anything the report does not (a file, a log
 *        line, a version) keeps enough new words to pass.
 */

export interface ReportWords {
  summary?: string | null
  description?: string | null
}

/** Stored by fix-worker when the model's whole answer repeated the report. */
export const NO_CAUSE_REASON = 'Found no cause in the code it read; its answer only repeated the report.'

/** The bug page's line for an answer that only repeated the report. */
export const NO_CAUSE_LINE =
  'The coding agent found no cause in the code it read. Add a reproduction or a log line, or decide what to do with this bug.'

const STOP = new Set(
  (
    'a an the and or but of to in on at for from by with as is are was were be been being it its this that these those ' +
    'when then than if so not no do does did has have had can could will would should may might i we you he she they ' +
    'there here which what who whom whose why how also just only still again very report reported says said user users ' +
    'bug issue problem symptom described page'
  ).split(' '),
)

/** The description's opening is compared, never all of it: a long description shares words with anything. */
const DESCRIPTION_HEAD = 300

function contentWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w && !STOP.has(w) && (w.length > 2 || /\d/.test(w)))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
}

/** True when at least 80% of the sentence's content words are in the summary or the description's opening. */
export function restatesReport(sentence: string, report: ReportWords | null | undefined): boolean {
  const words = contentWords(sentence)
  if (words.length < 2) return false
  const sources = [report?.summary ?? '', (report?.description ?? '').slice(0, DESCRIPTION_HEAD)]
  return sources.some((source) => {
    const known = new Set(contentWords(source))
    if (known.size < 2) return false
    return words.filter((w) => known.has(w)).length / words.length >= 0.8
  })
}

/** Same sentence ends as bug-state.ts agentReasonHead: never inside a file name. */
function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** The answer without the sentences that repeat the report. */
export function dropRestated(answer: string, report: ReportWords | null | undefined): string {
  return sentences(answer)
    .filter((s) => !restatesReport(s, report))
    .join(' ')
}

/** The reason fix-worker stores for a no-change answer. */
export function noChangeReason(answer: string, report: ReportWords | null | undefined): string {
  const flat = answer.replace(/\s+/g, ' ').trim()
  if (!flat) return NO_CAUSE_REASON
  return dropRestated(flat, report) || NO_CAUSE_REASON
}
