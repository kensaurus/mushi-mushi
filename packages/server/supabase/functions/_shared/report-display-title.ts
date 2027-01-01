/**
 * FILE: packages/server/supabase/functions/_shared/report-display-title.ts
 * PURPOSE: The bug title a skill run or pipeline list can show beside its
 *          short id. The list routes attach `report_title` so the console
 *          does not have to open each report.
 *
 * OVERVIEW:
 * - Prefer `title`, then `summary`, then `description`, as one line.
 * - `loadReportDisplayTitles` reads those columns for the given ids.
 * - A failed read returns an empty map. The list still loads.
 *
 * DEPENDENCIES:
 * - The service-role client passed in by the route (no client constructed here)
 *
 * USAGE:
 * - GET /v1/admin/skill-runs
 * - GET /v1/admin/skills/pipelines and the pipeline detail route
 *
 * NOTES:
 * - The console still shortens "what — detail" with `bugTitle`. This only
 *   picks and trims the stored text.
 */

import { bugTitle } from './plain-title.ts'

const TITLE_CAP = 300

export interface ReportTitleText {
  title?: string | null
  summary?: string | null
  description?: string | null
}

/** The text a report is named by: its title, else its summary, else what the reporter wrote. */
function titleText(row: ReportTitleText | null | undefined): string | null {
  return [row?.title, row?.summary, row?.description]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .find((value) => value.length > 0) ?? null
}

/**
 * A bug's title, the same on every page (2027-01-01: Bugs showed the title, Fixes the summary of the same
 * bug). One line: what stands before the dash, its first sentence. The console clamps it with CSS and shows
 * it in full on hover; `max` only guards a description with no sentence end.
 * The console's lib/plainTitle.ts `reportTitle` gives the same words (reportTitle.parity.test.ts).
 */
export function reportTitle(row: ReportTitleText | null | undefined, max = TITLE_CAP): string | null {
  const raw = titleText(row)
  return raw ? bugTitle(raw, max) : null
}

/** A model wrote the title that `reportTitle` shows, not the reporter. */
export function reportTitleByAi(row: ReportTitleText | null | undefined): boolean {
  return Boolean(row?.title?.trim() || row?.summary?.trim())
}

export function reportDisplayTitle(row: ReportTitleText | null | undefined): string | null {
  const raw = titleText(row)
  if (!raw) return null
  const oneLine = raw.replace(/\s+/g, ' ')
  if (oneLine.length <= TITLE_CAP) return oneLine
  return `${oneLine.slice(0, TITLE_CAP - 1).trimEnd()}…`
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Titles for the report ids a skill list already decided the caller may see.
 * The query builder is the service client’s; it is thenable, so the parameter
 * stays loose instead of importing the Supabase client type.
 */
export async function loadReportDisplayTitles(
  db: {
    // deno-lint-ignore no-explicit-any
    from(table: string): any
  },
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, string>> {
  const titles = new Map<string, string>()
  const unique = [...new Set(ids.filter((id): id is string => typeof id === 'string' && UUID_RE.test(id)))]
  if (unique.length === 0) return titles
  const { data, error } = await db.from('reports').select('id, title, summary, description').in('id', unique)
  if (error || !Array.isArray(data)) return titles
  for (const row of data) {
    if (!row || typeof row !== 'object') continue
    const rec = row as { id?: unknown; title?: unknown; summary?: unknown; description?: unknown }
    if (typeof rec.id !== 'string') continue
    const title = reportDisplayTitle({
      title: typeof rec.title === 'string' ? rec.title : null,
      summary: typeof rec.summary === 'string' ? rec.summary : null,
      description: typeof rec.description === 'string' ? rec.description : null,
    })
    if (title) titles.set(rec.id, title)
  }
  return titles
}
