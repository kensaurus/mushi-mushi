/**
 * FILE: apps/admin/src/lib/judgeReview.ts
 * PURPOSE: Triage grading as a job to finish (console UX overhaul, 2026-11-19): the page leads with
 *          "7 of 12 diagnoses disagreed with the grader · Review 7", and each disagreement row
 *          offers "Accept grader's view" or "Keep diagnosis". A disagreement row names both
 *          positions (diagnosis now, grader's correction) and labels the grade percent.
 *          Pure helpers, unit tested.
 *
 *          Both buttons PATCH the report (/v1/admin/reports/:id). Both send `category`, which
 *          stamps reports.category_confirmed_at: that is how the server knows a person reviewed
 *          the row (`reviewed` on GET /judge/evaluations, `recentToReview` on /judge/stats). It
 *          also counts as a person confirming the category, which lets a reporter's feature
 *          request go to auto-fix; the buttons' titles say so.
 *          An older server sends neither `grader_patch` nor `reviewed`: the row then offers
 *          "Open report" only.
 *
 *          R4-2 (the lead's decision, on the owner's delegation, 2026-12-10): only a decision made
 *          after "Verify it's you" (a fresh check, `personProof: true` on the PATCH) marks
 *          the row reviewed. One saved without it comes back with `reviewed_unverified`: shown as
 *          "Kept (not verified)", still offered, never counted.
 */

import { judgeShare } from './uncertainty'
import type { JudgeStats } from '../components/judge/JudgeStatsTypes'
import type { PageStatusTone } from '../components/ui/page-status'
import { isStale } from './promiseHealth'
import { populationWords } from './population'
import { consoleDate } from './format'

/** Agreement the page treats as healthy: the same 80% line the grade colours use (ScorePill). */
export const AGREEMENT_TARGET_PCT = 80

/** The PATCH body the server built from the grader's suggestion (_shared/judge-review.ts). */
export interface GraderPatch {
  category?: string
  severity?: string
  component?: string
}

export interface ReviewRowFields {
  report_category?: string | null
  report_severity?: string | null
  report_component?: string | null
  grader_patch?: GraderPatch | null
  reviewed?: boolean
  /** Someone set the category after the grade without the check (R4-2): shown, never counted. */
  reviewed_unverified?: boolean
  judge_reasoning?: string | null
}

export interface JudgeLead {
  sentence: string
  tone: PageStatusTone
  /** Disagreements still waiting for a person: the "Review N" button. 0 hides it. */
  toReview: number
  /** Agreement over the counted window, 0–100, or null with nothing graded. */
  agreementPct: number | null
  disagreed: number
  graded: number
  windowWords: string
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * Why nothing is left to review, in words that are true (review r4, 2026-12-10): "You reviewed them
 * all" showed when none of the disagreements needed a person (category-only or one-rank severity
 * ones no longer do), and it named who reviewed, which the page does not know. With an older server
 * that sends no counts, "None of them need your review." is true either way.
 */
function nothingToReview(stats: JudgeStats): string {
  const needing = stats.recentNeedingReview ?? 0
  const reviewed = stats.recentReviewed ?? 0
  if (needing <= 0 || reviewed < needing) return 'None of them need your review.'
  return needing === 1 ? 'The 1 that needed review was reviewed.' : `All ${needing} that needed review were reviewed.`
}

/** The status line: what is wrong, then the one thing to do. */
export function judgeLead(stats: JudgeStats): JudgeLead {
  const recent = stats.recentEvaluations != null && stats.recentDisagreements != null
  const days = stats.recentWindowDays ?? 14
  const graded = recent ? stats.recentEvaluations! : stats.totalEvaluations
  const disagreed = recent ? stats.recentDisagreements! : stats.disagreementCount
  const windowWords = recent ? `in the last ${days} days` : 'so far'
  const toReview = Math.max(0, Math.min(disagreed, recent && stats.recentToReview != null ? stats.recentToReview : disagreed))
  const agreementPct = graded > 0 ? Math.round(((graded - disagreed) / graded) * 100) : null
  const base = { toReview, agreementPct, disagreed, graded, windowWords }

  if (stats.totalEvaluations === 0) {
    return {
      ...base,
      toReview: 0,
      tone: 'neutral',
      sentence:
        stats.ungradedReports > 0
          ? `Nothing graded yet; ${plural(stats.ungradedReports, 'diagnosed report')} ${stats.ungradedReports === 1 ? 'is' : 'are'} ready.`
          : 'Nothing graded yet. Grades start once reports are diagnosed.',
    }
  }
  if (graded === 0) return { ...base, tone: 'neutral', sentence: `Nothing was graded ${windowWords}.` }
  if (disagreed === 0) return { ...base, tone: 'ok', sentence: `The grader agreed with all ${plural(graded, 'diagnosis', 'diagnoses')} ${windowWords}.` }
  const head = `${disagreed} of ${plural(graded, 'diagnosis', 'diagnoses')} ${windowWords} disagreed with the grader.`
  if (toReview === 0) return { ...base, tone: 'ok', sentence: `${head} ${nothingToReview(stats)}` }
  const tail = toReview < disagreed ? ` ${toReview} still need${toReview === 1 ? 's' : ''} your review before you merge ${toReview === 1 ? 'its fix' : 'their fixes'}.` : ' Review them before merging those fixes.'
  // Red only when the agreement's whole 95% interval is under the target (lib/uncertainty.ts), the
  // one rule the tile beside it uses (review 2026-12-16); otherwise the reviews waiting are amber.
  const judged = judgeShare(graded - disagreed, graded, AGREEMENT_TARGET_PCT / 100)
  return { ...base, tone: judged?.verdict === 'needs_you' ? 'danger' : 'warn', sentence: `${head}${tail}` }
}

