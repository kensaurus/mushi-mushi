/**
 * FILE: packages/server/supabase/functions/api/routes/experience-heat.ts
 * PURPOSE: GET /v1/admin/projects/:id/experience/heat?days=30 — Home's "Where flow breaks"
 *          card (ADR 0131): diagnosed reports grouped by area × breakdown code, split by who
 *          wrote them (end user, operator, agent, machine), so a person's pain is never
 *          mixed with an agent's audit.
 *
 *          The rows counted are the ones the Bugs list shows for
 *          `/reports?status=active&days=N&area=<area>&breakdown=<code>` (bugs lane, real reports,
 *          not dismissed, created in the window), so a cell's number is the list's number.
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
import { aggregateExperienceHeat, isMissingColumnError, type ExperienceHeat, type HeatSourceRow } from '../../_shared/experience-read.ts'
import { dbError, parseUuidParam, userCanAccessProject } from '../shared.ts'

type Ctx = Context<{ Variables: Variables }>

const PAGE = 1000
/** At most this many reports are read; past it the counts are a floor (`truncated`). */
const MAX_ROWS = 10_000
const DEFAULT_DAYS = 30

/** Who wrote it is the stored column only: the list's `reporter_kind` filter matches that. */
const HEAT_COLUMNS = 'area_tag, eb_primary, reporter_kind'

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
          const empty: ExperienceHeat & { pending: true } = { rows: [], total: 0, since, days, truncated: false, pending: true }
          return c.json({ ok: true, data: empty })
        }
        return dbError(c, error)
      }
      const page = (data ?? []) as unknown as HeatSourceRow[]
      source.push(...page)
      if (page.length < PAGE) break
      if (source.length >= MAX_ROWS) {
        truncated = true
        break
      }
    }
    const { rows, total } = aggregateExperienceHeat(source)
    const out: ExperienceHeat = { rows, total, since, days, truncated }
    return c.json({ ok: true, data: out })
  })
}
