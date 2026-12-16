/**
 * FILE: packages/server/supabase/functions/_shared/experience-read.ts
 * PURPOSE: The read side of the Experience Breakdown Taxonomy (ADR 0131): the Bugs list's
 *          `breakdown` and `reporter_kind` filters, the columns a report row carries, and the
 *          Home "Where flow breaks" aggregate (area × code, split by who wrote the report).
 *
 *          The codes and families come from experience-breakdown.ts (the stage 2 writer owns
 *          that file); this one only reads. A database before migration 20261213300000 has no
 *          eb_* columns: callers check `isMissingColumnError` and degrade (no fields on the
 *          list, MIGRATION_PENDING on a filter), never a 500 on the whole Bugs page.
 *
 *          Pure: no Deno, database or zod imports.
 */

import { EB_CODES, EB_FAMILY, EB_FAMILIES, isEbCode, type EbCode, type EbFamily } from './experience-breakdown.ts'
import { REPORTER_KINDS, isReporterKind, type ReporterKind } from './reporter-kind.ts'

/** The breakdown fields a report row carries (list follow-up read; detail reads `*`). */
export const BREAKDOWN_COLUMNS = 'id, eb_primary, eb_secondary, experience, reporter_feeling'
export const BREAKDOWN_FIELDS = ['eb_primary', 'eb_secondary', 'experience', 'reporter_feeling'] as const

/** "This column or table is not there yet" from PostgREST or Postgres. */
export function isMissingColumnError(err: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!err) return false
  return err.code === '42703' || err.code === 'PGRST204' || err.code === '42P01' || err.code === 'PGRST205'
}

export const MIGRATION_PENDING_MESSAGE =
  'Breakdowns are waiting for database update 20261213300000_reports_experience_breakdown. Try again after it is applied.'
export const REPORTER_KIND_PENDING_MESSAGE =
  'Filtering by who wrote a report waits for database update 20261207140000_reports_reporter_kind.'

export type BreakdownFilter =
  | { ok: true; codes: EbCode[] | null }
  | { ok: false; message: string }

/**
 * `breakdown=<code>` (e.g. `ack`) or `breakdown=<family letter>` (T, R, F, W, B, O, N).
 * Empty → no filter. Anything else is a 400, never a silently unfiltered list.
 */
export function parseBreakdownFilter(raw: string | null | undefined): BreakdownFilter {
  const v = (raw ?? '').trim()
  if (!v) return { ok: true, codes: null }
  if (isEbCode(v)) return { ok: true, codes: [v] }
  const family = v.toUpperCase()
  if (v.length === 1 && (EB_FAMILIES as readonly string[]).includes(family)) {
    return { ok: true, codes: EB_CODES.filter((c) => EB_FAMILY[c] === family) }
  }
  return {
    ok: false,
    message: `breakdown must be a code (${EB_CODES.join(', ')}) or a family letter (${EB_FAMILIES.join(', ')})`,
  }
}

/**
 * Who set a breakdown that counts as checked (review r3, 2026-12-10): the diagnosis, a person,
 * the reporter's own choice, or a fixed rule. Only Stage 1's quick first read is not checked.
 */
export const CHECKED_BREAKDOWN_SOURCES = ['stage2', 'person', 'reporter', 'check_rule', 'signal_rule'] as const

export type BreakdownByFilter = { ok: true; checkedOnly: boolean } | { ok: false; message: string }

/** `breakdown_by=checked`: only reports whose breakdown is not a first read. Empty → no filter. */
export function parseBreakdownByFilter(raw: string | null | undefined): BreakdownByFilter {
  const v = (raw ?? '').trim()
  if (!v) return { ok: true, checkedOnly: false }
  if (v === 'checked') return { ok: true, checkedOnly: true }
  return { ok: false, message: 'breakdown_by must be checked' }
}

export type ReporterKindFilter = { ok: true; kind: ReporterKind | null } | { ok: false; message: string }

/** `reporter_kind=end_user|operator|tester|agent|machine`; matches the stored column. */
export function parseReporterKindFilter(raw: string | null | undefined): ReporterKindFilter {
  const v = (raw ?? '').trim()
  if (!v) return { ok: true, kind: null }
  if (isReporterKind(v)) return { ok: true, kind: v }
  return { ok: false, message: `reporter_kind must be one of: ${REPORTER_KINDS.join(', ')}` }
}

/** One report as the heat read selects it. */
export interface HeatSourceRow {
  area_tag: string | null
  eb_primary: string | null
  reporter_kind: string | null
  /** Who set the breakdown (`experience->>source`), read as `eb_source`. */
  eb_source?: string | null
  /** The whole `experience`, when a caller read it instead of the alias. */
  experience?: unknown
}

/** Who set a heat row's breakdown: the `eb_source` alias, or `experience.source`. */
function heatSourceOf(r: HeatSourceRow): unknown {
  if (r.eb_source !== undefined) return r.eb_source
  return r.experience && typeof r.experience === 'object' ? (r.experience as { source?: unknown }).source : null
}

