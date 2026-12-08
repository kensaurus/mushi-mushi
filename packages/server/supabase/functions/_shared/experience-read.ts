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

export type ReporterKindFilter = { ok: true; kind: ReporterKind | null } | { ok: false; message: string }

/** `reporter_kind=end_user|operator|agent|machine`; matches the stored column. */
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
    const g = groups.get(key)
    if (g) g.n += 1
    else groups.set(key, { area, family: EB_FAMILY[code], code, reporter_kind: kind, n: 1 })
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
