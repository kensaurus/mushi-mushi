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
 *   Order (the lead's brief, 2026-12-09): reports where Stage 1's first read and Stage 2 disagree
 *   first (`split`), then the newest (`sample`). The reason is stored with each label: ADR 0138
 *   asks for a random sample, so agreement is measured on `sample` alone, or weighted.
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

export type QueueReason = 'split' | 'sample'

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

/** Why the queue shows it: Stage 1 and Stage 2 disagree, or it is the newest of the rest. */
export function queueReasonOf(r: LabelCandidate): QueueReason {
  const s1 = stage1CodeOf(r)
  const s2 = stage2CodeOf(r)
  return s1 && s2 && s1 !== s2 ? 'split' : 'sample'
}

/** True when the report can be labelled for ADR 0138: Jev and Stage 2 answered, and there is an extract. */
export function labelEligible(r: LabelCandidate): boolean {
  return sys1Answered(r) && stage2CodeOf(r) !== null && labelExtract(r.stage1_classification, null) !== null
}

/** The queue: eligible reports this person has not labelled, disagreements first, then newest. */
export function labelQueue(rows: readonly LabelCandidate[], labelledByMe: ReadonlySet<string>): Array<{ row: LabelCandidate; reason: QueueReason }> {
  return rows
    .filter((r) => !labelledByMe.has(r.id) && labelEligible(r))
    .map((row) => ({ row, reason: queueReasonOf(row) }))
    .sort((a, b) => (a.reason === b.reason ? Date.parse(b.row.created_at) - Date.parse(a.row.created_at) : a.reason === 'split' ? -1 : 1))
}
