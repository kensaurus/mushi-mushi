/**
 * FILE: packages/server/supabase/functions/_shared/experience-writeback.ts
 * PURPOSE: Where the experience breakdown (ADR 0131) is written to a report:
 *          `reports.eb_primary`, `eb_secondary` and `experience`
 *          (migration 20261213300000_reports_experience_breakdown.sql).
 *          Three writers, all behind release flag ebt_v1 (ADR 0122):
 *            - Stage 2 (classify-report), from the model's `experience` object;
 *            - the dedup clone, which copies the group head's breakdown;
 *            - Signals (fast-filter), from a rule with no model (breakdownForSignal).
 *
 * WHY a separate, best-effort update and not columns on the main write: the
 * main Stage 2 write throws on any error, so a column the migration has not
 * added yet would throw away a paid diagnosis. Here a failure is logged and
 * nothing else changes. A breakdown a person set (source 'person') is never
 * overwritten by a model or a rule.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { releaseFlagOn } from './rollout.ts'
import {
  breakdownForSignal,
  EB_SOURCES,
  isEbCode,
  isProvisional,
  normalizeExperience,
  normalizeRelabels,
  type EbCode,
  type EbSource,
  type Experience,
  type PMethod,
  type Relabel,
} from './experience-breakdown.ts'
import { gradeOf, statusFor, type AssessableReport } from './assessment.ts'

/** The release flag that turns the breakdown on for an app. */
export const EBT_FLAG = 'ebt_v1'

/** Is the breakdown on for this app? Never throws; an unreadable flag reads as off. */
export async function experienceFlagOn(db: SupabaseClient, projectId: string): Promise<boolean> {
  return await releaseFlagOn(db, projectId, EBT_FLAG).catch(() => false)
}

/** The three columns, as written to `reports`. */
export interface ExperienceColumns {
  eb_primary: EbCode
  eb_secondary: EbCode | null
  experience: Experience
}

/** The report a breakdown is written to: its evidence, and the breakdown it has now. */
export type ExperienceTarget = AssessableReport & { eb_primary?: unknown; experience?: unknown }

const P_METHOD_OF: Partial<Record<EbSource, PMethod>> = { stage2: 'self_report', signal_rule: 'rule' }

/**
 * The honest-confidence envelope (ADR 0133) for a breakdown about to be written to `report`:
 *   - p_raw: the writer's own number before any cap, never shown; p stays null (not calibrated);
 *   - grade: the kinds of sign on the report and the evidence level they reach (E0 to E2 here:
 *     nothing is reproduced or confirmed live at write time);
 *   - status: known (a person's report), likely (Signals), predicted (a check);
 *   - relabels: carried over from the breakdown it replaces, plus one `by: 'stage2'` entry when
 *     stage 2 changes the code. A person-set breakdown never reaches here.
 */
function envelopeFor(raw: unknown, source: EbSource, report: ExperienceTarget, primary: EbCode): Record<string, unknown> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const own = r.confidence ?? r.eb_confidence
  const grade = gradeOf(report)
  const prevExp = (report.experience && typeof report.experience === 'object' ? report.experience : {}) as Record<string, unknown>
  const relabels: Relabel[] = normalizeRelabels(prevExp.relabels)
  const from = isEbCode(report.eb_primary) ? report.eb_primary : null
  if (source === 'stage2' && from && from !== primary) {
    relabels.push({ from, to: primary, by: 'stage2', reason: null, at: new Date().toISOString() })
  }
  // A copy (the dedup clone) keeps the number and method it was written with.
  return {
    p_raw: 'p_raw' in r ? r.p_raw : typeof own === 'number' && Number.isFinite(own) ? own : null,
    p_method: 'p_method' in r ? r.p_method : P_METHOD_OF[source] ?? null,
    p: null,
    grade,
    status: statusFor(report),
    provisional: isProvisional(grade.level),
    ...(relabels.length ? { relabels } : {}),
  }
}

/**
 * Keys of the report's stored experience that this writer does not own, such as `sys1`, the
 * System One shadow answer that report_experience_set_sys1 writes on its own. A rewrite merges
 * them back in, so it never drops them. The relabels are carried over by envelopeFor.
 */
function keptStoredKeys(report: ExperienceTarget, written: Experience): Record<string, unknown> {
  const stored = report.experience && typeof report.experience === 'object' && !Array.isArray(report.experience)
    ? (report.experience as Record<string, unknown>)
    : {}
  const kept: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(stored)) if (!(k in written)) kept[k] = v
  return kept
}

/**
 * Normalised columns for a raw breakdown, or null when it has no primary code
 * (nothing is written then: an empty breakdown is not "none"). With the target
 * report, the envelope (evidence level, status, the model's own number) is filled in,
 * and the keys of the stored experience this writer does not own are kept.
 */
export function experienceColumns(raw: unknown, source: EbSource, report?: ExperienceTarget): ExperienceColumns | null {
  const first = normalizeExperience(raw, source)
  if (!first.primary) return null
  if (!report) return { eb_primary: first.primary, eb_secondary: first.secondary, experience: first.experience }
  const n = normalizeExperience({ ...(raw as Record<string, unknown>), ...envelopeFor(raw, source, report, first.primary) }, source)
  return { eb_primary: first.primary, eb_secondary: n.secondary, experience: { ...keptStoredKeys(report, n.experience), ...n.experience } as Experience }
}

