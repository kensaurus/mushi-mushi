/**
 * FILE: apps/admin/src/lib/evidenceClaims.ts
 * PURPOSE: The bug page's evidence, one line per claim (P1-C, owner review 2026-12-09). One chip
 *          said "One sign · provisional" for a report with both words and a picture: it graded
 *          the breakdown (a first read is held at One sign) and read as if the bug itself were in
 *          doubt. A report makes three claims, each with its own evidence:
 *            What happened  the signs that it occurred (ADR 0133 ladder: Guess, One sign, Two kinds
 *                           of evidence agree, Reproduced), never held down by a first read;
 *            How it broke   who named the breakdown: a first read (provisional), the diagnosis,
 *                           a person, the reporter or a fixed rule;
 *            Is it fixed    no fix yet, a fix on the way, merged, live but not confirmed, or
 *                           confirmed and by what (ADR 0139: never "Fixed" below E4).
 *          Pure, so the strip stays thin and the wording per state is tested.
 */

import { EVIDENCE_LEVELS, evidenceSentence, happenedEvidence, isConfirmedLive, type AssessableReport, type LiveConfirmation } from './assessment'
import { mergedWords, type BugState } from './bugState'
import { CONFIRMED_WORD, LIVE_WORD } from './doneWords'
import { FIRST_READ_LINE } from './experienceView'

export interface ClaimsReport extends AssessableReport {
  experience?: unknown
  status?: string | null
  stage2_model?: string | null
  live_confirmation?: LiveConfirmation | null
  /** `action.kind` 'review_pr' on needs_you: a fix PR is open and waits for a person. */
  bug_state?: (Pick<BugState, 'state'> & Partial<Pick<BugState, 'label' | 'no_go_live'>> & { action?: Pick<BugState['action'], 'kind'> | null }) | null
}

export interface ClaimLine {
  id: 'happened' | 'broke' | 'fixed'
  label: string
  text: string
  /** Not settled: shown muted with a dotted underline (a first read, a guess, a fix not confirmed). */
  provisional: boolean
  hint: string | null
}

/** Who proved the fix works, in a few words (the long sentences are assessment.ts CONFIRMED_BY_LINE). */
const CONFIRMED_BY_SHORT: Readonly<Record<LiveConfirmation['by'], string>> = {
  person: 'a person said it works',
  check: 'its check passed again',
  acceptance: 'its acceptance check passed live',
  signal: 'the error has not come back for 3 days',
}

/** Who named the breakdown, by `experience.source`. A first read is handled apart. */
const BROKE_BY: Readonly<Record<string, string>> = {
  stage2: 'Checked by the diagnosis',
  person: "A person's call",
  reporter: "The reporter's choice",
  signal_rule: 'Set by a fixed rule',
  check_rule: 'Set by a fixed rule',
}

const DONE_BELOW_E4: ReadonlySet<string> = new Set(['fixed', 'resolved', 'completed'])

/** What happened: the signs that it occurred, at most Reproduced (a live fix is the third line's). */
function happened(report: ClaimsReport): ClaimLine {
  // The same recount as a Bugs row's hover and the diagnosis graph (assessment.ts happenedEvidence).
  const seen = happenedEvidence(report)
  const below = EVIDENCE_LEVELS.indexOf(seen.level) < 3
  return {
    id: 'happened',
    label: 'What happened',
    // A calibrated probability word leads, as before ("Likely, reproduced"); none is calibrated yet.
    text: evidenceSentence(seen),
    // Only a guess (no sign at all) reads as unsettled; below Reproduced the hover still says so.
    provisional: seen.level === 'E0',
    hint: below ? 'Provisional until a test or an agent reproduces it.' : null,
  }
}

/** How it broke: who named the breakdown. */
function broke(report: ClaimsReport): ClaimLine {
  const source = report.experience && typeof report.experience === 'object' ? (report.experience as { source?: unknown }).source : null
  if (source === 'stage1') {
    // The diagnosis ran but did not name a breakdown (it ran before breakdowns were recorded, or named none).
    const ranWithout = Boolean(report.stage2_model)
    return {
      id: 'broke',
      label: 'How it broke',
      text: ranWithout ? 'First read; the diagnosis did not check it' : FIRST_READ_LINE,
      provisional: true,
      hint: 'A quick first read. It does not move the bug up Fix first until the diagnosis or a person checks it.',
    }
  }
  const by = typeof source === 'string' ? BROKE_BY[source] : undefined
  return { id: 'broke', label: 'How it broke', text: by ?? 'Who named it is not recorded', provisional: false, hint: null }
}

/** Is it fixed: the fix's state, Confirmed only at E4 (ADR 0139). */
function fixed(report: ClaimsReport): ClaimLine {
  const line = (text: string, provisional: boolean, hint: string | null = null): ClaimLine => ({ id: 'fixed', label: 'Is it fixed', text, provisional, hint })
  const notConfirmed = 'Nobody has confirmed the fix works for people yet.'
  if (report.live_confirmation) return line(`${CONFIRMED_WORD}: ${CONFIRMED_BY_SHORT[report.live_confirmation.by]}`, false)
  if (isConfirmedLive(report)) return line(CONFIRMED_WORD, false)
  const status = (report.status ?? '').toLowerCase()
  switch (report.bug_state?.state) {
    case 'live': return line(`${LIVE_WORD}, not confirmed yet`, true, notConfirmed)
    case 'merged': return line(mergedWords(report.bug_state), true, notConfirmed)
    case 'drafting': return line('A fix is on the way', false)
    case 'ready_to_review': return line('A fix waits for review', false)
    case 'fix_failed': return line('The last fix failed', false)
    // A fix PR is open and waits for your decision (review asked for changes, a scope to check, …).
    // It fell through to "No fix yet" beside "Merge PR" (r8 walk #27, report 17d139cb).
    case 'needs_you': if (report.bug_state?.action?.kind === 'review_pr') return line('A fix waits for your decision', false)
      break
    case 'closed': return line(status === 'dismissed' ? 'Dismissed' : 'Closed, not confirmed', status !== 'dismissed', status === 'dismissed' ? null : notConfirmed)
  }
  // An API older than the console sends no bug_state: the status says as much as it can.
  if (DONE_BELOW_E4.has(status)) return line(`${LIVE_WORD}, not confirmed yet`, true, notConfirmed)
  if (status === 'fixing') return line('A fix is on the way', false)
  if (status === 'dismissed') return line('Dismissed', false)
  return line('No fix yet', false)
}

/** The three claims, in reading order. */
export function evidenceClaims(report: ClaimsReport): ClaimLine[] {
  return [happened(report), broke(report), fixed(report)]
}
