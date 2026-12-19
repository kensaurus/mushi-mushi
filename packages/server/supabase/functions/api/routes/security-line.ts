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
import { loadSecurityFindings, MAX_SECURITY_FINDINGS, RESOLVED_STATUSES, UNSORTED_FILING_FILTER, unsortedFilers, securityLine } from '../../_shared/security-findings.ts'
import { dbError, jsonError, parseUuidParam, userCanAccessProject } from '../shared.ts'

export function registerSecurityLineRoute(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/security-line', jwtAuth, async (c: Context<{ Variables: Variables }>) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const projectId = parsed.value
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found.' } }, 404)

    // The same read as the Bugs list's `fix_state` filter (_shared/security-findings.ts).
    const loaded = await loadSecurityFindings(db, [projectId])
    if (!loaded.ok && loaded.tooMany) return jsonError(c, 'TOO_MANY', 'This app has too many open security findings to count here. Open the Bugs list.', 500)
    if (!loaded.ok) return dbError(c, loaded.error)
    const ids = loaded.rows.map((r) => r.id)
    // Audit filings nobody sorted yet: the line cannot say which are security findings. Null when the
    // read failed (for example before the risk_kind column is live): the line then says nothing about them.
    const counted = new Set(ids)
    const filers = unsortedFilers()
    let unsorted: number | null = null
    if (filers) {
      let unsortedQuery = db.from('reports').select('id').eq('project_id', projectId).eq('lane', 'bug').not('status', 'in', RESOLVED_STATUSES).in('custom_metadata->>filed_by', filers)
      for (const [column, value] of UNSORTED_FILING_FILTER.eq) unsortedQuery = unsortedQuery.eq(column, value)
      for (const column of UNSORTED_FILING_FILTER.isNull) unsortedQuery = unsortedQuery.is(column, null)
      const loose = await unsortedQuery.limit(MAX_SECURITY_FINDINGS)
      unsorted = loose.error ? null : ((loose.data ?? []) as Array<{ id: string }>).filter((r) => !counted.has(r.id)).length
    }
    const line = securityLine(loaded.rows, loaded.attempts, new Date())
    return c.json({ ok: true, data: { ...line, unsorted } })
  })
}