/** At most this many layer hypotheses are kept from Stage 2 (the prompt asks for up to 3). */
export const STAGE2_TRACE_MAX = 3

/**
 * The model's breakdown plus what Stage 2 is not asked for, to keep its prompt
 * small (lead, 2026-12-08): `intent` comes from Stage 1's action and expected
 * result, at no token cost; journey_stage and relation stay null. The trace is
 * cut to STAGE2_TRACE_MAX.
 */
export function stage2ExperienceInput(raw: unknown, extraction: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const x = (extraction && typeof extraction === 'object' ? extraction : {}) as Record<string, unknown>
  const known = (v: unknown) => (typeof v === 'string' && v.trim() && v.trim().toLowerCase() !== 'unknown' ? v.trim() : null)
  const action = known(x.action)
  const expected = known(x.expected)
  const intent = action ? (expected ? `${action} (expected: ${expected})` : action) : expected
  // The envelope (ADR 0133) is Mushi's to fill, never the model's.
  const model: Record<string, unknown> = { ...r }
  for (const k of ['p_raw', 'p_method', 'p', 'grade', 'status', 'provisional', 'relabels']) delete model[k]
  return {
    ...model,
    intent,
    journey_stage: null,
    relation: null,
    layer_trace: Array.isArray(r.layer_trace) ? r.layer_trace.slice(0, STAGE2_TRACE_MAX) : [],
  }
}

/** Why a Signals rule chose its code, stored as the breakdown's evidence. */
const SIGNAL_RULE_EVIDENCE: Partial<Record<EbCode, string>> = {
  ack: 'Signals rule: rage or dead clicks, the person got no sign their tap worked',
  wait: 'Signals rule: a slow interaction or page (web vital)',
  body: 'Signals rule: layout shift',
}

/** Confidence of a rule's code: a machine guess (ADR 0075 §7), above the no-evidence cap, below a diagnosis. */
export const SIGNAL_RULE_CONFIDENCE = 0.6

/**
 * The breakdown of a Signal from its kind and title, with no model, or null
 * when no rule applies (stage 2 may classify it once a person promotes it).
 */
export function signalExperienceColumns(row: ExperienceTarget & {
  signal_kind?: string | null
  title?: string | null
  description?: string | null
}): ExperienceColumns | null {
  const code = breakdownForSignal(row)
  if (!code) return null
  return experienceColumns(
    { primary: code, confidence: SIGNAL_RULE_CONFIDENCE, evidence: [SIGNAL_RULE_EVIDENCE[code] ?? 'Signals rule'] },
    'signal_rule',
    row,
  )
}

/** A stored breakdown a writer must leave alone: a person set it. */
export function personSetBreakdown(experience: unknown): boolean {
  return !!experience && typeof experience === 'object' && (experience as { source?: unknown }).source === 'person'
}

type Warn = (msg: string, meta?: Record<string, unknown>) => void

/**
 * Write the columns to one report. Best effort: returns false and logs on any
 * error (a missing column before the migration included), never throws.
 * `onlyIfEmpty` writes only when the report has no code yet (Signals).
 */
export async function writeExperience(
  db: SupabaseClient,
  reportId: string,
  cols: ExperienceColumns,
  warn: Warn,
  opts: { onlyIfEmpty?: boolean } = {},
): Promise<boolean> {
  try {
    let q = db.from('reports').update(cols).eq('id', reportId)
    if (opts.onlyIfEmpty) q = q.is('eb_primary', null)
    const { error } = await q
    if (error) {
      warn('Experience breakdown not stored', { reportId, err: error.message, code: error.code ?? null })
      return false
    }
    return true
  } catch (e) {
    warn('Experience breakdown not stored', { reportId, err: String(e) })
    return false
  }
}

/**
 * The dedup clone: copy the group head's breakdown to the repeat, as the rest
 * of the classification is copied. Best effort; skips a head with no code and
 * a repeat a person already labelled. The head's relabels and sys1 stay on the head (one
 * correction must not count once per repeat); the repeat keeps its own, and its grade is its own.
 */
export async function copyExperienceFromHead(
  db: SupabaseClient,
  headId: string,
  report: ExperienceTarget & { id: string },
  warn: Warn,
): Promise<boolean> {
  if (personSetBreakdown(report.experience)) return false
  try {
    const { data, error } = await db
      .from('reports')
      .select('eb_primary, eb_secondary, experience')
      .eq('id', headId)
      .maybeSingle()
    if (error) {
      warn('Group head breakdown not read', { headId, err: error.message })
      return false
    }
    const head = data as { eb_primary?: unknown; eb_secondary?: unknown; experience?: unknown } | null
    if (!head?.eb_primary) return false
    const source = (head.experience as { source?: unknown } | null)?.source
    const headExp: Record<string, unknown> = { ...((head.experience as Record<string, unknown> | null) ?? {}) }
    delete headExp.relabels
    const cols = experienceColumns(
      { ...headExp, primary: head.eb_primary, secondary: head.eb_secondary },
      (EB_SOURCES as readonly unknown[]).includes(source) ? (source as EbSource) : 'stage2',
      // The repeat's own stored keys (its sys1, its relabels) stay; no relabel is added for the copy.
      { ...report, eb_primary: null },
    )
    return cols ? await writeExperience(db, report.id, cols, warn) : false
  } catch (e) {
    warn('Group head breakdown not copied', { headId, err: String(e) })
    return false
  }
}
