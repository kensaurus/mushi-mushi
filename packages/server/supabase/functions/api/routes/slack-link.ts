/**
 * FILE: packages/server/supabase/functions/api/routes/slack-link.ts
 * PURPOSE: Link a Slack user to your Mushi account (ADR 0093, item 6). Served
 *          by api-loop (api forwards these paths).
 *
 *   GET    /v1/admin/slack/link?token=…  which Slack user and workspace the link connects
 *   POST   /v1/admin/slack/link          { token } — link it to you (once)
 *   GET    /v1/admin/slack/links         the Slack users linked to you
 *   DELETE /v1/admin/slack/links/:id     unlink one of them
 *
 * Console sessions only: a key never links a Slack user to a person. A Slack
 * button then acts as you only on apps where your role allows it
 * (_shared/slack-identity.ts). Linking and unlinking write an audit row on
 * each of your apps connected to that Slack workspace.
 */
import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import {
  isSlackLinkToken,
  listSlackLinks,
  previewSlackLinkRequest,
  redeemSlackLinkRequest,
  unlinkSlackUser,
} from '../../_shared/slack-identity.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const gone = (c: Context) =>
  c.json(
    {
      ok: false,
      error: {
        code: 'LINK_INVALID',
        message: 'This link was already used or has expired. Press the button in Slack again to get a new one.',
      },
    },
    410,
  )

const unavailable = (c: Context) =>
  c.json({ ok: false, error: { code: 'SLACK_LINK_UNAVAILABLE', message: 'Slack links could not be read. Try again in a minute.' } }, 503)

/** Audit rows on the caller's apps connected to this Slack workspace. Best-effort. */
async function auditOnWorkspaceApps(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  email: string | undefined,
  action: 'slack.linked' | 'slack.unlinked',
  teamId: string,
  slackUserId: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  try {
    const { data } = await db.from('project_settings').select('project_id').eq('slack_team_id', teamId).limit(50)
    for (const row of (data ?? []) as Array<{ project_id: string }>) {
      const { data: role } = await db.rpc('project_access_role', { p_user_id: userId, p_project_id: row.project_id })
      if (!role) continue
      await logAudit(db, row.project_id, userId, action, 'slack_user_link', slackUserId, { slack_team_id: teamId, slack_user_id: slackUserId, ...extra }, { email })
    }
  } catch (err) {
    log.warn('slack link audit failed', { action, err: errorForLog(err) })
  }
}

export function registerSlackLinkRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/slack/link', jwtAuth, async (c) => {
    const token = c.req.query('token') ?? ''
    if (!isSlackLinkToken(token)) return gone(c)
    try {
      const preview = await previewSlackLinkRequest(getServiceClient(), token)
      if (!preview) return gone(c)
      return c.json({ ok: true, data: { slackTeamId: preview.teamId, slackUserId: preview.slackUserId, expiresAt: preview.expiresAt } })
    } catch {
      return unavailable(c)
    }
  })

  app.post('/v1/admin/slack/link', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null
    const token = body?.token
    if (!isSlackLinkToken(token)) return gone(c)
    const db = getServiceClient()
    const result = await redeemSlackLinkRequest(db, token, userId)
    if (!result.ok) return result.reason === 'invalid' ? gone(c) : unavailable(c)
    await auditOnWorkspaceApps(db, userId, c.get('userEmail') as string | undefined, 'slack.linked', result.teamId, result.slackUserId, {
      replaced_user: result.replacedUserId !== null,
    })
    return c.json({ ok: true, data: { slackTeamId: result.teamId, slackUserId: result.slackUserId } })
  })

  app.get('/v1/admin/slack/links', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    try {
      const rows = await listSlackLinks(getServiceClient(), userId)
      return c.json({
        ok: true,
        data: { links: rows.map((r) => ({ id: r.id, slackTeamId: r.slack_team_id, slackUserId: r.slack_user_id, linkedAt: r.linked_at })) },
      })
    } catch {
      return unavailable(c)
    }
  })

  app.delete('/v1/admin/slack/links/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const id = c.req.param('id') ?? ''
    if (!UUID_RE.test(id)) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Link not found' } }, 404)
    const db = getServiceClient()
    let removed
    try {
      removed = await unlinkSlackUser(db, userId, id)
    } catch {
      return unavailable(c)
    }
    if (!removed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Link not found' } }, 404)
    await auditOnWorkspaceApps(db, userId, c.get('userEmail') as string | undefined, 'slack.unlinked', removed.slack_team_id, removed.slack_user_id)
    return c.json({ ok: true, data: { id } })
  })
}
