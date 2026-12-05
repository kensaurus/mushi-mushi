/**
 * FILE: packages/server/supabase/functions/api/routes/fix-attention.ts
 * PURPOSE: What a fix PR asks of its reviewer, and console views of a fix as
 *          review attention (ADR 0124). Served by api-more (api forwards the
 *          paths; api's size budget).
 *
 *   GET  /v1/admin/fixes/:id/expectation
 *        The expectation contract of the fix PR's latest checked head (phase
 *        1, show only), or null when Mushi check has not computed one. Any
 *        member of the app.
 *   POST /v1/admin/fixes/:id/attention  { viewId, dwellMs, automated? }
 *        One row per view: how long the fix's detail stayed open, as a bucket
 *        (under 10 s, 1 min, 5 min, 15 min, longer). Who looked is never
 *        stored; a console under browser automation is stored as automation,
 *        never as a person. The console sends it once, when the view ends.
 *        Any member of the app (viewers too: looking is not a change).
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { dbError, jsonError, userCanAccessProject } from '../shared.ts'
import { consoleViewRow, recordAttention } from '../../_shared/fix-attention.ts'
import { expectationSentence, expectationSummary, type Expectation } from '../../_shared/expectation-contract.ts'

type Ctx = Context<{ Variables: Variables }>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function registerFixAttentionRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/fixes/:id/expectation', jwtAuth, async (c: Ctx) => {
    const id = c.req.param('id') ?? ''
    if (!UUID_RE.test(id)) return jsonError(c, 'VALIDATION_ERROR', 'Not a fix id.', 400)
    const db = getServiceClient()
    const { data: fix, error } = await db.from('fix_attempts').select('id, project_id').eq('id', id).maybeSingle()
    if (error) return dbError(c, error)
    if (!fix) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    const access = await userCanAccessProject(db, c.get('userId') as string, fix.project_id as string)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    // Read on its own: a database without the column (before the migration) answers "none yet".
    const { data: row, error: readErr } = await db.from('fix_attempts').select('expectation').eq('id', id).maybeSingle()
    const e = readErr ? null : ((row as { expectation?: unknown } | null)?.expectation ?? null)
    const contract = e && typeof e === 'object' && (e as { version?: unknown }).version === 1 ? (e as Expectation) : null
    return c.json({ ok: true, data: { expectation: contract, sentence: contract ? expectationSentence(contract) : null, summary: contract ? expectationSummary(contract) : null } })
  })

  app.post('/v1/admin/fixes/:id/attention', jwtAuth, async (c: Ctx) => {
    const id = c.req.param('id') ?? ''
    if (!UUID_RE.test(id)) return jsonError(c, 'VALIDATION_ERROR', 'Not a fix id.', 400)
    let body: { viewId?: unknown; dwellMs?: unknown; automated?: unknown } = {}
    try {
      body = await c.req.json()
    } catch {
      return jsonError(c, 'VALIDATION_ERROR', 'Send { viewId, dwellMs }.', 400)
    }
    const db = getServiceClient()
    const { data: fix, error } = await db.from('fix_attempts').select('id, project_id, commit_sha').eq('id', id).maybeSingle()
    if (error) return dbError(c, error)
    if (!fix) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    const access = await userCanAccessProject(db, c.get('userId') as string, fix.project_id as string)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    const row = consoleViewRow(fix as { id: string; project_id: string; commit_sha: string | null }, {
      viewId: typeof body.viewId === 'string' ? body.viewId : '',
      dwellMs: typeof body.dwellMs === 'number' ? body.dwellMs : Number.NaN,
      automated: body.automated === true,
      at: new Date(),
    })
    if (!row) return jsonError(c, 'VALIDATION_ERROR', 'viewId (8-64 letters, digits, - or _) and dwellMs (0 or more) are required.', 400)
    const recorded = await recordAttention(db, [row])
    return c.json({ ok: true, data: { recorded } }, 202)
  })
}
