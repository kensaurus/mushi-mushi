/**
 * FILE: packages/server/supabase/functions/_shared/judge-agreement.ts
 * PURPOSE: How often the grader agreed with the diagnosis, counted the way the Judge page's header
 *          counts it (api/routes/judge.ts agreementSummary): grades in the last 14 days, and a grade
 *          disagrees only when `classification_agreed` is false (null counts as agreed). Promise
 *          health's N7 and Home's Needs you row read this, so the three show one number
 *          (owner's review 2026-12-09: the Judge page said 0 of 15 agreed while N7 said "Nothing
 *          measured yet", because N7 read only the breakdown grade).
 *
 * Pure: no Deno or database imports.
 */

/** "Recent" on the Judge page: the same 14 days. */
export const JUDGE_AGREEMENT_DAYS = 14
/** The Judge page's target (AGREEMENT_TARGET_PCT in the console), as a share. */
export const JUDGE_AGREEMENT_BAR = 0.8
/** Home's Needs you row waits for this many grades, so two unlucky grades never raise it. */
export const JUDGE_AGREEMENT_MIN_GRADED = 10

export interface JudgeGradeRow {
  created_at: string
  classification_agreed: boolean | null
}

/** Grades and agreements among `rows` (already read for the window), with the newest grade's time. */
export function diagnosisAgreement(rows: readonly JudgeGradeRow[]): { graded: number; agreed: number; lastAt: string | null } {
  let agreed = 0
  let last: number | null = null
  for (const r of rows) {
    if (r.classification_agreed !== false) agreed += 1
    const t = Date.parse(r.created_at)
    if (Number.isFinite(t) && (last === null || t > last)) last = t
  }
  return { graded: rows.length, agreed, lastAt: last === null ? null : new Date(last).toISOString() }
}

/** True when Home should say the grader disagrees too often: enough grades, under the bar. */
export function judgeAgreementNeedsYou(a: { graded: number; agreed: number }): boolean {
  return a.graded >= JUDGE_AGREEMENT_MIN_GRADED && a.agreed / a.graded < JUDGE_AGREEMENT_BAR
}
