/**
 * FILE: packages/server/supabase/functions/api/routes/setup.ts
 * PURPOSE: One prompt setup, the asking side (ADR 0170), for an agent and for a
 *          person's answers in Set up: read what can be set, and propose one
 *          plan. Neither changes a setting. The plan becomes a
 *          request on "Waiting for your OK"; a signed-in owner or admin presses
 *          there (approvals.ts).
 *
 *   GET  /v1/admin/projects/:id/setup  the settings, their values now, the chats that get alerts, what stays with the person
 *   POST /v1/admin/projects/:id/setup  { wish, changes: [{ set, to, why }] } → the plan and its page,
 *                                      or `no_change` when it is all set that way already
 *
 * A newer plan replaces the one that waits, so a person never has two to choose from.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { consolePageUrl } from '../../_shared/console-page-url.ts'
import { scanForSecrets } from '../../_shared/secret-scan.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { ApprovalsUnavailable, approvalPagePath, replaceWaitingSetup, requestApproval } from '../../_shared/approvals.ts'
import { SetupError, checkPlan, type SetupPlan } from '../../_shared/setup-core.ts'
import { SETUP_SETTINGS, SETUP_YOURS, setupChannels, setupNotes, setupValues } from '../../_shared/setup-settings.ts'
import { readSetupRow } from '../../_shared/setup-run.ts'
import { callerCanAccessProject, dbError } from '../shared.ts'

const PLANS_PER_HOUR = 30

async function projectOr404(c: Context): Promise<string | Response> {
  const projectId = c.req.param('id')!
  const access = await callerCanAccessProject(c, getServiceClient(), c.get('userId') as string, projectId)
  return access.allowed ? projectId : c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
}

export function registerSetupRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/setup', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const projectId = await projectOr404(c)
    if (projectId instanceof Response) return projectId
    let row
    try {
      row = await readSetupRow(getServiceClient(), projectId)
    } catch (err) {
      return dbError(c, err as { message: string })
    }
    const now = setupValues(row)
    return c.json({
      ok: true,
      data: {
        projectId,
        settings: SETUP_SETTINGS.map(({ id, group, what, does, type, choices, max, items }) => ({ id, group, what, does, type, choices, max, items, now: now[id] })),
        alertChannels: setupChannels(row),
        staysWithThePerson: SETUP_YOURS,
      },
    })
  })

  app.post('/v1/admin/projects/:id/setup', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const projectId = await projectOr404(c)
    if (projectId instanceof Response) return projectId
    const db = getServiceClient()
    const body = await c.req.json().catch(() => null)
    const leaked = scanForSecrets(JSON.stringify(body ?? {}))
    if (leaked) {
      return c.json({ ok: false, error: { code: 'SECRET_DETECTED', message: `The plan appears to contain a ${leaked}. Leave it out: the person types keys into Settings themselves.` } }, 422)
    }
    const limit = await claimTenantRateLimit(db, `setup-propose:${projectId}`, PLANS_PER_HOUR, 3600)
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSec ?? 60))
      return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many setup plans for this app in the last hour. Try again later.' } }, 429)
    }
    let row
    try {
      row = await readSetupRow(db, projectId)
    } catch (err) {
      return dbError(c, err as { message: string })
    }
    let plan: SetupPlan
    try {
      plan = checkPlan(SETUP_SETTINGS, setupValues(row), body)
    } catch (err) {
      if (!(err instanceof SetupError)) throw err
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: `${err.message.replace(/\.?$/, '.')} Nothing was sent to the person.` } }, 400)
    }
    // An answer, not an error, and before anything is replaced: a plan that waits keeps waiting.
    if (plan.rows.length === 0) {
      return c.json({ ok: true, data: { status: 'no_change', message: 'Everything in this plan is set that way already, so nothing was sent. There is no page to press.', plan: { wish: plan.wish, rows: [], already: plan.already } } })
    }
    const notes = setupNotes(plan.rows.map((r) => r.set), row)
    try {
      await replaceWaitingSetup(db, projectId)
      const { approval, created } = await requestApproval(db, {
        projectId,
        kind: 'settings_setup',
        target: { ...plan, notes },
        summary: `Change ${plan.rows.length} ${plan.rows.length === 1 ? 'setting' : 'settings'}: ${plan.wish}`,
        keyId: (c.get('apiKeyId') as string | undefined) ?? null,
        keyPrefix: (c.get('apiKeyPrefix') as string | undefined) ?? null,
        userId: (c.get('userId') as string | undefined) ?? null,
        via: c.req.header('X-Mushi-Client') ?? null,
      })
      // Two agents at once: the stored plan is the other one's, never pass it off as this one.
      if (!created) return c.json({ ok: false, error: { code: 'CONFLICT', message: 'Another agent sent a plan at the same moment. Send yours again.' } }, 409)
      return c.json({
        ok: true,
        data: {
          status: 'waiting_for_the_person',
          message: 'Nothing is changed yet. Give the person this page: they see before and after, and press once.',
          url: consolePageUrl(approvalPagePath(approval.id)),
          expiresAt: approval.expires_at,
          plan: { id: approval.id, wish: plan.wish, rows: plan.rows, already: plan.already, notes },
        },
      })
    } catch (err) {
      if (!(err instanceof ApprovalsUnavailable)) throw err
      return c.json({ ok: false, error: { code: 'APPROVALS_UNAVAILABLE', message: 'The plan could not be stored, so nothing was sent to the person. Try again in a minute.' } }, 503)
    }
  })
}
