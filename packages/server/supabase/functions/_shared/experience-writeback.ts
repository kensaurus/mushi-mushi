/**
 * FILE: packages/server/supabase/functions/_shared/experience-writeback.ts
 * PURPOSE: Where the experience breakdown (ADR 0131) is written to a report:
 *          `reports.eb_primary`, `eb_secondary` and `experience`
 *          (migration 20261213300000_reports_experience_breakdown.sql).
 *          Five writers, all behind release flag ebt_v1 (ADR 0122):
 *            - Stage 1 (fast-filter), a provisional first read from the quick sort, at most E1,
 *              so every report has a breakdown even when Stage 2 never runs; Stage 2 refines it
 *              and the change is kept as a relabel (stage1ExperienceColumns);
 *            - Stage 2 (classify-report), from the model's `experience` object;
 *            - the dedup clone, which copies the group head's breakdown;
 *            - Signals (fast-filter), from a rule with no model (breakdownForSignal);
 *            - Mushi Mushi's own check findings (security check, advisories, library updates),
 *              `none` by fixed rule when they are filed (stampCheckFindingBreakdown).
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
  auditCategoryOf,
  breakdownForCheckFinding,
  breakdownForSignal,
  EB_SOURCES,
  EVIDENCE_LEVELS,
  isEbCode,
  isProvisional,
  normalizeExperience,
  normalizeRelabels,
  type EbCode,
  type EbSource,
  type Experience,
  type Grade,
  type PMethod,
  type Relabel,
} from './experience-breakdown.ts'
import { evidenceLevel, gradeOf, statusFor, type AssessableReport } from './assessment.ts'
import { nextFirstReadHistory, refuseDeadWithWorkaround } from './first-read-rules.ts'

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

const P_METHOD_OF: Partial<Record<EbSource, PMethod>> = { stage2: 'self_report', signal_rule: 'rule', check_rule: 'rule' }

/** The highest evidence level a Stage 1 breakdown may claim (ADR 0133): one sign, never more. @internal Exported for unit tests. */
export const STAGE1_MAX_LEVEL = 'E1' as const

/**
 * The grade of a Stage 1 breakdown. Stage 1 reads text only (the report's words, console errors,
 * failed requests), never a picture, so `icon` is not one of its signs; and a quick sort is a
 * first read, so the level is held at E1 even when words and a failing trace both point the same
 * way. Stage 2, when it runs, grades the report afresh.
 */
function stage1Grade(report: ExperienceTarget): Grade {
  const full = gradeOf(report)
  const signs = full.signs.filter((s) => s !== 'icon')
  const seen = evidenceLevel({ signs, contradiction: full.contradiction ?? null })
  const level = EVIDENCE_LEVELS.indexOf(seen) > EVIDENCE_LEVELS.indexOf(STAGE1_MAX_LEVEL) ? STAGE1_MAX_LEVEL : seen
  return { level, signs, ...(full.contradiction ? { contradiction: full.contradiction } : {}) }
}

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
  const grade = source === 'stage1' ? stage1Grade(report) : gradeOf(report)
  const prevExp = (report.experience && typeof report.experience === 'object' ? report.experience : {}) as Record<string, unknown>
  const relabels: Relabel[] = normalizeRelabels(prevExp.relabels)
  const from = isEbCode(report.eb_primary) ? report.eb_primary : null
  if (source === 'stage2' && from && from !== primary) {
    // Who set the label stage 2 replaced (Stage 1's first read, a Signals rule): how often it held.
    const fromSource = (EB_SOURCES as readonly unknown[]).includes(prevExp.source) ? (prevExp.source as EbSource) : null
    relabels.push({ from, to: primary, by: 'stage2', reason: null, at: new Date().toISOString(), ...(fromSource ? { from_source: fromSource } : {}) })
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
  // first_read_input and workaround describe the first read being replaced, so they never outlive
  // it: only a first read writes them, and any other writer's breakdown drops them. history is
  // written afresh by experienceColumns.
  for (const [k, v] of Object.entries(stored)) if (!(k in written) && !FIRST_READ_OWN_KEYS.has(k)) kept[k] = v
  return kept
}

const FIRST_READ_OWN_KEYS: ReadonlySet<string> = new Set(['first_read_input', 'workaround', 'history'])