/**
 * The one agreement number, as the tab title says it: "10% agreed · last 14
 * days (5 of 51)". The title used to show the latest week's average score
 * ("57% this week") above the 14-day agreement headline (outside review
 * §4.11, ADR 0075 batch 2): two different measures, both as a bare percent.
 */
export function agreementSummary(stats: JudgeStats): string {
  const lead = judgeLead(stats)
  if (lead.agreementPct == null) return stats.totalEvaluations === 0 ? 'Nothing graded yet' : `Nothing graded ${lead.windowWords}`
  const window = lead.windowWords.replace(/^in the /, '')
  return `${lead.agreementPct}% agreed · ${window} (${lead.graded - lead.disagreed} of ${lead.graded})`
}

/**
 * How often the grader agreed with how the experience broke (ADR 0131), over the same recent
 * window, counting only grades that graded a breakdown. Null when none did (the metric hides).
 */
export function breakdownAgreement(stats: JudgeStats): { pct: number; agreed: number; graded: number } | null {
  const graded = stats.recentBreakdownGraded ?? 0
  const agreed = stats.recentBreakdownAgreed ?? 0
  if (graded <= 0) return null
  return { pct: Math.round((Math.min(agreed, graded) / graded) * 100), agreed: Math.min(agreed, graded), graded }
}

/**
 * Whether the header's numbers are stale (review 2026-12-14 M2, North Star T3): the grader last
 * graded this app more than half the window ago. The numbers then stay as they are, but the page
 * says so with the date, and why: nothing new to grade (the grader runs, the app sent no diagnosed
 * report since) or reports waiting (the grader is behind). Null when not stale or never graded.
 */
export function judgeStaleness(stats: Pick<JudgeStats, 'lastEvalAt' | 'recentWindowDays' | 'ungradedReports'>, now: number = Date.now()): { sentence: string } | null {
  const days = stats.recentWindowDays ?? 14
  if (!stats.lastEvalAt || !isStale(stats.lastEvalAt, days, now)) return null
  const when = consoleDate(stats.lastEvalAt) || stats.lastEvalAt
  const why =
    stats.ungradedReports > 0
      ? `${plural(stats.ungradedReports, 'diagnosed report')} ${stats.ungradedReports === 1 ? 'waits' : 'wait'} for the grader.`
      : 'No new diagnosed report has come in since, so there was nothing to grade.'
  return { sentence: `These numbers are stale: last graded ${when}, more than half of the ${days}-day window ago. ${why}` }
}

/** Whose grades the Judge header counts: every grade, whoever wrote the report (M1, T2). */
export const JUDGE_POPULATION = populationWords('everyone')

/**
 * The breakdown line under the header's "Agreed 11/14 79%" (review r8 #28): the same diagnoses, a
 * different part of them. The header grades the diagnosis (category, severity, area); this line
 * grades only how the experience broke, so the two percentages can differ and the line says why.
 */
export function breakdownAgreementNote(b: { pct: number; agreed: number; graded: number }, windowDays: number): { lead: string; value: string; detail: string; note: string } {
  return {
    lead: 'How the experience broke:',
    value: `${b.pct}% agreed`,
    // Whose grades (M1, T2): every grade, as the header; Promise health says Your users or Everyone per row.
    detail: `(${b.agreed} of ${b.graded}) · ${JUDGE_POPULATION} · last ${windowDays} days`,
    note: 'Agreed above grades the category, severity and area. This line grades only how the experience broke, on the same diagnoses.',
  }
}

