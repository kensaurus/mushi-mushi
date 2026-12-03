/**
 * ADR 0093 item 6: a Slack button acts only for a Slack user linked to a
 * Mushi member who may do it on that project, and runs as that member.
 * Linking is a one-time console link the Slack user starts and the member
 * confirms; only a hash of its token is stored.
 */
import { describe, expect, it } from 'vitest'
import {
  SLACK_LINK_HOURLY_CAP,
  createSlackLinkRequest,
  isSlackLinkToken,
  newSlackLinkToken,
  previewSlackLinkRequest,
  redeemSlackLinkRequest,
  sha256Hex,
  slackActorOf,
  slackLinkUrl,
  slackMemberForProject,
  slackRefusalText,
} from '../../supabase/functions/_shared/slack-identity.ts'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'

const TEAM = 'T0TEAM01'
const OTHER_TEAM = 'T0OTHER9'
const SLACK_USER = 'U0CLICKER'
const MEMBER = '11111111-1111-4111-8111-111111111111'
const VIEWER = '22222222-2222-4222-8222-222222222222'
const OUTSIDER = '33333333-3333-4333-8333-333333333333'
const PROJECT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const NOW = new Date('2026-12-02T10:00:00.000Z')

function db(seed: Record<string, Row[]> = {}, opts: Parameters<typeof makeFakeDb>[1] = {}) {
  return makeFakeDb(
    {
      projects: [{ id: PROJECT, owner_id: 'owner-x', organization_id: ORG }],
      organization_members: [
        { organization_id: ORG, user_id: MEMBER, role: 'member' },
        { organization_id: ORG, user_id: VIEWER, role: 'viewer' },
      ],
      project_members: [],
      project_settings: [{ project_id: PROJECT, slack_team_id: TEAM }],
      slack_user_links: [],
      slack_link_requests: [],
      ...seed,
    },
    { autoId: true, ...opts },
  )
}

const linked = (userId: string, team = TEAM, slackUser = SLACK_USER) => ({ slack_user_links: [{ id: 'l1', slack_team_id: team, slack_user_id: slackUser, user_id: userId, linked_at: NOW.toISOString() }] })
const actor = { teamId: TEAM, slackUserId: SLACK_USER }

describe('slackActorOf', () => {
  it('reads the Slack user and workspace; Enterprise Grid puts the workspace on the user', () => {
    expect(slackActorOf({ user: { id: SLACK_USER }, team: { id: TEAM } })).toEqual(actor)
    expect(slackActorOf({ user: { id: SLACK_USER, team_id: 'T0GRID01' }, team: { id: 'E0ENTERP' } })).toEqual({ teamId: 'T0GRID01', slackUserId: SLACK_USER })
  })
  it('drops ids that are not Slack ids', () => {
    expect(slackActorOf({ user: { id: 'unknown' }, team: { id: "T'; drop" } })).toEqual({ teamId: null, slackUserId: null })
    expect(slackActorOf({})).toEqual({ teamId: null, slackUserId: null })
  })
})

