/**
 * FILE: refused-report-alarm.test.ts
 * PURPOSE: A refused user report reaches the team once a day per app, on the workspace's alerts
 *          channel or, without one, in the chat the app's report cards use (2026-12-30: an app
 *          lost reports three days in a row and nobody was told).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
})
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
const chat = vi.hoisted(() => ({ slack: [] as string[], hook: [] as string[], discord: [] as string[], botOk: true }))
vi.mock('../../supabase/functions/_shared/slack.ts', () => ({
  sendBotMessage: async (o: { text: string }) => (chat.slack.push(o.text), { ok: chat.botOk, ts: null }),
  sendSlackText: async (_url: string, text: string) => void chat.hook.push(text),
  sendDiscordNotification: async (_url: string, text: string) => (chat.discord.push(text), { ok: true }),
}))

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
let n = 0

beforeEach(() => {
  chat.slack = []
  chat.hook = []
  chat.discord = []
  chat.botOk = true
})

function setup(opsSlack: boolean, project: Record<string, unknown> = {}) {
  // Its own app per test: the module remembers which app it told today.
  const id = `cccccccc-cccc-4ccc-8ccc-${String(++n).padStart(12, '0')}`
  const db = makeFakeDb(
    {
      projects: [{ id, organization_id: ORG, name: 'Shop' }],
      project_settings: [{ project_id: id, slack_channel_id: 'C0APP', ...project }],
      ops_slack_settings: opsSlack
        ? [{ organization_id: ORG, enabled: true, bot_token_secret_id: 'vault-bot', channel_alerts: 'C0ALR', warn_delivery: 'digest', release_mode: 'daily', digest_hour: 9, timezone: 'UTC', reopen_window_min: 0 }]
        : [],
      ops_events: [],
      ops_mutes: [],
    },
    {
      autoId: true,
      partialUniques: { ops_events: { keys: ['organization_id', 'project_id', 'dedupe_key'], where: (r) => r.dedupe_key != null } },
      rpc: (fn) => (fn === 'vault_get_secret' ? 'xoxb-test-token' : null), // check-no-secrets: ignore-line — fixture
    },
  )
  const posts: Array<Record<string, unknown>> = []
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    posts.push(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify({ ok: true, ts: '1.1' }), { status: 200 })
  }) as unknown as typeof fetch
  /** A fresh copy of the module is another server instance: only the database knows what was told. */
  const refuse = async (day: string, fresh = false) => {
    if (fresh) vi.resetModules()
    const { alarmRefusedReport } = await import('../../supabase/functions/_shared/refused-report-alarm.ts')
    await alarmRefusedReport(db as never, id, 'breadcrumbs:too_big', { fetchImpl, now: () => new Date(`${day}T02:00:00Z`), sleep: async () => {}, adminBaseUrl: 'https://mushi.test' })
  }
  return { id, db, posts, refuse }
}

describe('a refused user report is told', () => {
  it('once a day per app on the alerts channel, at once and not in the digest', async () => {
    const t = setup(true)
    await t.refuse('2026-12-12')
    await t.refuse('2026-12-12')
    await t.refuse('2026-12-12', true)
    expect(t.posts).toHaveLength(1)
    expect(t.posts[0]!.channel).toBe('C0ALR')
    expect(JSON.stringify(t.posts[0])).toContain('A report from a user was refused and is lost')
    expect(JSON.stringify(t.posts[0])).toContain('breadcrumbs:too_big')
    expect(JSON.stringify(t.posts[0])).toContain(`/pipeline?project=${t.id}`)
    // The next day is a new message, not an edit of yesterday's.
    await t.refuse('2026-12-13')
    expect(t.posts).toHaveLength(2)
    expect(chat.slack).toEqual([])
  })

  it('in the chat of the app when the workspace has no alerts channel, once too', async () => {
    const t = setup(false, { discord_webhook_url: 'https://discord.test/x' })
    await t.refuse('2026-12-12')
    await t.refuse('2026-12-12', true)
    expect(t.posts).toEqual([])
    expect(chat.slack).toHaveLength(1)
    expect(chat.slack[0]).toContain('*Shop: A report from a user was refused and is lost*')
    expect(chat.discord).toHaveLength(1)
  })

  it('by the webhook when the bot cannot post', async () => {
    chat.botOk = false
    const t = setup(false, { slack_webhook_url: 'https://hooks.test/x' })
    await t.refuse('2026-12-12')
    expect(chat.hook).toHaveLength(1)
  })

  it('not when a person muted the app', async () => {
    const t = setup(true)
    t.db.table('ops_mutes').push({ organization_id: ORG, project_id: t.id, scope: '', until: '2099-01-01T00:00:00Z' })
    await t.refuse('2026-12-12')
    expect(t.posts).toEqual([])
    expect(chat.slack).toEqual([])
  })
})