/** Below this many corrected reports there is no rate, only the count. */
const PERSON_AGREEMENT_MIN = 10

export interface PeopleAgreement {
  /** Reports a person corrected in the window. */
  corrected: number
  windowDays: number
  /** Null below PERSON_AGREEMENT_MIN: too few to rate. */
  family: { pct: number; agreed: number } | null
  code: { pct: number; agreed: number } | null
}

/**
 * How often the diagnosis's breakdown matched a person's correction (ADR 0133), by family and by
 * exact code. Null when the server sent nothing (older server, failed read) or nobody corrected one.
 * Under PERSON_AGREEMENT_MIN corrections the shares are null: the page shows the count only.
 */
export function peopleAgreement(stats: JudgeStats): PeopleAgreement | null {
  const p = stats.personBreakdown
  if (!p || p.corrected <= 0) return null
  const share = (n: number) => {
    const agreed = Math.max(0, Math.min(n, p.corrected))
    return { pct: Math.round((agreed / p.corrected) * 100), agreed }
  }
  const rated = p.corrected >= PERSON_AGREEMENT_MIN
  return {
    corrected: p.corrected,
    windowDays: p.windowDays,
    family: rated ? share(p.sameFamily) : null,
    code: rated ? share(p.sameCode) : null,
  }
}

const FIELD_WORD: Record<keyof GraderPatch, string> = { category: 'Category', severity: 'Severity', component: 'Area' }

/** "Severity → high · Area → Cart": what accepting changes. Empty when there is nothing. */
export function patchWords(patch: GraderPatch | null | undefined): string {
  if (!patch) return ''
  return (Object.keys(FIELD_WORD) as Array<keyof GraderPatch>)
    .filter((k) => patch[k])
    .map((k) => `${FIELD_WORD[k]} → ${patch[k]}`)
    .join(' · ')
}

const DIAGNOSIS_FIELD: Record<keyof GraderPatch, 'report_category' | 'report_severity' | 'report_component'> = {
  category: 'report_category',
  severity: 'report_severity',
  component: 'report_component',
}

/**
 * Both sides of a disagreement, named. Only fields the grader would change.
 * A missing diagnosis value is "not set", so a bare arrow never hides who holds which value.
 * Null when the grader proposed nothing.
 */
export function disagreementPositions(row: ReviewRowFields): string | null {
  const patch = row.grader_patch
  if (!patch) return null
  const keys = (Object.keys(FIELD_WORD) as Array<keyof GraderPatch>).filter((k) => patch[k])
  if (keys.length === 0) return null
  const phrase = (k: keyof GraderPatch, value: string | null | undefined) => {
    const v = value?.trim()
    return `${FIELD_WORD[k]} ${v || 'not set'}`
  }
  const diagnosis = keys.map((k) => phrase(k, row[DIAGNOSIS_FIELD[k]])).join(' · ')
  const grader = keys.map((k) => phrase(k, patch[k])).join(' · ')
  return `Diagnosis: ${diagnosis}. Grader: ${grader}.`
}

export type ReviewChoice = 'accept' | 'keep'

/**
 * The PATCH body for a choice, or null when that choice is not offered for the row:
 *   accept → the grader's changes, plus the current category when the grader left it alone
 *            (so the row counts as reviewed);
 *   keep   → the current category again, with a note saying the grader was overruled.
 * A row with no category to confirm can't be marked reviewed, so neither is offered.
 */
export function reviewBody(row: ReviewRowFields, choice: ReviewChoice): Record<string, string> | null {
  if (row.reviewed) return null
  const current = row.report_category?.trim() || null
  if (choice === 'accept') {
    const patch = row.grader_patch
    if (!patch || patchEmpty(patch)) return null
    const category = patch.category ?? current
    if (!category) return null
    return { ...stripEmpty(patch), category, note: `Accepted the grader's view: ${patchWords(patch)}.` }
  }
  if (!current || row.reviewed === undefined) return null
  return { category: current, note: 'Kept the diagnosis after the grader disagreed.' }
}

function patchEmpty(p: GraderPatch): boolean {
  return !p.category && !p.severity && !p.component
}

function stripEmpty(p: GraderPatch): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(p)) if (typeof v === 'string' && v) out[k] = v
  return out
}

/** The grader's reason cut to its first sentence, for a one-line row. */
export function firstSentence(text: string | null | undefined): string | null {
  if (!text) return null
  const t = text.trim()
  if (!t) return null
  const m = /^(.{20,280}?[.!?])(\s|$)/.exec(t)
  return m ? m[1]! : t.length > 280 ? `${t.slice(0, 277)}…` : t
}
