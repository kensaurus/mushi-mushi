/**
 * FILE: packages/server/supabase/functions/api/routes/credit-bought.ts
 * PURPOSE: GET /v1/admin/byok/credit-bought — Spend credits' first section (owner's request,
 *          2026-12-17): per Cursor account this period, the credit used by role and pool, then the
 *          fixes written, approved, shipped and confirmed (pull requests), and what is stuck. Counts
 *          only, from the apps the caller can see (_shared/credit-bought-db.ts). Console session.
 *          Served by api-repo; `api` forwards it.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { keyOwnerFilter } from '../../_shared/byok-scope.ts'
import { loadCreditBought } from '../../_shared/credit-bought-db.ts'
import { storedUsage } from '../../_shared/cursor-usage.ts'
import { appKeyOwner } from './byok-key-guards.ts'
import { dbErrorAs, dbError, resolveOwnedProject, scopedOwnedProjectIds } from '../shared.ts'

export function registerCreditBoughtRoute(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/byok/credit-bought', jwtAuth, async (c: Context<{ Variables: Variables }>) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const resolved = await resolveOwnedProject(c, db, userId, { noProjectResponse: () => c.json({ ok: true, data: { accounts: [], notRouted: { attempts: 0, prs: 0 } } }) })
    if ('response' in resolved) return resolved.response
    const { data: keys, error } = await db
      .from('byok_keys')
      .select('id, label, usage_reading')
      .eq('provider_slug', 'cursor')
      .in('status', ['active', 'quota_exhausted'])
      .or(keyOwnerFilter(await appKeyOwner(db, resolved.project)))
    if (error) return dbError(c, error)
    const projectIds = await scopedOwnedProjectIds(c, db, userId)
    try {
      const rows = ((keys ?? []) as Array<{ id: string; label: string | null; usage_reading: unknown }>).map((k) => {
        const u = storedUsage(k.usage_reading)
        return { id: k.id, label: k.label, usage: u ? { first: u.first, other: u.other, resetAt: u.resetAt } : null }
      })
      return c.json({ ok: true, data: await loadCreditBought(db, rows, projectIds) })
    } catch (err) {
      return dbErrorAs(c, { message: err instanceof Error ? err.message : String(err) }, 'READ_FAILED', 'Mushi Mushi could not add up what the credit bought. Try again in a moment.')
    }
  })
}