/**
 * Normalised columns for a raw breakdown, or null when it has no primary code
 * (nothing is written then: an empty breakdown is not "none"). With the target
 * report, the envelope (evidence level, status, the model's own number) is filled in,
 * and the keys of the stored experience this writer does not own are kept.
 */
export function experienceColumns(raw: unknown, source: EbSource, report?: ExperienceTarget): ExperienceColumns | null {
  const first = normalizeExperience(raw, source)
  if (!first.primary) return null
  // R1's answer (a first read only) and the first-read history sit beside the normalised shape
  // (first-read-rules.ts, review r7 S4).
  const w = (raw as { workaround?: unknown } | null)?.workaround
  const own = source === 'stage1' && typeof w === 'boolean' ? { workaround: w } : {}
  if (!report) return { eb_primary: first.primary, eb_secondary: first.secondary, experience: { ...first.experience, ...own } }
  const n = normalizeExperience({ ...(raw as Record<string, unknown>), ...envelopeFor(raw, source, report, first.primary) }, source)
  const history = nextFirstReadHistory(report, source, first.primary, new Date().toISOString())
  return {
    eb_primary: first.primary,
    eb_secondary: n.secondary,
    experience: { ...keptStoredKeys(report, n.experience), ...n.experience, ...own, ...(history.length ? { history } : {}) } as Experience,
  }
}

/**
 * What the person was trying to do, from Stage 1's extraction (`extracted_symptoms`): its action,
 * then its expected result, as "<action> (expected: <expected>)"; either alone when the other is
 * missing or "unknown"; null when both are. Stage 1 and Stage 2 store it the same way, so promise
 * health's N1 intent share counts one thing (owner's review 2026-12-09).
 */
