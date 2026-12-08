/**
 * FILE: packages/server/supabase/functions/_shared/judge-breakdown.ts
 * PURPOSE: The judge's grade of how the experience broke (ADR 0131, N7): what judge-batch stores
 *          and what the Judge page counts.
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

import { isEbCode, type EbCode } from './experience-breakdown.ts'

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