describe('one-time link', () => {
  it('stores only the hash of a 43-character token, for 15 minutes', async () => {
    const d = db()
    const res = await createSlackLinkRequest(d as never, actor, NOW)
    if (!res.ok) throw new Error('expected a link')
    expect(isSlackLinkToken(res.token)).toBe(true)
    const rows = d.table('slack_link_requests')
    expect(rows).toHaveLength(1)
    expect(rows[0].token_hash).toBe(await sha256Hex(res.token))
    expect(JSON.stringify(rows[0])).not.toContain(res.token)
    expect(res.expiresAt).toBe('2026-12-02T10:15:00.000Z')
  })

  it('caps link requests per Slack user per hour', async () => {
    const recent = Array.from({ length: SLACK_LINK_HOURLY_CAP }, (_, i) => ({
      id: `r${i}`, token_hash: 'f'.repeat(64), slack_team_id: TEAM, slack_user_id: SLACK_USER,
      created_at: new Date(NOW.getTime() - 5 * 60_000).toISOString(), expires_at: NOW.toISOString(), used_at: null,
    }))
    const res = await createSlackLinkRequest(db({ slack_link_requests: recent }) as never, actor, NOW)
    expect(res).toEqual({ ok: false, reason: 'rate_limited' })
  })

  it('links the Slack user to the member who redeems it, exactly once', async () => {
    const d = db()
    const created = await createSlackLinkRequest(d as never, actor, NOW)
    if (!created.ok) throw new Error('expected a link')
    expect(await previewSlackLinkRequest(d as never, created.token, NOW)).toMatchObject({ teamId: TEAM, slackUserId: SLACK_USER })

    const first = await redeemSlackLinkRequest(d as never, created.token, MEMBER, NOW)
    expect(first).toEqual({ ok: true, teamId: TEAM, slackUserId: SLACK_USER, replacedUserId: null })
    expect(d.table('slack_user_links')).toMatchObject([{ slack_team_id: TEAM, slack_user_id: SLACK_USER, user_id: MEMBER }])

    // A second use (by anyone) links nobody else.
    expect(await redeemSlackLinkRequest(d as never, created.token, OUTSIDER, NOW)).toEqual({ ok: false, reason: 'invalid' })
    expect(d.table('slack_user_links')).toMatchObject([{ user_id: MEMBER }])
    expect(await previewSlackLinkRequest(d as never, created.token, NOW)).toBeNull()
  })

  it('refuses an expired link and a made-up token', async () => {
    const d = db()
    const created = await createSlackLinkRequest(d as never, actor, NOW)
    if (!created.ok) throw new Error('expected a link')
    const later = new Date(NOW.getTime() + 16 * 60_000)
    expect(await redeemSlackLinkRequest(d as never, created.token, MEMBER, later)).toEqual({ ok: false, reason: 'invalid' })
    expect(await redeemSlackLinkRequest(d as never, newSlackLinkToken(), MEMBER, NOW)).toEqual({ ok: false, reason: 'invalid' })
    expect(await redeemSlackLinkRequest(d as never, 'short', MEMBER, NOW)).toEqual({ ok: false, reason: 'invalid' })
    expect(d.table('slack_user_links')).toHaveLength(0)
  })

  it('says when a new link replaced an earlier member', async () => {
    const d = db(linked(VIEWER))
    const created = await createSlackLinkRequest(d as never, actor, NOW)
    if (!created.ok) throw new Error('expected a link')
    const res = await redeemSlackLinkRequest(d as never, created.token, MEMBER, NOW)
    expect(res).toMatchObject({ ok: true, replacedUserId: VIEWER })
    expect(d.table('slack_user_links')).toMatchObject([{ user_id: MEMBER }])
  })

  it('builds the console URL only from an http(s) base', () => {
    expect(slackLinkUrl('https://console.example.com/', 'tok')).toBe('https://console.example.com/slack/link?token=tok')
    expect(slackLinkUrl(null, 'tok')).toBeNull()
    expect(slackLinkUrl('javascript:alert(1)', 'tok')).toBeNull()
  })
})

describe('slackMemberForProject', () => {
  it('acts as the linked member when their role allows it', async () => {
    expect(await slackMemberForProject(db(linked(MEMBER)) as never, actor, PROJECT)).toEqual({ ok: true, userId: MEMBER, role: 'member' })
  })

  it('refuses an unlinked Slack user', async () => {
    expect(await slackMemberForProject(db() as never, actor, PROJECT)).toMatchObject({ ok: false, reason: 'not_linked' })
  })

  it('refuses a click from another Slack workspace than the project connected', async () => {
    const d = db(linked(MEMBER, OTHER_TEAM))
    expect(await slackMemberForProject(d as never, { teamId: OTHER_TEAM, slackUserId: SLACK_USER }, PROJECT)).toMatchObject({ ok: false, reason: 'wrong_workspace' })
  })

  it('refuses a linked account that is not a member of the project', async () => {
    expect(await slackMemberForProject(db(linked(OUTSIDER)) as never, actor, PROJECT)).toMatchObject({ ok: false, reason: 'not_member' })
  })

  it('refuses a viewer', async () => {
    expect(await slackMemberForProject(db(linked(VIEWER)) as never, actor, PROJECT)).toMatchObject({ ok: false, reason: 'role' })
  })

  it('refuses a click with no Slack identity', async () => {
    expect(await slackMemberForProject(db(linked(MEMBER)) as never, { teamId: null, slackUserId: SLACK_USER }, PROJECT)).toMatchObject({ ok: false, reason: 'no_identity' })
  })

  it('fails closed when the link or the role cannot be read', async () => {
    const linkFails = db(linked(MEMBER), { failRead: (t) => (t === 'slack_user_links' ? 'boom' : null) })
    expect(await slackMemberForProject(linkFails as never, actor, PROJECT)).toMatchObject({ ok: false, reason: 'unavailable' })
    const roleFails = db(linked(MEMBER), { failRead: (t) => (t === 'organization_members' ? 'boom' : null) })
    expect(await slackMemberForProject(roleFails as never, actor, PROJECT)).toMatchObject({ ok: false, reason: 'unavailable' })
  })
})

describe('slackRefusalText', () => {
  it('gives an unlinked Slack user a one-time link', async () => {
    const d = db()
    const text = await slackRefusalText(d as never, actor, { reason: 'not_linked', message: 'x' }, 'https://console.example.com', NOW)
    expect(text).toMatch(/<https:\/\/console\.example\.com\/slack\/link\?token=[A-Za-z0-9_-]{43}\|Link my Slack account>/)
    expect(d.table('slack_link_requests')).toHaveLength(1)
  })
  it('gives other refusals no link', async () => {
    const d = db()
    const text = await slackRefusalText(d as never, actor, { reason: 'role', message: 'Your Mushi role cannot do this.' }, 'https://console.example.com', NOW)
    expect(text).toBe(':no_entry: Your Mushi role cannot do this.')
    expect(d.table('slack_link_requests')).toHaveLength(0)
  })
})
