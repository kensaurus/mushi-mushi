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

const TITLE_CAP = 300

export function reportDisplayTitle(row: {
  title?: string | null
  summary?: string | null
  description?: string | null
} | null | undefined): string | null {
  const raw = [row?.title, row?.summary, row?.description]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .find((value) => value.length > 0)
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
