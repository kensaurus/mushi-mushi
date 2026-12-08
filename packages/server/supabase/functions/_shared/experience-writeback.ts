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
import { breakdownForSignal, EB_SOURCES, normalizeExperience, type EbCode, type EbSource, type Experience } from './experience-breakdown.ts'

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

/**
 * Normalised columns for a raw breakdown, or null when it has no primary code
 * (nothing is written then: an empty breakdown is not "none").
 */
export function experienceColumns(raw: unknown, source: EbSource): ExperienceColumns | null {
  const n = normalizeExperience(raw, source)
  if (!n.primary) return null
  return { eb_primary: n.primary, eb_secondary: n.secondary, experience: n.experience }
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
  return {
    ...r,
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
export function signalExperienceColumns(row: {
  signal_kind?: string | null
  title?: string | null
  description?: string | null
}): ExperienceColumns | null {
  const code = breakdownForSignal(row)
  if (!code) return null
  return experienceColumns(
    { primary: code, confidence: SIGNAL_RULE_CONFIDENCE, evidence: [SIGNAL_RULE_EVIDENCE[code] ?? 'Signals rule'] },
    'signal_rule',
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
 * a repeat a person already labelled.
 */
export async function copyExperienceFromHead(
  db: SupabaseClient,
  headId: string,
  report: { id: string; experience?: unknown },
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
    const cols = experienceColumns(
      { ...(head.experience as Record<string, unknown> | null ?? {}), primary: head.eb_primary, secondary: head.eb_secondary },
      (EB_SOURCES as readonly unknown[]).includes(source) ? (source as EbSource) : 'stage2',
    )
    return cols ? await writeExperience(db, report.id, cols, warn) : false
  } catch (e) {
    warn('Group head breakdown not copied', { headId, err: String(e) })
    return false
  }
}
