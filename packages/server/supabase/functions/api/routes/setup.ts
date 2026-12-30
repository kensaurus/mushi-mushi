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
import { approvalPagePath } from '../../_shared/approvals.ts'
import { SETUP_SETTINGS, SETUP_YOURS, setupChannels, setupValues } from '../../_shared/setup-settings.ts'
import { proposeSetup } from '../../_shared/setup-propose.ts'
import { readSetupRow } from '../../_shared/setup-run.ts'
import { callerCanAccessProject, dbError } from '../shared.ts'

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
    const made = await proposeSetup(getServiceClient(), {
      projectId,
      body: await c.req.json().catch(() => null),
      keyId: (c.get('apiKeyId') as string | undefined) ?? null,
      keyPrefix: (c.get('apiKeyPrefix') as string | undefined) ?? null,
      userId: (c.get('userId') as string | undefined) ?? null,
      via: c.req.header('X-Mushi-Client') ?? null,
    })
    switch (made.status) {
      case 'secret':
        return c.json({ ok: false, error: { code: 'SECRET_DETECTED', message: `The plan appears to contain a ${made.found}. Leave it out: the person types keys into Settings themselves.` } }, 422)
      case 'limited':
        c.header('Retry-After', String(made.retryAfterSec))
        return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many setup plans for this app in the last hour. Try again later.' } }, 429)
      case 'unread':
        return dbError(c, made.error)
      case 'refused':
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: `${made.reason} Nothing was sent to the person.` } }, 400)
      // An answer, not an error.
      case 'no_change':
        return c.json({ ok: true, data: { status: 'no_change', message: 'Everything in this plan is set that way already, so nothing was sent. There is no page to press.', plan: { wish: made.plan.wish, rows: [], already: made.plan.already } } })
      // Two agents at once.
      case 'waiting':
        return c.json({ ok: false, error: { code: 'CONFLICT', message: 'Another agent sent a plan at the same moment. Send yours again.' } }, 409)
      case 'unavailable':
        return c.json({ ok: false, error: { code: 'APPROVALS_UNAVAILABLE', message: 'The plan could not be stored, so nothing was sent to the person. Try again in a minute.' } }, 503)
      case 'plan':
        return c.json({
          ok: true,
          data: {
            status: 'waiting_for_the_person',
            message: 'Nothing is changed yet. Give the person this page: they see before and after, and press once.',
            url: consolePageUrl(approvalPagePath(made.approval.id)),
            expiresAt: made.approval.expires_at,
            plan: { id: made.approval.id, wish: made.plan.wish, rows: made.plan.rows, already: made.plan.already, notes: made.notes },
          },
        })
    }
  })
}
