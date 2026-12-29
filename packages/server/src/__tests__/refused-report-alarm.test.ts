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

import { alarmRefusedReports } from '../../supabase/functions/_shared/refused-report-alarm.ts'

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
let n = 0

beforeEach(() => {
  chat.slack = []
  chat.hook = []
  chat.discord = []
  chat.botOk = true
})

function setup(opsSlack: boolean, project: Record<string, unknown> = {}) {
  const id = `cccccccc-cccc-4ccc-8ccc-${String(++n).padStart(12, '0')}`
  const db = makeFakeDb(
    {
      projects: [{ id, organization_id: ORG, name: 'Shop' }],
      project_settings: [{ project_id: id, slack_channel_id: 'C0APP', ...project }],
      ops_slack_settings: opsSlack
        ? [{ organization_id: ORG, enabled: true, bot_token_secret_id: 'vault-bot', channel_alerts: 'C0ALR', warn_delivery: 'digest', release_mode: 'daily', digest_hour: 9, timezone: 'UTC', reopen_window_min: 0 }]
        : [],
      report_ingest_rejections: [],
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
  const sweep = (at: string) => alarmRefusedReports(db as never, new Date(at), { fetchImpl, now: () => new Date(at), sleep: async () => {}, adminBaseUrl: 'https://mushi.test' })
  const count = (day: string, over: Record<string, unknown> = {}) =>
    db.table('report_ingest_rejections').push({ project_id: id, day, stage: 'submission', reason: 'breadcrumbs:too_big', sdk_package: '@mushi-mushi/react-native', count: 1, last_at: `${day}T02:00:00Z`, ...over })
  /** One refusal, and the sweep after it. */
  const refuse = async (day: string, over: Record<string, unknown> = {}) => {
    count(day, over)
    return sweep(`${day}T02:04:00Z`)
  }
  return { id, db, posts, refuse, sweep, count }
}

describe('a refused user report is told', () => {
  it('once a day per app on the alerts channel, at once and not in the digest', async () => {
    const t = setup(true)
    expect(await t.refuse('2026-12-12')).toBe(1)
    expect(await t.refuse('2026-12-12', { reason: 'category:invalid_type' })).toBe(0)
    expect(await t.sweep('2026-12-12T02:09:00Z')).toBe(0)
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
    await t.sweep('2026-12-12T02:09:00Z')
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

  it('not when a developer tries the API without an SDK', async () => {
    const t = setup(true)
    expect(await t.refuse('2026-12-12', { sdk_package: '' })).toBe(0)
    expect(t.posts).toEqual([])
  })

  it('with the reason that refused most, after midnight too, and not for an old one', async () => {
    const t = setup(true)
    t.count('2026-12-10')
    t.count('2026-12-12', { last_at: '2026-12-12T23:58:00Z', reason: 'category:invalid_type' })
    t.count('2026-12-12', { last_at: '2026-12-12T20:00:00Z', count: 4 })
    expect(await t.sweep('2026-12-13T00:04:00Z')).toBe(1)
    expect(JSON.stringify(t.posts)).toContain('breadcrumbs:too_big')
  })
})
