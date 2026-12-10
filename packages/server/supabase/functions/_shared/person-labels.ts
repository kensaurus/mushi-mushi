/**
 * FILE: packages/server/supabase/functions/_shared/person-labels.ts
 * PURPOSE: ADR 0138's blind labels. A person labels a report's breakdown from what Stage 2 reads,
 *          Stage 1's extract and the reporter's "What happened?" choice, and sees neither Jev's
 *          answer nor Stage 2's, nor Stage 1's own code. 200 such labels (not "Can't tell") are
 *          one of the conditions to promote Jev.
 *
 *   Eligible: reports both Jev (`experience.sys1.choice`) and Stage 2 answered, with a Stage 1
 *   extract, not restricted. Stage 2's code is `eb_primary` while the label's source is stage2,
 *   or the `from` of the person relabel that replaced Stage 2's label.
 *   Order (the lead's brief, 2026-12-09; review r3, 2026-12-10, lead, on the owner's delegation):
 *   reports whose latest grade disagreed with Stage 2's breakdown first (`grader_disagreed`), then
 *   where Stage 1's first read and Stage 2 disagree (`split`), then the newest (`sample`); newest
 *   first inside each. The reason is stored with each label: ADR 0138 asks for a random sample,
 *   so its κ is measured on `sample` labels alone. The first two are where a person's label
 *   settles a dispute, so they come first.
 *
 * Pure: vitest imports it; the route (api/routes/breakdown-labels.ts) does the reads.
 */

import { EB_CODES, isEbCode, isReporterFeeling } from './experience-breakdown.ts'

/** The 13 codes, `none`, `unlisted` ("None of these") and `cant_tell` ("Can't tell"). */
export const PERSON_LABEL_CODES = [...EB_CODES, 'unlisted', 'cant_tell'] as const
export type PersonLabelCode = (typeof PERSON_LABEL_CODES)[number]
export const isPersonLabelCode = (v: unknown): v is PersonLabelCode => typeof v === 'string' && (PERSON_LABEL_CODES as readonly string[]).includes(v)

/** ADR 0138: person-labelled items needed before Jev may be promoted. */
export const PERSON_LABEL_TARGET = 200
/** Suggested pace, shown beside the counter. */
export const PERSON_LABELS_PER_WEEK = 20

export type QueueReason = 'grader_disagreed' | 'split' | 'sample'
/** The queue's order: a lower rank comes first. */
const REASON_RANK: Readonly<Record<QueueReason, number>> = { grader_disagreed: 0, split: 1, sample: 2 }

/**
 * A report's latest breakdown grade (judge-breakdown.ts, classification_evaluations
 * `suggested_correction->breakdown`): the code it graded and whether it agreed.
 */
export interface LatestBreakdownGrade {
  graded: unknown
  agreed: unknown
}

export interface LabelCandidate {
  id: string
  created_at: string
  eb_primary?: string | null
  stage1_classification?: unknown
  experience?: unknown
}

interface Relabel { from?: unknown; by?: unknown; from_source?: unknown }

/** Stage 2's code for the report, or null when Stage 2 did not answer. */
export function stage2CodeOf(r: LabelCandidate): string | null {
  const exp = (r.experience ?? {}) as { source?: unknown; relabels?: unknown }
  if (exp.source === 'stage2') return isEbCode(r.eb_primary) ? r.eb_primary : null
  const relabels = Array.isArray(exp.relabels) ? (exp.relabels as Relabel[]) : []
  const replaced = relabels.find((x) => x.by === 'person' && x.from_source === 'stage2')
  return replaced && isEbCode(replaced.from) ? replaced.from : null
}

const stage1CodeOf = (r: LabelCandidate): string | null => {
  const v = (r.stage1_classification as { eb_primary?: unknown } | null | undefined)?.eb_primary
  return isEbCode(v) ? v : null
}

const sys1Answered = (r: LabelCandidate): boolean => {
  const c = ((r.experience ?? {}) as { sys1?: { choice?: unknown } }).sys1?.choice
  return typeof c === 'string' && c.length > 0
}

/** What the person reads: Stage 2's input, nothing else. Null when there is no extract. */
export function labelExtract(stage1: unknown, feeling: unknown): { symptom: string | null; action: string | null; expected: string | null; actual: string | null; feeling: string | null } | null {
  const s = (stage1 ?? {}) as Record<string, unknown>
  const text = (v: unknown) => {
    if (typeof v !== 'string') return null
    const t = v.trim()
    return t && t.toLowerCase() !== 'unknown' ? t.slice(0, 500) : null
  }
  const out = { symptom: text(s.symptom), action: text(s.action), expected: text(s.expected), actual: text(s.actual), feeling: isReporterFeeling(feeling) ? feeling : null }
  return out.symptom || out.action || out.expected || out.actual ? out : null
}

/**
 * Why the queue shows it: the grader's latest breakdown grade disagreed with Stage 2's code, Stage
 * 1 and Stage 2 disagree, or it is the newest of the rest. A grade counts only when it graded the
 * code Stage 2 gave (a grade of an earlier first read says nothing about Stage 2's answer).
 */
export function queueReasonOf(r: LabelCandidate, grade?: LatestBreakdownGrade | null): QueueReason {
  const s1 = stage1CodeOf(r)
  const s2 = stage2CodeOf(r)
  if (s2 && grade && grade.agreed === false && grade.graded === s2) return 'grader_disagreed'
  return s1 && s2 && s1 !== s2 ? 'split' : 'sample'
}

/**
 * Each report's latest breakdown grade from grade rows (any order). A row with no report id, or
 * no grade, is ignored.
 */
export function latestBreakdownGrades(
  rows: ReadonlyArray<{ report_id: string | null; created_at: string; graded?: unknown; agreed?: unknown }>,
): Map<string, LatestBreakdownGrade> {
  const best = new Map<string, { t: number; grade: LatestBreakdownGrade }>()
  for (const r of rows) {
    if (!r.report_id || typeof r.agreed !== 'boolean') continue
    const t = Date.parse(r.created_at)
    const seen = best.get(r.report_id)
    if (!seen || (Number.isFinite(t) && t > seen.t)) best.set(r.report_id, { t: Number.isFinite(t) ? t : -Infinity, grade: { graded: r.graded, agreed: r.agreed } })
  }
  return new Map([...best].map(([id, v]) => [id, v.grade]))
}

/** True when the report can be labelled for ADR 0138: Jev and Stage 2 answered, and there is an extract. */
export function labelEligible(r: LabelCandidate): boolean {
  return sys1Answered(r) && stage2CodeOf(r) !== null && labelExtract(r.stage1_classification, null) !== null
}

/**
 * The queue: eligible reports this person has not labelled, the grader's disagreements first,
 * then Stage 1/Stage 2 splits, then the rest; newest first inside each.
 */
export function labelQueue(
  rows: readonly LabelCandidate[],
  labelledByMe: ReadonlySet<string>,
  grades: ReadonlyMap<string, LatestBreakdownGrade> = new Map(),
): Array<{ row: LabelCandidate; reason: QueueReason }> {
  return rows
    .filter((r) => !labelledByMe.has(r.id) && labelEligible(r))
    .map((row) => ({ row, reason: queueReasonOf(row, grades.get(row.id)) }))
    .sort((a, b) => REASON_RANK[a.reason] - REASON_RANK[b.reason] || Date.parse(b.row.created_at) - Date.parse(a.row.created_at))
}
