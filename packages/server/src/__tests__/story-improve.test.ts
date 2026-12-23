/**
 * "Improve with AI" on a failed test's Slack card works on that one test, within the project's daily
 * limits. pdca-runner improves what a request names: a story, a project, or all of them.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const PA = 'a0000000-0000-4000-8000-000000000001'
const PB = 'a0000000-0000-4000-8000-000000000002'
const S1 = 'b0000000-0000-4000-8000-000000000001'
const S2 = 'b0000000-0000-4000-8000-000000000002'
const S3 = 'b0000000-0000-4000-8000-000000000003'

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  handler: null as null | ((req: Request) => Promise<Response>),
  model: vi.fn(async (_db: unknown, _projectId: string) => ({ result: { improved_script: 'test()', change_summary: 'x', confidence: 0.9 } })),
  limit: vi.fn(async (): Promise<{ allowed: boolean; retryAfterSec?: number; unavailable?: boolean }> => ({ allowed: true })),
}))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => mocks.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (h: unknown) => h, reportError: vi.fn(), reportMessage: vi.fn(), tagLangfuseTrace: () => {} }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({ withAnthropicOrOpenAi: mocks.model }))
vi.mock('../../supabase/functions/_shared/observability.ts', () => ({ createTrace: () => ({ id: 't', span: () => ({ end: () => {} }), end: async () => {} }) }))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', () => ({ claimTenantRateLimitStrict: mocks.limit }))

vi.stubGlobal('Deno', { env: { get: () => '' }, serve: (h: typeof mocks.handler) => { mocks.handler = h } })
await import('../../supabase/functions/pdca-runner/index.ts')
const { improveScope } = await import('../../supabase/functions/_shared/story-improve.ts')
const { improveStoryFromSlack } = await import('../../supabase/functions/_shared/slack-improve-story.ts')

const story = (id: string, project: string, more: Row = {}): Row => ({ id, project_id: project, name: `Story ${id.slice(-1)}`, prompt: 'p', script: 'test()', automation_mode: 'review', pdca_iteration: 0, origin_story_node_id: null, parent_story_id: null, source: 'test_gen_from_story', updated_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z', ...more })
const failure = (id: string): Row => ({ story_id: id, status: 'failed', error_message: 'no button', summary: null, assertion_failures: null, started_at: new Date().toISOString() })

let db: FakeDb
function seed(stories: Row[], more: Record<string, Row[]> = {}) {
  db = makeFakeDb({ qa_stories: stories, qa_story_runs: stories.map((s) => failure(String(s.id))), project_settings: [], ...more })
  mocks.db = db
}
async function run(body: unknown) {
  const res = await mocks.handler!(new Request('https://api.test/pdca-runner', { method: 'POST', body: JSON.stringify(body) }))
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}
const improvedParents = () => db.table('qa_stories').filter((s) => s.source === 'pdca').map((s) => s.parent_story_id).sort()

beforeEach(() => {
  mocks.model.mockClear()
  mocks.limit.mockReset().mockResolvedValue({ allowed: true })
  seed([story(S1, PA), story(S2, PA), story(S3, PB)])
})

describe('pdca-runner: which tests a run improves', () => {
  it('improves exactly the story it is given', async () => {
    const { json } = await run({ mode: 'qa_story_improve', story_id: S1, project_id: PA })
    expect(json).toMatchObject({ ok: true, improved: 1, approval: 'pending_review' })
    expect(improvedParents()).toEqual([S1])
    expect(mocks.model.mock.calls.map((c) => c[1])).toEqual([PA])
  })

  it('a story id alone is enough, and one of another project is not found', async () => {
    expect((await run({ mode: 'qa_story_improve', story_id: S3 })).json.improved).toBe(1)
    expect(improvedParents()).toEqual([S3])
    expect((await run({ mode: 'qa_story_improve', story_id: S1, project_id: PB })).json).toMatchObject({ improved: 0, reason: 'not_eligible' })
    expect(improvedParents()).toEqual([S3])
  })

  it('a project keeps to its own stories', async () => {
    expect((await run({ mode: 'qa_story_improve', project_id: PA })).json.improved).toBe(2)
    expect(improvedParents()).toEqual([S1, S2])
  })

  it.each([
    ['nothing', {}],
    ['a story id that is no id', { story_id: '' }],
    ['a story id that is no id, with the flag for all', { story_id: 7, all_projects: true }],
    ['the flag as text', { all_projects: 'true' }],
  ])('refuses a request that names %s', async (_what, body) => {
    expect((await run({ mode: 'qa_story_improve', ...body })).status).toBe(400)
    expect(mocks.model).not.toHaveBeenCalled()
  })

  it('works on every project only when told so, as the schedule does', async () => {
    expect((await run({ mode: 'qa_story_improve', all_projects: true })).json.improved).toBe(3)
    const dir = resolve(__dirname, '../../supabase/migrations')
    const last = readdirSync(dir).sort().map((f) => readFileSync(resolve(dir, f), 'utf8')).filter((sql) => /cron\.schedule\(\s*'pdca-qa-story-improve'/.test(sql)).at(-1)!
    const body = JSON.parse(last.match(/'pdca-runner', '(\{[^']+\})'::jsonb/)![1]!)
    expect(improveScope(body)).toEqual({ storyId: null, projectId: null, all: true })
  })

  it('says why one story was left as it is', async () => {
    await run({ mode: 'qa_story_improve', story_id: S1 })
    expect((await run({ mode: 'qa_story_improve', story_id: S1 })).json).toMatchObject({ improved: 0, reason: 'already_improved' })
    db.table('qa_story_runs').length = 0
    expect((await run({ mode: 'qa_story_improve', story_id: S2 })).json).toMatchObject({ improved: 0, reason: 'no_recent_failure' })
  })

  it('counts an AI call that failed', async () => {
    mocks.model.mockRejectedValueOnce(new Error('no key'))
    expect((await run({ mode: 'qa_story_improve', story_id: S1 })).json).toMatchObject({ improved: 0, failed: 1, reason: null })
  })
})

describe('the Slack button', () => {
  const env = { supabaseUrl: 'https://api.test', serviceKey: 'k' }
  const click = (id = S1) => improveStoryFromSlack(db as never, id, env)
  /** The runner behind the button is the real one. */
  const sent: unknown[] = []
  beforeEach(() => {
    sent.length = 0
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)))
      return mocks.handler!(new Request('https://api.test/pdca-runner', init))
    })
  })

  it('improves the test on the card and nothing else', async () => {
    expect(await click()).toContain('Pending review')
    expect(sent).toEqual([{ mode: 'qa_story_improve', story_id: S1, project_id: PA }])
    expect(improvedParents()).toEqual([S1])
  })

  it('counts against the same daily limit as every other way to start it', async () => {
    await click()
    expect(mocks.limit).toHaveBeenCalledWith(expect.anything(), `project:${PA}:pdca_improve`, 6, 86_400)
  })

  it('starts nothing over a limit, or when a limit cannot be read', async () => {
    mocks.limit.mockResolvedValueOnce({ allowed: false, retryAfterSec: 60 })
    expect(await click()).toContain('6 times in a day')
    mocks.limit.mockResolvedValueOnce({ allowed: false, unavailable: true })
    expect(await click()).toContain('Could not check the daily limit')
    seed([story(S1, PA), story(S2, PA, { created_at: new Date().toISOString() })], { project_settings: [{ project_id: PA, tdd_max_gens_per_day: 1 }] })
    expect(await click()).toContain('Daily limit for generated tests reached (1/1)')
    expect(sent).toEqual([])
  })

  it('never says a new version is there when it is not', async () => {
    db.table('qa_story_runs').length = 0
    expect(await click()).toContain('no failed run in the last 24 hours')
    expect(await click('b0000000-0000-4000-8000-00000000000f')).toContain('nothing was started')
    seed([story(S1, PA)])
    mocks.model.mockRejectedValueOnce(new Error('no key'))
    expect(await click()).toContain('could not improve')
  })
})

describe('pdca-runner: the page a run starts from', () => {
  const RUN = 'c0000000-0000-4000-8000-000000000001'
  const start = async (target_url: string, answer: (url: string) => Response) => {
    const asked: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => { asked.push(String(url)); return answer(String(url)) }))
    seed([], { pdca_runs: [{ id: RUN, project_id: PA, status: 'queued', target_url, goal: 'g', iterations_target: 0, target_score: 0.7 }] })
    expect((await run({ run_id: RUN })).status).toBe(200)
    return asked
  }

  it('is read when its address is public', async () => {
    expect(await start('https://a.test/page', () => new Response('<p>hello</p>'))).toEqual(['https://a.test/page'])
  })

  it('is not asked for at any other address, also not after a redirect', async () => {
    expect(await start('http://a.test/page', () => new Response(''))).toEqual([])
    expect(await start('https://a.test/page', () => new Response(null, { status: 302, headers: { location: 'https://localhost/other' } }))).toEqual(['https://a.test/page'])
  })
})
