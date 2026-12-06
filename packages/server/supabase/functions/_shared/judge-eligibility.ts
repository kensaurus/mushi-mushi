/**
 * FILE: packages/server/supabase/functions/_shared/judge-eligibility.ts
 * PURPOSE: One definition of "what the judge can grade", shared by
 *          judge-batch (selection + empty-run reason), POST /v1/admin/judge/run
 *          (skip the paid dispatch when nothing is eligible) and the dashboard
 *          staleness flag (don't demand a re-run that would grade nothing).
 *
 * Before this module the staleness flag was purely time-based: a project whose
 * only report was already graded showed "Judge scores are 335h old" forever,
 * and every "Run quality check" click returned 200 with 0 evaluations.
 */

import { NON_REAL_REPORT_SOURCES } from './first-report.ts'

/** Report statuses judge-batch samples from (it also requires judge_evaluated_at IS NULL). */
export const JUDGE_ELIGIBLE_STATUSES = ['classified', 'grouped', 'fixing', 'fixed'] as const

/** The query-builder methods `onlyJudgeable` needs (a PostgREST filter builder). */
interface JudgeableFilter<T> {
  not(column: string, operator: string, value: unknown): T
  or(filters: string): T
}

/**
 * Only reports the classifier itself labelled, from a real reporter.
 *
 * The judge grades the classifier, so a report it never classified has
 * nothing to grade. the-wanting-mind's /judge showed 48 % because its latest
 * week held only two library-modernizer notices: a cron files them already
 * `classified` (`reporter_token_hash = 'cron:…'`, no Stage 1 or Stage 2
 * output), and the judge scored their missing repro steps at 0.10. The
 * console test report and the marketing seed are fixtures
 * (`NON_REAL_REPORT_SOURCES`), not the app's users.
 *
 * Only reports Stage 2 diagnosed (F-J1, 2026-12-06). The judge's rubric grades
 * the component, the reproduction steps and the severity, which only Stage 2
 * writes. Reports with a Stage 1 label alone (bulk code-audit findings, most
 * Sentry and widget reports since late October) were graded against fields
 * that never existed: 53 of 1,648 agreed (3%), against 306 of 520 (59%) where
 * Stage 2 ran. That is what made the judge read as "1.7% agreement".
 *
 * Every count of "what the judge can grade" goes through this, so the
 * dashboard, the run button and judge-batch agree.
 */
export function onlyJudgeable<T extends JudgeableFilter<T>>(query: T): T {
  // `custom_metadata->>source NOT IN (…)` alone would drop every report
  // without a source, which is most of them.
  const fixtures = [...NON_REAL_REPORT_SOURCES].join(',')
  return query
    .not('reporter_token_hash', 'like', 'cron:%')
    .not('stage2_analysis', 'is', null)
    .or(`custom_metadata->>source.is.null,custom_metadata->>source.not.in.(${fixtures})`)
}

/** Scores older than this count as stale — but only while there is something new to grade. */
export const JUDGE_STALE_AFTER_HOURS = 48

export type JudgeEmptyReason = 'no_projects' | 'judge_disabled' | 'nothing_to_grade'

export interface JudgeEmptyResult {
  evaluated: 0
  reason: JudgeEmptyReason
  message: string
}

/**
 * Explains a run that evaluates nothing. Returns null when there was work to
 * do, so a 0 caused by LLM failures still surfaces as an error, not as
 * "nothing to grade".
 */
export function judgeEmptyResult(input: {
  projectsChecked: number
  judgeEnabledProjects: number
  eligibleReports: number
}): JudgeEmptyResult | null {
  if (input.projectsChecked === 0) {
    return { evaluated: 0, reason: 'no_projects', message: 'No project to review.' }
  }
  if (input.judgeEnabledProjects === 0) {
    return {
      evaluated: 0,
      reason: 'judge_disabled',
      message: 'Review (the second opinion on each diagnosis) is turned off for this project. Turn it on in Settings to check new reports.',
    }
  }
  if (input.eligibleReports === 0) {
    return {
      evaluated: 0,
      reason: 'nothing_to_grade',
      message: 'Nothing new to review: every diagnosed report already has a Review score.',
    }
  }
  return null
}

/**
 * Stale means "old scores AND ungraded reports waiting". With nothing eligible
 * a re-run is a no-op, so the inbox must not ask for one.
 */
export function isJudgeStale(input: { judgeStaleHours: number | null; ungradedReports: number }): boolean {
  if (input.ungradedReports <= 0) return false
  return input.judgeStaleHours == null || input.judgeStaleHours > JUDGE_STALE_AFTER_HOURS
}

/**
 * "this week" only when the scored week is the current one. The headline
 * reads the latest week that has scores, so after a quiet week it read
 * "61% this week" for scores from the week before. `weekStart` is
 * `date_trunc('week', …)::date`: an ISO week, starting Monday (UTC).
 */
export function judgeWeekLabel(weekStart: string, now: Date = new Date()): string {
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
  if (weekStart.slice(0, 10) === monday.toISOString().slice(0, 10)) return 'this week'
  const d = new Date(`${weekStart.slice(0, 10)}T00:00:00Z`)
  return `week of ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`
}
