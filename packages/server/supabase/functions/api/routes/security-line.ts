/**
 * FILE: packages/server/supabase/functions/api/routes/security-line.ts
 * PURPOSE: GET /v1/admin/projects/:id/security-line — Home's first line (owner's review r5,
 *          2026-12-17): how many security findings are open on this app and what is being done.
 *          Counts only, never a title. Console session of a project member. A read that fails or is
 *          cut short is an error, never a smaller number. Served by api-repo; `api` forwards it.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { REAL_REPORT_OR_FILTER } from '../../_shared/open-bugs.ts'
import { combineOrGroups } from '../../_shared/report-list-filters.ts'
import { RESOLVED_STATUSES, UNSORTED_FILING_FILTER, unsortedFilers, SECURITY_FINDING_OR_FILTER, securityLine } from '../../_shared/security-findings.ts'
import { dbError, jsonError, parseUuidParam, userCanAccessProject } from '../shared.ts'

/** Past it the counts would be a floor: refused instead. */
const MAX_FINDINGS = 1000
const ID_CHUNK = 100

export function registerSecurityLineRoute(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/security-line', jwtAuth, async (c: Context<{ Variables: Variables }>) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const projectId = parsed.value
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found.' } }, 404)

    const { data, error } = await db
      .from('reports')
      .select('id, status, custom_metadata, evidence_level')
      .eq('project_id', projectId)
      .eq('lane', 'bug')
      .not('status', 'in', RESOLVED_STATUSES)
      .or(combineOrGroups([SECURITY_FINDING_OR_FILTER, REAL_REPORT_OR_FILTER])!)
      .limit(MAX_FINDINGS)
    if (error) return dbError(c, error)
    const rows = (data ?? []) as Array<{ id: string; status: string | null; custom_metadata: Record<string, unknown> | null; evidence_level?: string | null }>
    if (rows.length >= MAX_FINDINGS) return jsonError(c, 'TOO_MANY', 'This app has too many open security findings to count here. Open the Bugs list.', 500)

    const ids = rows.map((r) => r.id)
    const parts: string[][] = []
    for (let i = 0; i < ids.length; i += ID_CHUNK) parts.push(ids.slice(i, i + ID_CHUNK))
    const reads = await Promise.all(parts.map((part) => db.from('fix_attempts').select('report_id, status, pr_state, merged_at, live_at').in('report_id', part).limit(1000)))
    const failed = reads.find((r) => r.error)?.error
    if (failed) return dbError(c, failed)
    // Audit filings nobody sorted yet: the line cannot say which are security findings. Null when the
    // read failed (for example before the risk_kind column is live): the line then says nothing about them.
    const counted = new Set(ids)
    const filers = unsortedFilers()
    let unsorted: number | null = null
    if (filers) {
      let unsortedQuery = db.from('reports').select('id').eq('project_id', projectId).eq('lane', 'bug').not('status', 'in', RESOLVED_STATUSES).in('custom_metadata->>filed_by', filers)
      for (const [column, value] of UNSORTED_FILING_FILTER.eq) unsortedQuery = unsortedQuery.eq(column, value)
      for (const column of UNSORTED_FILING_FILTER.isNull) unsortedQuery = unsortedQuery.is(column, null)
      const loose = await unsortedQuery.limit(MAX_FINDINGS)
      unsorted = loose.error ? null : ((loose.data ?? []) as Array<{ id: string }>).filter((r) => !counted.has(r.id)).length
    }
    const line = securityLine(rows, reads.flatMap((r) => r.data ?? []) as Array<{ report_id: string; status: string | null; pr_state: string | null; merged_at: string | null; live_at: string | null }>, new Date())
    return c.json({ ok: true, data: { ...line, unsorted } })
  })
}
