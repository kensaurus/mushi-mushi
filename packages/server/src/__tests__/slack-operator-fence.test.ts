/**
 * FILE: slack-operator-fence.test.ts
 * PURPOSE: ADR 0120. The env SLACK_BOT_TOKEN / SLACK_CHANNEL_ID are the
 *          operator's own Slack workspace. On 2026-11-10 a report card from a
 *          project in ANOTHER Mushi organization, with no Slack of its own, was
 *          posted into the operator's channel through them. A project the
 *          operator does not own can never reach the env bot: no token, no
 *          channel, no request to Slack.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const OPERATOR = 'aaaaaaaa-0000-4000-8000-000000000001'
const STRANGER = 'bbbbbbbb-0000-4000-8000-000000000002'
const OP_APP = 'cccccccc-0000-4000-8000-000000000003'
const OTHER_ORG_APP = 'dddddddd-0000-4000-8000-000000000004'

const env: Record<string, string> = {
  SLACK_BOT_TOKEN: 'xoxb-operator-env-token', // check-no-secrets: ignore-line — fixture
  SLACK_CHANNEL_ID: 'C0OPERATOR',
  MUSHI_OPERATOR_USER_IDS: OPERATOR,
}
;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { env: { get: (k: string) => env[k] } }

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})

const { resolveSlackBotToken, sendBotMessage, sendReportNotification, updateReportMessage } = await import('../../supabase/functions/_shared/slack.ts')

/** A minimal db: project owners, and project_settings without a Slack token of their own. */
function db() {
  const owners: Record<string, string> = { [OP_APP]: OPERATOR, [OTHER_ORG_APP]: STRANGER }
  return {
    from(table: string) {
      let id = ''
      const q = {
        select: () => q,
        eq: (_k: string, v: string) => {
          id = v
          return q
        },
        maybeSingle: async () => ({ data: table === 'projects' ? { owner_id: owners[id] ?? null } : table === 'project_settings' ? { slack_bot_token_ref: null } : null, error: null }),
      }
      return q
    },
    rpc: async () => ({ data: null, error: null }),
  }
}

let fetchSpy: ReturnType<typeof vi.fn>
beforeEach(() => {
  fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify({ ok: true, ts: '1.2', channel: JSON.parse(String(init?.body ?? '{}')).channel }), { status: 200 }))
  vi.stubGlobal('fetch', fetchSpy)
})
afterEach(() => vi.unstubAllGlobals())

describe('the operator Slack bot is fenced to the operator’s projects', () => {
  it('a project of another organization gets no token, and nothing is sent', async () => {
    expect(await resolveSlackBotToken(db(), OTHER_ORG_APP)).toBeNull()
    const res = await sendBotMessage({ text: 'a report', db: db(), projectId: OTHER_ORG_APP })
    expect(res).toMatchObject({ ok: false, error: 'no_bot_token' })
    const ts = await sendReportNotification({ projectName: 'x', category: 'bug', severity: 'high', summary: 's', reporterToken: 'r', pageUrl: '', reportId: 'r1', projectId: OTHER_ORG_APP } as never, { db: db(), projectId: OTHER_ORG_APP })
    expect(ts).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('the operator’s own project still posts to the operator channel', async () => {
    expect(await resolveSlackBotToken(db(), OP_APP)).toBe(env.SLACK_BOT_TOKEN)
    const res = await sendBotMessage({ text: 'a report', db: db(), projectId: OP_APP })
    expect(res.ok).toBe(true)
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1].body)).channel).toBe('C0OPERATOR')
  })

  it('updating a card follows the same rule as posting one', async () => {
    const card = { channel: 'C0THEIRS', ts: '1.2', text: 'Resolved' }
    expect(await updateReportMessage({ ...card, db: db(), projectId: OTHER_ORG_APP })).toEqual({ ok: false, error: 'no_bot_token' })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(await updateReportMessage({ ...card, db: db(), projectId: OP_APP })).toEqual({ ok: true })
    expect(String((fetchSpy.mock.calls[0][1].headers as Record<string, string>).Authorization)).toContain(env.SLACK_BOT_TOKEN)
  })

  it('with no operator list configured, nobody is the operator (fail closed)', async () => {
    const saved = env.MUSHI_OPERATOR_USER_IDS
    env.MUSHI_OPERATOR_USER_IDS = ''
    try {
      expect(await resolveSlackBotToken(db(), OP_APP)).toBeNull()
    } finally {
      env.MUSHI_OPERATOR_USER_IDS = saved
    }
  })
})
