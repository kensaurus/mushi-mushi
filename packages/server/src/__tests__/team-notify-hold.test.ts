/**
 * A report on hold is described nowhere outside the console, also after triage:
 * not when a person starts its fix, the pull request opens, the fix fails or
 * merges, and not when its reporter writes back.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase'

const out = vi.hoisted(() => ({
  slack: vi.fn(async () => ({ ok: true })),
  slackHook: vi.fn(async () => undefined),
  discord: vi.fn(async () => undefined),
  teams: vi.fn(async () => undefined),
  voice: vi.fn(async () => undefined),
  plugin: vi.fn(async () => undefined),
}))
const push = vi.hoisted(() => vi.fn(async () => ({ sent: 1, failed: 0 })))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/slack.ts', () => ({ sendBotMessage: out.slack, sendSlackText: out.slackHook }))
vi.mock('../../supabase/functions/_shared/discord.ts', () => ({ sendDiscordNotification: out.discord }))
vi.mock('../../supabase/functions/_shared/teams.ts', () => ({ sendTeamsNotification: out.teams }))
vi.mock('../../supabase/functions/_shared/voice-return.ts', () => ({ notifyVoiceSessionsForReport: out.voice }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: out.plugin }))
vi.mock('../../supabase/functions/_shared/web-push.ts', () => ({ sendWebPushToUser: push }))
vi.mock('../../supabase/functions/_shared/report-transition.ts', () => ({ runStatusTransitionSideEffects: vi.fn() }))

type Notify = typeof import('../../supabase/functions/_shared/team-notify.ts')
let notify: Notify
let reply: typeof import('../../supabase/functions/_shared/reporter-reply-signals.ts')
beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: () => undefined } })
  notify = await import('../../supabase/functions/_shared/team-notify.ts')
  reply = await import('../../supabase/functions/_shared/reporter-reply-signals.ts')
})
beforeEach(() => {
  for (const fn of [...Object.values(out), push]) fn.mockClear()
})

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const db = (until: string | null) =>
  makeFakeDb({
    project_settings: [{ project_id: 'p', slack_channel_id: 'C1', discord_webhook_url: 'https://d.test', teams_webhook_url: 'https://t.test' }],
    reports: [{ id: 'r', project_id: 'p', summary: 'The finding itself', status: 'classified', custom_metadata: until ? { security_check: { later: { until, reason: 'x' } } } : {} }],
    projects: [{ id: 'p', name: 'Acme', owner_id: 'owner' }],
    project_members: [],
  })
const sent = () => Object.values(out).reduce((n, fn) => n + fn.mock.calls.length, 0)

const EVENTS = ['fix_dispatched', 'fix_pr_opened', 'fix_failed', 'fix_merged'] as const

describe('fix notices', () => {
  it.each(EVENTS)('%s: nothing is sent while the report is on hold', async (event) => {
    await notify.notifyTeamFixEvent(db(day(5)) as never, 'p', 'r', event, { prUrl: 'https://github.com/a/b/pull/1', error: 'the finding' })
    expect(sent()).toBe(0)
  })

  it.each(EVENTS)('%s: sent as before without a hold, and once it is over', async (event) => {
    for (const until of [null, day(-1)]) {
      out.slack.mockClear()
      await notify.notifyTeamFixEvent(db(until) as never, 'p', 'r', event)
      expect(out.slack).toHaveBeenCalledTimes(1)
    }
    expect(out.discord).toHaveBeenCalledTimes(2)
    expect(out.teams).toHaveBeenCalledTimes(2)
  })

  it('a hold that cannot be read counts as one', async () => {
    const broken = db(null)
    const from = broken.from.bind(broken)
    ;(broken as unknown as { from: unknown }).from = (table: string) =>
      table === 'reports' ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }) }) } : from(table)
    await notify.notifyTeamFixEvent(broken as never, 'p', 'r', 'fix_merged')
    expect(sent()).toBe(0)
  })
})

describe('a reporter\'s reply', () => {
  const answer = (until: string | null) => reply.announceReporterReply(db(until) as never, { projectId: 'p', reportId: 'r', commentId: 1, body: 'It still happens' })

  it('on hold: no channel and no webhook, but the app\'s own people get their push', async () => {
    await answer(day(5))
    expect(sent()).toBe(0)
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('without a hold: channel, webhook and push as before', async () => {
    await answer(null)
    expect(out.slack).toHaveBeenCalledTimes(1)
    expect(out.plugin).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledTimes(1)
  })
})