/** Who wrote it, as stored; `unknown` when the column is empty (rows from before 20261207140000). */
export type HeatReporterKind = ReporterKind | 'unknown'

export interface HeatRow {
  /** The report's area (`reports.area_tag`); null = no area yet. */
  area: string | null
  family: EbFamily
  code: EbCode
  reporter_kind: HeatReporterKind
  n: number
  /** Of n: Stage 1's first reads (source stage1), not checked yet. */
  first_read: number
  /** Of n: checked breakdowns (CHECKED_BREAKDOWN_SOURCES). A source neither counts is in n only. */
  checked: number
}

export interface ExperienceHeat {
  rows: HeatRow[]
  /** Reports counted (every row's n summed). */
  total: number
  /** Start of the window (ISO), the same one the Bugs list's `days` filter uses. */
  since: string
  days: number
  /** True when the read stopped at its row cap; the counts are then a floor. */
  truncated: boolean
}

// ---- Coverage: how many of the week's reports have a breakdown at all (P0-1, 2026-12-09) ----

/** Coverage is counted over the last week, whatever window the heat grid uses. */
export const COVERAGE_DAYS = 7

/** One report as the coverage read selects it. */
export interface CoverageSourceRow {
  eb_primary: string | null
  experience?: unknown
}

/** Why a coverage count is not a measurement: the breakdown is off for the app, or the columns are missing. */
type CoverageNotMeasured = 'flag_off' | 'pending' | 'read_failed'

export interface BreakdownCoverage {
  days: number
  since: string
  /** Null when it was measured; otherwise why the numbers below say nothing. */
  notMeasured: CoverageNotMeasured | null
  /** Reports in the window (the Bugs list's rows: bugs lane, real, not dismissed). */
  total: number
  /** A full diagnosis: Stage 2's breakdown, or a person's. */
  diagnosed: number
  /** Stage 1's first read only (at most E1). */
  provisional: number
  /** A Signals rule's or the reporter's own code. */
  other: number
  /** No breakdown at all. */
  missing: number
  /** True when the read stopped at its row cap; the counts are then a floor. */
  truncated: boolean
}

/**
 * Split the week's reports by who gave them a breakdown. `none` (no experience impact) counts as
 * having one: it was classified. A source this module does not know counts as `other`, never as
 * diagnosed.
 */
export function aggregateBreakdownCoverage(source: readonly CoverageSourceRow[]): Pick<BreakdownCoverage, 'total' | 'diagnosed' | 'provisional' | 'other' | 'missing'> {
  const out = { total: 0, diagnosed: 0, provisional: 0, other: 0, missing: 0 }
  for (const r of source) {
    out.total += 1
    if (!isEbCode(r.eb_primary)) {
      out.missing += 1
      continue
    }
    const exp = r.experience && typeof r.experience === 'object' ? (r.experience as Record<string, unknown>) : {}
    if (exp.source === 'stage2' || exp.source === 'person') out.diagnosed += 1
    else if (exp.source === 'stage1') out.provisional += 1
    else out.other += 1
  }
  return out
}

/**
 * Group reports by area × primary code × who wrote them. `none` (no experience impact) and
 * unknown codes are left out. Who wrote it is the stored `reporter_kind` only, never derived:
 * the Bugs list's `reporter_kind` filter matches the stored column, so a cell and the list it
 * opens count the same rows. An empty column is `unknown`, which only "everyone" counts.
 * Sorted: biggest group first, then area, then code, so the output is stable.
 */
export function aggregateExperienceHeat(source: readonly HeatSourceRow[]): { rows: HeatRow[]; total: number } {
  const groups = new Map<string, HeatRow>()
  let total = 0
  for (const r of source) {
    const code = r.eb_primary
    if (!isEbCode(code) || code === 'none') continue
    // Kept as stored: the Bugs list's `area=` filter matches the exact text.
    const area = typeof r.area_tag === 'string' && r.area_tag.trim() ? r.area_tag : null
    const kind: HeatReporterKind = isReporterKind(r.reporter_kind) ? r.reporter_kind : 'unknown'
    const key = `${area ?? ''}\u0000${code}\u0000${kind}`
    const g = groups.get(key) ?? { area, family: EB_FAMILY[code], code, reporter_kind: kind, n: 0, first_read: 0, checked: 0 }
    g.n += 1
    const by = heatSourceOf(r)
    if (by === 'stage1') g.first_read += 1
    else if ((CHECKED_BREAKDOWN_SOURCES as readonly unknown[]).includes(by)) g.checked += 1
    groups.set(key, g)
    total += 1
  }
  const rows = [...groups.values()].sort(
    (a, b) =>
      b.n - a.n ||
      (a.area ?? '￿').localeCompare(b.area ?? '￿') ||
      a.code.localeCompare(b.code) ||
      a.reporter_kind.localeCompare(b.reporter_kind),
  )
  return { rows, total }
}
