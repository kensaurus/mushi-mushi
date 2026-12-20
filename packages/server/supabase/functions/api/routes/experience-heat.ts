/**
 * FILE: packages/server/supabase/functions/api/routes/experience-heat.ts
 * PURPOSE: GET /v1/admin/projects/:id/experience/heat?days=30 — Home's "Where flow breaks"
 *          card (ADR 0131): diagnosed reports grouped by area × breakdown code, split by who
 *          wrote them (end user, operator, paid tester, agent, machine), so a person's pain is never
 *          mixed with an agent's audit.
 *
 *          The rows counted are the ones the Bugs list shows for
 *          `/reports?status=active&days=N&area=<area>&breakdown=<code>` (bugs lane, real reports,
 *          not dismissed, created in the window), so a cell's number is the list's number.
 *
 *          Each group also says how many of its reports carry Stage 1's first read and how many a
 *          checked breakdown (review r3, 2026-12-10), so Home can mark first reads provisional and
 *          show checked ones only; `breakdown_by=checked` gives the Bugs list the same rows.
 *
 *          `coverage` (P0-1 of the 2026-12-09 review): of the last 7 days' reports (the same
 *          rows, with or without a breakdown), how many have one, split into a full diagnosis
 *          (Stage 2 or a person), Stage 1's first read, and none. A zero says whether it was
 *          measured: with release flag ebt_v1 off nothing records breakdowns (`flag_off`).
 *
 *          Served by api-ext (api's deploy size limit); `api` forwards the path.
 *          Before migration 20261213300000 the columns are missing: the answer is an empty
 *          grid with `pending: true`, not an error.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { REAL_REPORT_OR_FILTER } from '../../_shared/open-bugs.ts'
import { parseWindowDays, reportWindowStartIso } from '../../_shared/report-list-filters.ts'
import { laneForKind } from '../../_shared/report-signal.ts'
import {
  aggregateBreakdownCoverage,
  aggregateExperienceHeat,
  COVERAGE_DAYS,
  isMissingColumnError,
  type BreakdownCoverage,
  type CoverageSourceRow,
  type ExperienceHeat,
  type HeatSourceRow,
} from '../../_shared/experience-read.ts'
import { experienceFlagOn } from '../../_shared/experience-writeback.ts'
import { dbError, parseUuidParam, userCanAccessProject } from '../shared.ts'

type Ctx = Context<{ Variables: Variables }>

const PAGE = 1000
/** At most this many reports are read; past it the counts are a floor (`truncated`). */
const MAX_ROWS = 10_000
const DEFAULT_DAYS = 30

/**
 * Who wrote it is the stored column only: the list's `reporter_kind` filter matches that. Who set
 * the breakdown is `experience->>source`, as the list's `breakdown_by` filter reads it.
 */
const HEAT_COLUMNS = 'area_tag, eb_primary, reporter_kind, known_by, eb_source:experience->>source'
/** Only who set the breakdown is needed from `experience`. */
const COVERAGE_COLUMNS = 'eb_primary, experience, known_by'
/**
 * Not worked out from code or settings (ADR 0143): nobody's flow broke there, so it is in no cell and no
 * share, as in promise health. Told apart here: this function has no upload room for the shared module.
 */
const someoneCouldMeetIt = (r: { known_by?: string | null }) => r.known_by !== 'inferred'

type Db = ReturnType<typeof getServiceClient>

/**
 * The week's coverage: every Bugs-list report of the last COVERAGE_DAYS days, with or without a
 * breakdown. One paged read, plus the flag. Never throws: a failed read is `read_failed`.
 */
async function breakdownCoverage(db: Db, projectId: string): Promise<BreakdownCoverage> {
  const since = reportWindowStartIso(COVERAGE_DAYS)
  const empty = (notMeasured: BreakdownCoverage['notMeasured']): BreakdownCoverage =>
    ({ days: COVERAGE_DAYS, since, notMeasured, total: 0, diagnosed: 0, provisional: 0, other: 0, missing: 0, truncated: false })
  const source: CoverageSourceRow[] = []
  let truncated = false
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('reports')
      .select(COVERAGE_COLUMNS)
      .eq('project_id', projectId)
      .eq('lane', laneForKind('bugs'))
      .neq('status', 'dismissed')
      .gte('created_at', since)
      .or(REAL_REPORT_OR_FILTER)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) return empty(isMissingColumnError(error) ? 'pending' : 'read_failed')
    const page = (data ?? []) as unknown as Array<CoverageSourceRow & { known_by?: string | null }>
    source.push(...page.filter(someoneCouldMeetIt))
    if (page.length < PAGE) break
    if (source.length >= MAX_ROWS) {
      truncated = true
      break
    }
  }
  const counts = aggregateBreakdownCoverage(source)
  // Some rows may carry a breakdown from before the flag was turned off; the rest were never asked.
  const on = await experienceFlagOn(db, projectId)
  return { days: COVERAGE_DAYS, since, notMeasured: on || counts.total - counts.missing > 0 ? null : 'flag_off', ...counts, truncated }
}

export function registerExperienceHeatRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/experience/heat', jwtAuth, async (c: Ctx) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const projectId = parsed.value
    const daysRaw = c.req.query('days')
    const days = daysRaw ? parseWindowDays(daysRaw) : DEFAULT_DAYS
    if (days == null) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'days must be a whole number from 1 to 90' } }, 400)
    }
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found.' } }, 404)

    const since = reportWindowStartIso(days)
    const source: HeatSourceRow[] = []
    let truncated = false
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db
        .from('reports')
        .select(HEAT_COLUMNS)
        .eq('project_id', projectId)
        .eq('lane', laneForKind('bugs'))
        .neq('status', 'dismissed')
        .gte('created_at', since)
        .not('eb_primary', 'is', null)
        .neq('eb_primary', 'none')
        .or(REAL_REPORT_OR_FILTER)
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1)
      if (error) {
        if (isMissingColumnError(error)) {
          const empty: ExperienceHeat & { pending: true; coverage: BreakdownCoverage } = {
            rows: [], total: 0, since, days, truncated: false, pending: true,
            coverage: { days: COVERAGE_DAYS, since: reportWindowStartIso(COVERAGE_DAYS), notMeasured: 'pending', total: 0, diagnosed: 0, provisional: 0, other: 0, missing: 0, truncated: false },
          }
          return c.json({ ok: true, data: empty })
        }
        return dbError(c, error)
      }
      const page = (data ?? []) as unknown as Array<HeatSourceRow & { known_by?: string | null }>
      source.push(...page.filter(someoneCouldMeetIt))
      if (page.length < PAGE) break
      if (source.length >= MAX_ROWS) {
        truncated = true
        break
      }
    }
    const { rows, total } = aggregateExperienceHeat(source)
    const coverage = await breakdownCoverage(db, projectId)
    const out: ExperienceHeat & { coverage: BreakdownCoverage } = { rows, total, since, days, truncated, coverage }
    return c.json({ ok: true, data: out })
  })
}
