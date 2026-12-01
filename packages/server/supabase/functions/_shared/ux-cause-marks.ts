// SPDX-License-Identifier: MIT
/**
 * FILE: packages/server/supabase/functions/_shared/ux-cause-marks.ts
 * PURPOSE: Your verdict on a Screens finding, kept per cause across checks
 *          (owner's re-check of 1 Dec 2026, R5 and R6; migration
 *          20261202100000_ux_cause_marks):
 *
 *   - Confirm, Not a problem (with a reason, "capture fault" among them, and
 *     an optional note), or Make it a bug;
 *   - a cause marked "not a problem" stays marked on later checks: the same
 *     cause is shown greyed with the date it was marked, and is not counted;
 *   - the accuracy beside the typical score: confirmed (with bugs) divided by
 *     confirmed plus not a problem, after 20 marks.
 *
 * A cause key (`ux:<dimension>:<slug>`) can drift between checks ("shared
 * feedback widget", then "shared feedback widget reading"). The group route
 * offers marked keys to the grouping as keys to reuse, and a check read later
 * matches a reworded key in the same dimension (sameCause), so one mark keeps
 * covering its cause.
 *
 * Pure apart from zod and the I/O helpers at the bottom.
 */

import { z } from 'npm:zod@3'
import type { getServiceClient } from './db.ts'
import { patternKeyFor, type UxDimension } from './ux-scorecard.ts'

const NOT_A_PROBLEM_REASONS = ['capture_fault', 'by_design', 'wrong', 'already_fixed', 'other'] as const
type NotAProblemReason = (typeof NOT_A_PROBLEM_REASONS)[number]

