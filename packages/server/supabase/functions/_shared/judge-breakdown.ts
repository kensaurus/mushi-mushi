/**
 * FILE: packages/server/supabase/functions/_shared/judge-breakdown.ts
 * PURPOSE: The judge's grade of how the experience broke (ADR 0131, N7): what judge-batch stores
 *          and what the Judge page counts. Also the Judge page's check against people
 *          (personAgreement): stage 2's breakdown against a person's correction.
 *
 *          Stored in `classification_evaluations.suggested_correction` (jsonb) under `breakdown`:
 *            { graded: <the report's eb_primary when graded>, agreed: boolean, suggested: code | null }
 *          No new column. The other keys of the correction are kept as they are; a grade with no
 *          correction of its own stores `{ breakdown }` only. A report with no eb_primary stores no
 *          `breakdown` at all, so it never counts in the rate.
 *
 *          Readers of suggested_correction read only category, severity and component
 *          (judge-review.ts graderPatch, isSubstantiveDisagreement), so the extra key changes
 *          nothing they do.
 *
 * Pure: no Deno, database or zod imports.
 */

import { EB_FAMILY, isEbCode, normalizeRelabels, type EbCode } from './experience-breakdown.ts'

interface BreakdownGrade {
  /** The code the judge graded: the report's eb_primary at grading time (a person may change it later). */
  graded: EbCode
  agreed: boolean
  /** The judge's code when it disagreed; null when it agreed. */
  suggested: EbCode | null
}

/**
 * The judge's breakdown answer, checked against the report. Null when the report had no valid
 * eb_primary (the judge's answer is ignored then) or the judge gave no boolean.
 */
export function breakdownGrade(
  answer: { breakdown_agreed?: unknown; suggested_breakdown?: unknown } | null | undefined,
  ebPrimary: unknown,
): BreakdownGrade | null {
  if (!isEbCode(ebPrimary)) return null
  const agreed = answer?.breakdown_agreed
  if (typeof agreed !== 'boolean') return null
  const s = answer?.suggested_breakdown
  // A "disagreement" that suggests the same code is an agreement with a slip; no suggestion when agreed.
  if (!agreed && isEbCode(s) && s === ebPrimary) return { graded: ebPrimary, agreed: true, suggested: null }
  return { graded: ebPrimary, agreed, suggested: !agreed && isEbCode(s) ? s : null }
}

/** The jsonb judge-batch writes to suggested_correction: the correction as it was, plus `breakdown`. */
export function correctionWithBreakdown(
  correction: Record<string, unknown> | null | undefined,
  grade: BreakdownGrade | null,
): Record<string, unknown> | null {
  const base = correction && typeof correction === 'object' ? correction : null
  if (!grade) return base
  return { ...(base ?? {}), breakdown: grade }
}

/**
 * The stored `agreed` read back through PostgREST's JSON path
 * (`eb_agreed:suggested_correction->breakdown->agreed`): a boolean, or null when there was none.
 */
export function storedBreakdownAgreed(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null
}

// ---- Agreement with people (ADR 0133): stage 2's breakdown against a person's correction ------

/** A report a person corrected, as the Judge stats read it (`relabels:experience->relabels`). */
export interface CorrectedReportRow {
  relabels?: unknown
  /** `reports.lane`: a Signal's label came from a rule, not stage 2. */
  lane?: string | null
  signal_promoted_at?: string | null
  /** A code-audit finding or a Sentry signal may carry a rule's label even off the Signals lane. */
  source?: string | null
  signal_kind?: string | null
}

interface PersonAgreement {
  /** Reports whose stage 2 label a person corrected in the window. */
  corrected: number
  /** Of those, how many the person left on stage 2's code in the end. */
  sameCode: number
  /** Of those, how many the person's code shares stage 2's family (Time, Reality, ...). */
  sameFamily: number
}

/**
 * Stage 2's code and the person's final code on one corrected report, or null when the report
 * has no person relabel, when the window misses it, or when the replaced label was not stage 2's.
 *
 * - The person's code: the `to` of the last person relabel; its `at` must be on or after `since`.
 * - Stage 2's code: the label the first person relabel replaced, when stage 2 set it:
 *   `from_source: 'stage2'` (recorded since 2026-12-09); before that, a stage 2 relabel just
 *   before it that set that code, or a report that was never a Signal and is no code-audit
 *   finding or Sentry signal (nothing else wrote a label then: Stage 1's first read, written since
 *   2026-12-09, always records `from_source`; a Signal a fix was taken on
 *   leaves the Signals lane, so the lane alone is not enough). A promoted Signal with neither is unknown and left out, never guessed.
 * @internal Exported for unit tests.
 */
export function stage2VersusPerson(row: CorrectedReportRow, since: number): { stage2: EbCode; person: EbCode } | null {
  const relabels = normalizeRelabels(row.relabels)
  const first = relabels.findIndex((r) => r.by === 'person')
  if (first < 0) return null
  let last = relabels[first]!
  for (const r of relabels) if (r.by === 'person') last = r
  if (!(Date.parse(last.at) >= since)) return null
  const replaced = relabels[first]!
  if (!replaced.from) return null
  if (replaced.from_source && replaced.from_source !== 'stage2') return null
  if (!replaced.from_source) {
    const before = relabels[first - 1]
    const stage2Relabel = before?.by === 'stage2' && before.to === replaced.from
    const neverSignal = row.lane !== 'signal' && !row.signal_promoted_at && row.source !== 'code_audit' && !row.signal_kind
    if (!stage2Relabel && !neverSignal) return null
  }
  return { stage2: replaced.from, person: last.to }
}

/**
 * Of the reports a person corrected since `since` (the console shows no rate under 10: apps/admin
 * lib/judgeReview.ts PERSON_AGREEMENT_MIN), how often stage 2's code matched the person's,
 * and how often its family did. The console only offers a different code than the current one,
 * so the same-code share is near zero by construction (only a later correction back to stage 2's
 * code counts); the family share is the informative one.
 */
export function personAgreement(rows: readonly CorrectedReportRow[], since: number): PersonAgreement {
  let corrected = 0
  let sameCode = 0
  let sameFamily = 0
  for (const row of rows) {
    const pair = stage2VersusPerson(row, since)
    if (!pair) continue
    corrected += 1
    if (pair.stage2 === pair.person) sameCode += 1
    if (EB_FAMILY[pair.stage2] === EB_FAMILY[pair.person]) sameFamily += 1
  }
  return { corrected, sameCode, sameFamily }
}
