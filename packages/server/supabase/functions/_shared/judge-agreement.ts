/**
 * FILE: packages/server/supabase/functions/_shared/judge-agreement.ts
 * PURPOSE: How often the grader agreed with the diagnosis, counted the way the Judge page's header
 *          counts it (api/routes/judge.ts agreementSummary): grades in the last 14 days, and a grade
 *          disagrees only when `classification_agreed` is false (null counts as agreed). Promise
 *          health's N7 and Home's Needs you row read this, so the three show one number
 *          (owner's review 2026-12-09: the Judge page said 0 of 15 agreed while N7 said "Nothing
 *          measured yet", because N7 read only the breakdown grade).
 *
 *          A report graded again gets a new row, not a replacement, so each report counts once:
 *          its latest grade in the window (latestGradePerReport). A row with no report id counts
 *          on its own.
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
  /** The graded report; a re-grade of the same report replaces the earlier grade in the count. */
  report_id?: string | null
}

/**
 * Each report's latest grade among `rows`, in their order. Ties on time keep the row met first.
 * A row with no report id is kept as it is.
 */
export function latestGradePerReport<T extends { created_at: string; report_id?: string | null }>(rows: readonly T[]): T[] {
  const latest = new Map<string, { row: T; t: number }>()
  for (const r of rows) {
    if (!r.report_id) continue
    const t = Date.parse(r.created_at)
    const seen = latest.get(r.report_id)
    if (!seen || (Number.isFinite(t) && (!Number.isFinite(seen.t) || t > seen.t))) latest.set(r.report_id, { row: r, t })
  }
  return rows.filter((r) => !r.report_id || latest.get(r.report_id)!.row === r)
}

/**
 * Reports graded and agreed among `rows` (already read for the window), each report by its latest
 * grade, with the newest grade's time.
 */
export function diagnosisAgreement(rows: readonly JudgeGradeRow[]): { graded: number; agreed: number; lastAt: string | null } {
  const counted = latestGradePerReport(rows)
  let agreed = 0
  let last: number | null = null
  for (const r of counted) {
    if (r.classification_agreed !== false) agreed += 1
    const t = Date.parse(r.created_at)
    if (Number.isFinite(t) && (last === null || t > last)) last = t
  }
  return { graded: counted.length, agreed, lastAt: last === null ? null : new Date(last).toISOString() }
}

/** True when Home should say the grader disagrees too often: enough grades, under the bar. */
export function judgeAgreementNeedsYou(a: { graded: number; agreed: number }): boolean {
  return a.graded >= JUDGE_AGREEMENT_MIN_GRADED && a.agreed / a.graded < JUDGE_AGREEMENT_BAR
}