/** PUT /v1/admin/projects/:pid/ux-scorecard-marks. */
export const CauseMarkBody = z
  .object({
    patternKey: z.string().trim().min(4).max(400).regex(/^ux:[a-z]+:/),
    dimension: z.string().trim().min(1).max(40),
    title: z.string().trim().min(1).max(300),
    verdict: z.enum(['confirmed', 'not_a_problem']),
    reason: z.enum(NOT_A_PROBLEM_REASONS).optional(),
    note: z.string().trim().max(500).optional(),
    /** Where it was marked (the address that opens it again). */
    run: z.string().trim().max(40).optional(),
    screen: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((b) => (b.verdict === 'not_a_problem') === !!b.reason, { message: 'Say why it is not a problem (reason), and only then.', path: ['reason'] })
export type CauseMarkBody = z.infer<typeof CauseMarkBody>

/** One stored verdict, as the routes read it. */
export interface CauseMark {
  patternKey: string
  dimension: string
  verdict: 'confirmed' | 'not_a_problem' | 'bug'
  reason: NotAProblemReason | null
  note: string | null
  at: string
  reportId: string | null
}

/** The console's shape of a mark, on each cause. */
interface CauseMarkView {
  verdict: CauseMark['verdict']
  reason: NotAProblemReason | null
  note: string | null
  at: string
  reportId: string | null
}

/** Pure: a ux_cause_marks row read back, or null when it is not one. @internal Exported for tests. */
export function readCauseMark(row: unknown): CauseMark | null {
  if (!row || typeof row !== 'object') return null
  const r = row as Record<string, unknown>
  if (typeof r.pattern_key !== 'string' || typeof r.verdict !== 'string' || !['confirmed', 'not_a_problem', 'bug'].includes(r.verdict)) return null
  const reason = typeof r.reason === 'string' && (NOT_A_PROBLEM_REASONS as readonly string[]).includes(r.reason) ? (r.reason as NotAProblemReason) : null
  return {
    patternKey: r.pattern_key,
    dimension: typeof r.dimension === 'string' ? r.dimension : '',
    verdict: r.verdict as CauseMark['verdict'],
    reason,
    note: typeof r.note === 'string' ? r.note : null,
    at: typeof r.marked_at === 'string' ? r.marked_at : '',
    reportId: typeof r.report_id === 'string' ? r.report_id : null,
  }
}

/**
 * Pure: the mark that covers a cause: its own key, else a marked key in the
 * same dimension that names the same thing (patternKeyFor's reuse rule), so
 * a reworded cause on a later check keeps its verdict.
 */
export function markForCause(c: { patternKey: string; dimension: string }, marks: ReadonlyMap<string, CauseMark>): CauseMark | null {
  const exact = marks.get(c.patternKey)
  if (exact) return exact
  const m = /^ux:([a-z]+):(.+)$/.exec(c.patternKey)
  if (!m) return null
  const same = [...marks.values()].filter((k) => k.dimension === c.dimension || k.patternKey.startsWith(`ux:${c.dimension}:`)).map((k) => k.patternKey)
  if (!same.length) return null
  const reused = patternKeyFor(c.dimension as UxDimension, m[2]!.replace(/-/g, ' '), same)
  return reused !== `ux:${c.dimension}:${m[2]}` ? (marks.get(reused) ?? null) : null
}

/** Pure: the console's view of a mark. */
export function markView(m: CauseMark | null): CauseMarkView | null {
  return m ? { verdict: m.verdict, reason: m.reason, note: m.note, at: m.at, reportId: m.reportId } : null
}

/** Pure: the marked findings, every check: confirmed (a bug counts: it was real) and not a problem. */
export function markAccuracy(marks: Iterable<Pick<CauseMark, 'verdict'>>): { confirmed: number; notAProblem: number } {
  let confirmed = 0
  let notAProblem = 0
  for (const m of marks) {
    if (m.verdict === 'not_a_problem') notAProblem += 1
    else confirmed += 1
  }
  return { confirmed, notAProblem }
}

/**
 * Pure: "Make it a bug" (R5) files the one cause a person chose, whatever its
 * confidence; a cause that already has an open bug refreshes that one. The
 * automatic filing's rule (planFiling, shared with @mushi-mushi/ux) is not
 * touched.
 */
export function chosenFiling<T extends { patternKey: string }>(cause: T, openKeys: ReadonlySet<string>): { file: T[]; update: T[]; overCap: T[] } {
  return openKeys.has(cause.patternKey) ? { file: [], update: [cause], overCap: [] } : { file: [cause], update: [], overCap: [] }
}

/** The pattern keys the group route offers for reuse: open reports' keys, then marked keys (the grouping keeps a cause's key). */
export function reuseKeys(openKeys: readonly string[], marks: Iterable<Pick<CauseMark, 'patternKey'>>): string[] {
  return [...new Set([...openKeys, ...[...marks].map((m) => m.patternKey)])]
}

// ── I/O ─────────────────────────────────────────────────────────────────────

/** Marks one app keeps at most (one per cause it has seen). */
const MARKS_READ = 1000

type MarksDb = ReturnType<typeof getServiceClient>

/** The app's marks by key. Best effort: none when the table cannot be read (an older database), never an error. */
export async function loadCauseMarks(db: MarksDb, projectId: string): Promise<Map<string, CauseMark>> {
  const { data, error } = await db
    .from('ux_cause_marks')
    .select('pattern_key, dimension, verdict, reason, note, report_id, marked_at')
    .eq('project_id', projectId)
    .order('marked_at', { ascending: false })
    .limit(MARKS_READ)
  if (error) return new Map()
  const out = new Map<string, CauseMark>()
  for (const row of (data ?? []) as unknown[]) {
    const m = readCauseMark(row)
    if (m) out.set(m.patternKey, m)
  }
  return out
}

/** Save one verdict (the latest wins), with who and when. */
export async function saveCauseMark(
  db: MarksDb,
  row: { projectId: string; patternKey: string; dimension: string; title: string; verdict: CauseMark['verdict']; reason?: NotAProblemReason | null; note?: string | null; reportId?: string | null; run?: string | null; screen?: string | null; userId: string; now: Date },
): Promise<{ error: { message: string } | null }> {
  const { error } = await db.from('ux_cause_marks').upsert(
    {
      project_id: row.projectId,
      pattern_key: row.patternKey,
      dimension: row.dimension.slice(0, 40),
      title: row.title.slice(0, 300),
      verdict: row.verdict,
      reason: row.verdict === 'not_a_problem' ? (row.reason ?? 'other') : null,
      note: row.note?.trim() ? row.note.trim().slice(0, 500) : null,
      report_id: row.reportId ?? null,
      local_run_id: row.run ?? null,
      screen_key: row.screen ?? null,
      marked_by: row.userId,
      marked_at: row.now.toISOString(),
    },
    { onConflict: 'project_id,pattern_key' },
  )
  return { error }
}
