/**
 * FILE: packages/server/src/__tests__/qa-story-recovered.test.ts
 * PURPOSE: On the scheduled path only a pass says "recovered". Until 2027-01-01 a timeout, or a
 *          skipped run of a `local` story, right after a failure also cleared the failure count and
 *          told Slack and the plugins that the story was fine again.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const sent = vi.hoisted(() => ({ slack: [] as string[], plugins: [] as string[], db: null as unknown }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => sent.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_name: string, handler: unknown) => handler }))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ startCronRun: async () => ({ finish: async () => {}, fail: async () => {} }) }))
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({ resolveLlmKey: async () => null }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({
  dispatchPluginEventDetached: async (_db: unknown, _pid: string, event: string) => void sent.plugins.push(event),
}))
vi.mock('../../supabase/functions/_shared/slack.ts', () => ({
  sendBotMessage: async (m: { text: string }) => (sent.slack.push(m.text), { ok: true, ts: 'new-thread' }),
  sendSlackText: async () => {},
  sendDiscordNotification: async () => {},
  buildQaStoryRunBlocks: () => [],
}))

type Row = Record<string, unknown>

const FAILING: Row = {
  id: 'story-1', project_id: 'proj-1', name: 'Pricing page', prompt: null, script: '{"directFetch":true,"assertContains":["Pricing"]}',
  browser_provider: 'firecrawl_actions', schedule_cron: '* * * * *', enabled: true, approval_status: 'approved', byok_provider: null,
  target_url: 'https://example.com/pricing', last_run_status: 'failed', consecutive_failures: 1, slack_failure_ts: 'thread-1',
  last_notified_at: new Date().toISOString(),
}

/** One story in memory: an update to it is what the next run reads. */
function dbWith(story: Row) {
  const from = (table: string) => {
    let insert = false
    const rows = () => (table === 'qa_stories' ? [story] : [])
    const one = () => {
      if (table === 'qa_story_runs') return insert ? { id: 'run-1' } : null
      if (table === 'project_settings') return { slack_channel_id: 'C1' }
      return table === 'projects' ? { name: 'Shop' } : null
    }
    const chain: Record<string, unknown> = {
      single: async () => ({ data: one(), error: null }),
      maybeSingle: async () => ({ data: one(), error: null }),
      insert: () => ((insert = true), chain),
      update: (values: Row) => (table === 'qa_stories' && Object.assign(story, values), chain),
      then: (done: (v: unknown) => unknown) => done({ data: rows(), error: null }),
    }
    for (const filter of ['select', 'eq', 'neq', 'in', 'is', 'lt', 'gte', 'order', 'limit']) chain[filter] = () => chain
    return chain
  }
  return { from }
}

describe('a scheduled run after a failure', () => {
  let handler: (req: Request) => Promise<Response>

  beforeAll(async () => {
    vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: (h: typeof handler) => (handler = h) })
    await import('../../supabase/functions/qa-story-runner/index.ts')
  })
  afterAll(() => vi.unstubAllGlobals())
  beforeEach(() => {
    sent.slack = []
    sent.plugins = []
  })

  const tick = async () => expect((await handler(new Request('https://x.test/', { method: 'POST' }))).status).toBe(200)
  const pageTimesOut = () => vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('aborted', 'AbortError') }))
  const pageSays = (html: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(html, { status: 200 })))

  it('says nothing and keeps the count on a timeout; the next failure is the same one, and the next pass is the recovery', async () => {
    const story = { ...FAILING }
    sent.db = dbWith(story)
    pageTimesOut()
    await tick()
    expect(story).toMatchObject({ last_run_status: 'timeout', consecutive_failures: 1, slack_failure_ts: 'thread-1' })
    expect(sent).toMatchObject({ slack: [], plugins: [] })

    // Still broken: counted on, and no second "new failure" message.
    pageSays('<h1>Oops</h1>')
    await tick()
    expect(story).toMatchObject({ last_run_status: 'failed', consecutive_failures: 2, slack_failure_ts: 'thread-1' })
    expect(sent).toMatchObject({ slack: [], plugins: ['qa_story.failed'] })

    pageTimesOut()
    await tick()
    pageSays('<h1>Pricing</h1>')
    await tick()
    expect(story).toMatchObject({ last_run_status: 'passed', consecutive_failures: 0, slack_failure_ts: null })
    expect(sent.slack).toEqual([expect.stringContaining('recovered after 2 consecutive failure(s)')])
    expect(sent.plugins).toEqual(['qa_story.failed', 'qa_story.recovered'])
  })

  it('says nothing and keeps the count when the story only runs on a computer', async () => {
    const story: Row = { ...FAILING, browser_provider: 'local' }
    sent.db = dbWith(story)
    await tick()
    expect(story).toMatchObject({ last_run_status: 'skipped', consecutive_failures: 1, slack_failure_ts: 'thread-1' })
    expect(sent).toMatchObject({ slack: [], plugins: [] })
  })

  it('leaves a healthy story alone on a timeout', async () => {
    const story: Row = { ...FAILING, last_run_status: 'passed', consecutive_failures: 0, slack_failure_ts: null }
    sent.db = dbWith(story)
    pageTimesOut()
    await tick()
    expect(story).toMatchObject({ last_run_status: 'timeout', consecutive_failures: 0 })
    expect(sent).toMatchObject({ slack: [], plugins: [] })
  })
})
