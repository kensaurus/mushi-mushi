/**
 * ADR 0093 item 6 on ADR 0088's approvals: Approve / Decline in Slack count
 * only for a linked member who may approve on the project, and the approval
 * records that member (decided_via 'slack'). Approving runs through the API
 * as the member; nothing runs for anyone else.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  APPROVE_ACTION,
  DECLINE_ACTION,
  apiApproveRunner,
  buildApprovalBlocks,
  decideApprovalFromSlack,
  internalApproveUrl,
  notifyApprovalInSlack,
} from '../../supabase/functions/_shared/slack-approval.ts'
import type { ApprovalRow } from '../../supabase/functions/_shared/approvals.ts'
import { AI_MARK_ID } from '../../supabase/functions/_shared/ai-text-mark.ts'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'

const TEAM = 'T0TEAM01'
const SLACK_USER = 'U0CLICKER'
const MEMBER = '11111111-1111-4111-8111-111111111111'
const VIEWER = '22222222-2222-4222-8222-222222222222'
const PROJECT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const APPROVAL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const NOW = new Date('2026-12-02T10:00:00.000Z')
const actor = { teamId: TEAM, slackUserId: SLACK_USER }

function approval(over: Partial<ApprovalRow> = {}): ApprovalRow {
  return {
    id: APPROVAL,
    project_id: PROJECT,
    kind: 'fix_merge',
    target: { fixAttemptId: 'f1', prNumber: 195, repo: 'acme/app', headSha: 'abc' },
    target_key: 'fix_merge:f1:abc',
    summary: 'Merge PR #195 in acme/app',
    requested_by_key_id: null,
    requested_by_user_id: null,
    requested_by_key_prefix: 'mushi_test01',
    requested_via: 'mcp',
    status: 'pending',
    approver_user_id: null,
    decided_via: null,
    reason: null,
    result: null,
    created_at: '2026-12-02T09:00:00.000Z',
    expires_at: '2026-12-03T09:00:00.000Z',
    decided_at: null,
    ...over,
  }
}

function db(linkTo: string | null, row: Partial<ApprovalRow> = {}, extra: Record<string, Row[]> = {}) {
  return makeFakeDb({
    projects: [{ id: PROJECT, owner_id: 'owner-x', organization_id: ORG }],
    organization_members: [
      { organization_id: ORG, user_id: MEMBER, role: 'member' },
      { organization_id: ORG, user_id: VIEWER, role: 'viewer' },
    ],
    project_members: [],
    project_settings: [{ project_id: PROJECT, slack_team_id: TEAM, slack_channel_id: 'C0CHAN01' }],
    slack_user_links: linkTo ? [{ id: 'l1', slack_team_id: TEAM, slack_user_id: SLACK_USER, user_id: linkTo, linked_at: NOW.toISOString() }] : [],
    slack_link_requests: [],
    approvals: [approval(row) as unknown as Row],
    ...extra,
  })
}

const okRunner = () => vi.fn(async () => ({ status: 200, body: { ok: true, data: { merged: true } } as Record<string, unknown> }))

describe('decideApprovalFromSlack', () => {
  it('declines as the linked member and records them as the approver', async () => {
    const d = db(MEMBER)
    const approve = okRunner()
    const res = await decideApprovalFromSlack(d as never, { approvalId: APPROVAL, decision: 'decline', actor, now: NOW }, { approve })
    expect(res).toMatchObject({ ok: true, decision: 'decline', approverUserId: MEMBER })
    expect(d.table('approvals')[0]).toMatchObject({ status: 'declined', approver_user_id: MEMBER, decided_via: 'slack' })
    expect(approve).not.toHaveBeenCalled()
  })

  it('approves through the API as the linked member', async () => {
    const approve = okRunner()
    const res = await decideApprovalFromSlack(db(MEMBER) as never, { approvalId: APPROVAL, decision: 'approve', actor, now: NOW }, { approve })
    expect(approve).toHaveBeenCalledWith(APPROVAL, MEMBER)
    expect(res).toMatchObject({ ok: true, decision: 'approve', approverUserId: MEMBER })
  })

  it('runs nothing for an unlinked Slack user, and says to link', async () => {
    const d = db(null)
    const approve = okRunner()
    const res = await decideApprovalFromSlack(d as never, { approvalId: APPROVAL, decision: 'approve', actor, now: NOW }, { approve })
    expect(res).toMatchObject({ ok: false, refusal: { reason: 'not_linked' } })
    expect(approve).not.toHaveBeenCalled()
    const declined = await decideApprovalFromSlack(d as never, { approvalId: APPROVAL, decision: 'decline', actor, now: NOW }, { approve })
    expect(declined.ok).toBe(false)
    expect(d.table('approvals')[0]).toMatchObject({ status: 'pending', approver_user_id: null })
  })

  it('runs nothing for a viewer', async () => {
    const d = db(VIEWER)
    const approve = okRunner()
    const res = await decideApprovalFromSlack(d as never, { approvalId: APPROVAL, decision: 'decline', actor, now: NOW }, { approve })
    expect(res).toMatchObject({ ok: false, refusal: { reason: 'role' } })
    expect(d.table('approvals')[0]).toMatchObject({ status: 'pending' })
  })

  it('runs nothing for a click from another workspace', async () => {
    const approve = okRunner()
    const res = await decideApprovalFromSlack(db(MEMBER) as never, { approvalId: APPROVAL, decision: 'approve', actor: { teamId: 'T0OTHER9', slackUserId: SLACK_USER }, now: NOW }, { approve })
    expect(res).toMatchObject({ ok: false, refusal: { reason: 'wrong_workspace' } })
    expect(approve).not.toHaveBeenCalled()
  })

  it('runs nothing once a request is decided or expired', async () => {
    const approve = okRunner()
    const decided = await decideApprovalFromSlack(db(MEMBER, { status: 'declined', decided_at: NOW.toISOString() }) as never, { approvalId: APPROVAL, decision: 'approve', actor, now: NOW }, { approve })
    expect(decided.text).toContain('already declined')
    const expired = await decideApprovalFromSlack(db(MEMBER, { expires_at: '2026-12-02T09:30:00.000Z' }) as never, { approvalId: APPROVAL, decision: 'approve', actor, now: NOW }, { approve })
    expect(expired.text).toContain('already expired')
    expect(approve).not.toHaveBeenCalled()
  })

  it('reports a refused action without claiming success', async () => {
    const approve = vi.fn(async () => ({ status: 409, body: { ok: false, error: { code: 'GATES', message: 'CI is red on this commit.' } } as Record<string, unknown> }))
    const res = await decideApprovalFromSlack(db(MEMBER) as never, { approvalId: APPROVAL, decision: 'approve', actor, now: NOW }, { approve })
    expect(res).toMatchObject({ ok: false })
    expect(res.text).toContain('CI is red on this commit.')
  })

  it('refuses an id that is not a uuid without reading anything', async () => {
    const approve = okRunner()
    const res = await decideApprovalFromSlack(db(MEMBER) as never, { approvalId: 'nope', decision: 'approve', actor, now: NOW }, { approve })
    expect(res.ok).toBe(false)
    expect(approve).not.toHaveBeenCalled()
  })
})

describe('approval card', () => {
  it('carries Approve and Decline for this approval, with a confirm on Approve', () => {
    const blocks = buildApprovalBlocks(approval(), 'https://console.example.com') as Array<{ type: string; elements?: Array<Record<string, unknown>> }>
    const actions = blocks.find((b) => b.type === 'actions')!.elements!
    expect(actions.map((e) => e.action_id)).toEqual([`${APPROVE_ACTION}:${APPROVAL}`, `${DECLINE_ACTION}:${APPROVAL}`, `open_approval:${APPROVAL}`])
    expect(actions[0].confirm).toBeTruthy()
    expect(actions[2].url).toBe(`https://console.example.com/approvals?id=${APPROVAL}`)
  })

  it('escapes the summary so a key cannot inject Slack markup', () => {
    const blocks = buildApprovalBlocks(approval({ summary: 'Merge <!channel> & <https://evil|x>' }), null)
    expect(JSON.stringify(blocks)).not.toContain('<!channel>')
    expect(JSON.stringify(blocks)).toContain('&lt;!channel&gt;')
  })

  it("marks the fix agent's summary as AI-written, and only that", () => {
    const quoted = buildApprovalBlocks(approval({ summary: 'Merge PR #195 in acme/app: Guard the empty cart' }), null) as Array<{ block_id?: string }>
    expect(quoted.some((b) => b.block_id === AI_MARK_ID)).toBe(true)
    const plain = buildApprovalBlocks(approval(), null) as Array<{ block_id?: string }>
    expect(plain.some((b) => b.block_id === AI_MARK_ID)).toBe(false)
  })

  it('posts the card to the project channel', async () => {
    const send = vi.fn(async () => ({ ok: true }))
    expect(await notifyApprovalInSlack(db(null) as never, approval(), { send, adminBaseUrl: null })).toBe(true)
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ channel: 'C0CHAN01', projectId: PROJECT }))
  })

  it('posts nothing for a project without its own channel', async () => {
    const send = vi.fn(async () => ({ ok: true }))
    const noChannel = db(null, {}, { project_settings: [{ project_id: PROJECT, slack_team_id: TEAM, slack_channel_id: null }] })
    expect(await notifyApprovalInSlack(noChannel as never, approval(), { send, adminBaseUrl: null })).toBe(false)
    const noSettings = db(null, {}, { project_settings: [] })
    expect(await notifyApprovalInSlack(noSettings as never, approval(), { send, adminBaseUrl: null })).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('never throws when Slack is not set up', async () => {
    const send = vi.fn(async () => {
      throw new Error('no token')
    })
    expect(await notifyApprovalInSlack(db(null) as never, approval(), { send, adminBaseUrl: null })).toBe(false)
  })
})

describe('apiApproveRunner', () => {
  it('calls the service-only approve route with the member id', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    const run = apiApproveRunner('https://x.supabase.co/', 'service-key', fetchImpl as never)
    expect(await run(APPROVAL, MEMBER)).toEqual({ status: 200, body: { ok: true } })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`https://x.supabase.co/functions/v1/api/v1/internal/approvals/${APPROVAL}/approve`)
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer service-key')
    expect(JSON.parse(String(init.body))).toEqual({ approverUserId: MEMBER, decidedVia: 'slack' })
  })
  it('has no URL for a bad id or base', () => {
    expect(internalApproveUrl('https://x.supabase.co', '../admin')).toBeNull()
    expect(internalApproveUrl(null, APPROVAL)).toBeNull()
  })
})

describe('approval card wiring', () => {
  const FN = resolve(__dirname, '../../supabase/functions')
  const card =
    /if \(created\) \{\s*runInBackground\(notifyApprovalInSlack\(db, approval, \{ send: sendBotMessage, adminBaseUrl: Deno\.env\.get\('ADMIN_BASE_URL'\) \}\), 'approval-slack-card'\);?\s*\}/

  for (const route of ['api/routes/fix-merge-run.ts', 'api/routes/fix-dispatch.ts']) {
    it(`${route} posts the card once, when a request is first stored`, () => {
      const src = readFileSync(resolve(FN, route), 'utf8')
      expect(src).toMatch(/const \{ approval, created \} = await requestApproval\(db, \{/)
      expect(src).toMatch(card)
    })
  }
})
