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
  /** The bug's fix shipped: the PR that carried it and when (a release PR when the fix was folded into one). */
  fixed?: ShippedFix | null
}

/** A bug made from a finding whose fix shipped. */
export interface ShippedFix {
  /** The merged PR that carried it (the release PR when folded), when known. */
  pr: number | null
  url: string | null
  /** When it merged; null for a bug marked fixed with no merged fix on record. */
  at: string | null
}

interface FixRow {
  report_id: string | null
  pr_number: number | null
  pr_url: string | null
  merged_at: string | null
  merged_via_pr_number?: number | null
  merged_via_pr_url?: string | null
}

/**
 * Pure: which bugs made from findings have shipped (owner 2026-12-04: 36 of 47
 * "Fix these first" items had a merged fix and still showed red). The newest
 * merged fix of each report, its release PR first; a report marked fixed with
 * no merged fix on record ships with no PR. @internal Exported for tests.
 */
export function shippedFixes(fixes: readonly FixRow[], fixedReports: readonly string[] = []): Map<string, ShippedFix> {
  const out = new Map<string, ShippedFix>()
  for (const f of fixes) {
    if (!f.report_id || !f.merged_at || Number.isNaN(Date.parse(f.merged_at))) continue
    const prev = out.get(f.report_id)
    if (prev?.at && Date.parse(prev.at) >= Date.parse(f.merged_at)) continue
    const via = typeof f.merged_via_pr_number === 'number' && f.merged_via_pr_number > 0
    out.set(f.report_id, {
      pr: via ? f.merged_via_pr_number! : (f.pr_number ?? null),
      url: via ? (f.merged_via_pr_url ?? null) : (f.pr_url ?? null),
      at: f.merged_at,
    })
  }
  for (const id of fixedReports) if (!out.has(id)) out.set(id, { pr: null, url: null, at: null })
  return out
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
export function markView(m: CauseMark | null, shipped?: ReadonlyMap<string, ShippedFix>): CauseMarkView | null {
  if (!m) return null
  const fixed = m.verdict === 'bug' && m.reportId ? (shipped?.get(m.reportId) ?? null) : null
  return { verdict: m.verdict, reason: m.reason, note: m.note, at: m.at, reportId: m.reportId, ...(fixed ? { fixed } : {}) }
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

/**
 * The shipped fixes of the bugs made from findings (best effort: none when a
 * read fails, so the page shows the marks as before, never an error).
 */
export async function loadShippedFixes(db: MarksDb, projectId: string, reportIds: readonly string[]): Promise<Map<string, ShippedFix>> {
  const ids = [...new Set(reportIds)].slice(0, MARKS_READ)
  if (!ids.length) return new Map()
  const [fixes, reports] = await Promise.all([
    db
      .from('fix_attempts')
      .select('report_id, pr_number, pr_url, merged_at:shipped_at, merged_via_pr_number, merged_via_pr_url')
      .eq('project_id', projectId)
      .in('report_id', ids)
      .not('shipped_at', 'is', null),
    db.from('reports').select('id').eq('project_id', projectId).in('id', ids).eq('status', 'fixed'),
  ])
  if (fixes.error && reports.error) return new Map()
  return shippedFixes((fixes.data ?? []) as FixRow[], ((reports.data ?? []) as Array<{ id: string }>).map((r) => r.id))
}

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