export function intentFromExtraction(extraction: unknown): string | null {
  const x = (extraction && typeof extraction === 'object' ? extraction : {}) as Record<string, unknown>
  const known = (v: unknown) => (typeof v === 'string' && v.trim() && v.trim().toLowerCase() !== 'unknown' ? v.trim() : null)
  const action = known(x.action)
  const expected = known(x.expected)
  return action ? (expected ? `${action} (expected: ${expected})` : action) : expected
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
  const intent = intentFromExtraction(extraction)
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
 * The breakdown of a Signal from its kind and title (a code-audit finding: from its fixed
 * category), with no model, or null when no rule applies (stage 2 may classify it once a person
 * promotes it).
 */
export function signalExperienceColumns(row: ExperienceTarget & {
  signal_kind?: string | null
  title?: string | null
  description?: string | null
}): ExperienceColumns | null {
  const code = breakdownForSignal(row)
  if (!code) return null
  const evidence = row.source === 'code_audit'
    ? `Code audit rule: ${auditCategoryOf(row.custom_metadata)}`
    : SIGNAL_RULE_EVIDENCE[code] ?? 'Signals rule'
  return experienceColumns(
    { primary: code, confidence: SIGNAL_RULE_CONFIDENCE, evidence: [evidence] },
    'signal_rule',
    row,
  )
}

/** The evidence line a first read gets when R1 refused its `dead` (refuseDeadWithWorkaround). */
export const R1_REFUSED_EVIDENCE = 'Rule R1: another way still reaches the goal, so not "Stuck, no way forward"'

/**
 * Stage 1's provisional breakdown (P0-1, 2026-12-09): the quick sort's `eb_primary`,
 * `eb_secondary` and one line of `eb_evidence`, as columns with source `stage1`, or null when it
 * named no known code. Only those three fields are read: Stage 1's own `confidence` is about how
 * clear the report was, not about the breakdown, so it is neither the breakdown's confidence nor
 * its `p_raw`. The grade is held at E1 (stage1Grade). The family is derived from the code
 * (EB_FAMILY), never asked of the model. Written only when the report has no breakdown yet.
 *
 * The intent comes from Stage 1's extraction (intentFromExtraction), as Stage 2 stores it: the
 * quick sort carries `action` and `expected` itself, so `extraction` defaults to it (live Stage 1
 * and the backfill both pass the full answer). Before 2026-12-09 this path stored no intent, so
 * N1 read 0% on reports that had one.
 *
 * Every first read written here was read from the report itself (`first_read_input: 'body'`):
 * live Stage 1, and since review r3 (2026-12-10) the backfill too, which sends the live prompt.
 */
export function stage1ExperienceColumns(classification: unknown, report: ExperienceTarget, extraction: unknown = classification): ExperienceColumns | null {
  const c = (classification && typeof classification === 'object' ? classification : {}) as Record<string, unknown>
  if (!isEbCode(c.eb_primary)) return null
  // R1 after the model (review r7 S4): a `dead` whose goal is still reachable another way is refused.
  const ruled = refuseDeadWithWorkaround(c.eb_primary, isEbCode(c.eb_secondary) && c.eb_primary !== 'none' ? c.eb_secondary : null, c.eb_workaround)
  // One short clause: the prompt asks for one; anything longer is cut at 160 characters.
  const evidence = typeof c.eb_evidence === 'string' && c.eb_evidence.trim() ? [`Quick sort: ${c.eb_evidence.trim().slice(0, 160)}`] : []
  if (ruled.refused) evidence.push(R1_REFUSED_EVIDENCE)
  return experienceColumns(
    {
      primary: ruled.primary,
      secondary: ruled.secondary,
      intent: intentFromExtraction(extraction),
      evidence,
      p_raw: null,
      p_method: null,
      first_read_input: 'body',
      ...(typeof c.eb_workaround === 'boolean' ? { workaround: c.eb_workaround } : {}),
    },
    'stage1',
    report,
  )
}

/** The evidence line of a check finding's breakdown, in plain words. */
export const CHECK_RULE_EVIDENCE = 'A check found this; nobody ran into it'

/**
 * The breakdown of one of Mushi Mushi's own check findings (CHECK_RULE_SOURCES): `none` by fixed
 * rule, no model. Null for any other source, ai_scan included.
 */
export function checkFindingExperienceColumns(row: ExperienceTarget): ExperienceColumns | null {
  const code = breakdownForCheckFinding(row.source)
  if (!code) return null
  return experienceColumns({ primary: code, confidence: 1, evidence: [CHECK_RULE_EVIDENCE] }, 'check_rule', row)
}

/**
 * The breakdown of a risk (reports.risk_kind, ADR 0143): `none` by fixed rule, whoever filed it. Nobody
 * has run into it, so no model is asked how the experience broke.
 */
export function riskBreakdownColumns(): ExperienceColumns {
  return experienceColumns({ primary: 'none', confidence: 1, evidence: [CHECK_RULE_EVIDENCE] }, 'check_rule', {})!
}

/**
 * Stamp a check finding's breakdown right after it is filed (release flag ebt_v1). Best effort:
 * never throws, writes only while the report has no breakdown, and returns whether it wrote.
 */
export async function stampCheckFindingBreakdown(
  db: SupabaseClient,
  projectId: string,
  reportId: string,
  row: ExperienceTarget,
  warn: Warn,
): Promise<boolean> {
  try {
    const cols = checkFindingExperienceColumns(row)
    if (!cols) return false
    if (!(await experienceFlagOn(db, projectId))) return false
    return await writeExperience(db, reportId, cols, warn, { onlyIfEmpty: true })
  } catch (e) {
    warn('Check finding breakdown not stored', { reportId, err: String(e) })
    return false
  }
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
 * `onlyIfFirstRead` (the backfill's redo) writes only while the report still carries that Stage 1
 * first read, the same code from source `stage1`, so a diagnosis or a person's label that landed
 * in between wins; it returns whether a row was actually changed.
 */
export async function writeExperience(
  db: SupabaseClient,
  reportId: string,
  cols: ExperienceColumns,
  warn: Warn,
  opts: { onlyIfEmpty?: boolean; onlyIfFirstRead?: EbCode } = {},
): Promise<boolean> {
  try {
    let q = db.from('reports').update(cols).eq('id', reportId)
    if (opts.onlyIfEmpty) q = q.is('eb_primary', null)
    if (opts.onlyIfFirstRead) {
      const { data, error } = await q.eq('eb_primary', opts.onlyIfFirstRead).eq('experience->>source', 'stage1').select('id')
      if (error) {
        warn('Experience breakdown not stored', { reportId, err: error.message, code: error.code ?? null })
        return false
      }
      return (data ?? []).length > 0
    }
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
    // A copy is not a rewrite: the head's first-read history stays on the head too.
    delete headExp.history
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
