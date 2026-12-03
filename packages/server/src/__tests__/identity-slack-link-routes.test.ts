/**
 * ADR 0093 item 6 on the real route module (Hono, in-memory database): the
 * console finishes a Slack link once, for the signed-in member only; a member
 * lists and unlinks only their own links; each link and unlink writes an
 * audit row on the member's apps in that Slack workspace.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { createSlackLinkRequest } from '../../supabase/functions/_shared/slack-identity.ts'

const TEAM = 'T0TEAM01'
const SLACK_USER = 'U0CLICKER'
const ORG = 'a0000000-0000-4000-8000-000000000001'
const P = 'a0000000-0000-4000-8000-0000000000aa'
const MEMBER = 'c0000000-0000-4000-8000-000000000003'
const OTHER = 'c0000000-0000-4000-8000-000000000004'

let db: FakeDb
let currentUser = MEMBER
const audits: Array<{ projectId: string; actorId: string; action: string }> = []

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', currentUser)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({
  logAudit: async (_db: unknown, projectId: string, actorId: string, action: string) => {
    audits.push({ projectId, actorId, action })
  },
}))

let app: Hono

beforeAll(async () => {
  const { registerSlackLinkRoutes } = await import('../../supabase/functions/api/routes/slack-link.ts')
  app = new Hono()
  registerSlackLinkRoutes(app as never)
})

beforeEach(() => {
  currentUser = MEMBER
  audits.length = 0
  db = makeFakeDb(
    {
      projects: [{ id: P, owner_id: 'owner-x', organization_id: ORG }],
      organization_members: [{ organization_id: ORG, user_id: MEMBER, role: 'member' }],
      project_members: [],
      project_settings: [{ project_id: P, slack_team_id: TEAM }],
      slack_user_links: [],
      slack_link_requests: [],
    },
    { autoId: true },
  )
})

async function newToken(): Promise<string> {
  const res = await createSlackLinkRequest(db as never, { teamId: TEAM, slackUserId: SLACK_USER })
  if (!res.ok) throw new Error('expected a link')
  return res.token
}

const post = (body: unknown) => app.request('/v1/admin/slack/link', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })

describe('slack link routes', () => {
  it('shows which Slack user a link connects, without linking it', async () => {
    const token = await newToken()
    const res = await app.request(`/v1/admin/slack/link?token=${token}`)
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ slackTeamId: TEAM, slackUserId: SLACK_USER })
    expect(db.table('slack_user_links')).toHaveLength(0)
  })

  it('links the signed-in member once, and audits it on their app in that workspace', async () => {
    const token = await newToken()
    expect((await post({ token })).status).toBe(200)
    expect(db.table('slack_user_links')).toMatchObject([{ slack_team_id: TEAM, slack_user_id: SLACK_USER, user_id: MEMBER }])
    expect(audits).toEqual([{ projectId: P, actorId: MEMBER, action: 'slack.linked' }])

    currentUser = OTHER
    const again = await post({ token })
    expect(again.status).toBe(410)
    expect((await again.json()).error.code).toBe('LINK_INVALID')
    expect(db.table('slack_user_links')).toMatchObject([{ user_id: MEMBER }])
  })

  it('refuses a missing or made-up token', async () => {
    expect((await post({})).status).toBe(410)
    expect((await post({ token: 'x'.repeat(43) })).status).toBe(410)
    expect((await app.request('/v1/admin/slack/link?token=nope')).status).toBe(410)
  })

  it('lists and unlinks only your own links', async () => {
    db.table('slack_user_links').push(
      { id: 'e0000000-0000-4000-8000-000000000001', slack_team_id: TEAM, slack_user_id: SLACK_USER, user_id: MEMBER, linked_at: '2026-12-02T00:00:00Z' },
      { id: 'e0000000-0000-4000-8000-000000000002', slack_team_id: TEAM, slack_user_id: 'U0SOMEONE', user_id: OTHER, linked_at: '2026-12-02T00:00:00Z' },
    )
    const list = await (await app.request('/v1/admin/slack/links')).json()
    expect(list.data.links).toEqual([{ id: 'e0000000-0000-4000-8000-000000000001', slackTeamId: TEAM, slackUserId: SLACK_USER, linkedAt: '2026-12-02T00:00:00Z' }])

    const notMine = await app.request('/v1/admin/slack/links/e0000000-0000-4000-8000-000000000002', { method: 'DELETE' })
    expect(notMine.status).toBe(404)
    expect(db.table('slack_user_links')).toHaveLength(2)

    const mine = await app.request('/v1/admin/slack/links/e0000000-0000-4000-8000-000000000001', { method: 'DELETE' })
    expect(mine.status).toBe(200)
    expect(db.table('slack_user_links').map((r) => r.user_id)).toEqual([OTHER])
    expect(audits).toEqual([{ projectId: P, actorId: MEMBER, action: 'slack.unlinked' }])
  })
})
