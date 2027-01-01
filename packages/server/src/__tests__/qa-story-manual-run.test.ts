/**
 * FILE: packages/server/src/__tests__/qa-story-manual-run.test.ts
 * PURPOSE: A manual QA run (POST /qa-stories/:sid/run) runs the story the same way a scheduled run
 *          does and writes the same run row. Until 2026-12-14 the two paths were copies that had
 *          drifted: a manual run never wrote the provider, and a manual run that hit a Firecrawl
 *          account with no credits reset the story's failure count to 0 and cleared its Slack
 *          thread, which the scheduled path deliberately leaves alone.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/byok.ts', () => ({
  resolveLlmKey: vi.fn(async () => ({ key: 'fc-test-key' })),
}))

type Write = { table: string; op: 'update' | 'insert'; values: Record<string, unknown> }

/** A db that answers reads from `tables` and records every update and insert. */
function fakeDb(tables: Record<string, unknown>) {
  const writes: Write[] = []
  const from = (table: string) => {
    let pending: Write | null = null
    const answer = () => (pending ? { data: null, error: null } : { data: tables[table] ?? null, error: null })
    const listAnswer = () => {
      const v = tables[table]
      return { data: Array.isArray(v) ? v : [], error: null }
    }
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: () => chain,
      neq: () => chain,
      order: () => chain,
      limit: async () => listAnswer(),
      single: async () => answer(),
      maybeSingle: async () => answer(),
      update: (values: Record<string, unknown>) => {
        pending = { table, op: 'update', values }
        writes.push(pending)
        return chain
      },
      insert: (values: Record<string, unknown>) => {
        pending = { table, op: 'insert', values }
        writes.push(pending)
        return chain
      },
      then: (resolve: (v: unknown) => unknown) => resolve(answer()),
    }
    return chain
  }
  return { db: { from } as never, writes }
}

const STORY = {
  id: 'story-1',
  project_id: 'proj-1',
  name: 'Pricing page',
  prompt: null,
  script: null,
  script_lang: 'json',
  browser_provider: 'firecrawl_actions',
  schedule_cron: '0 * * * *',
  enabled: true,
  approval_status: 'approved',
  capture_video: false,
  byok_provider: null,
  target_url: 'https://example.com/pricing',
  last_run_status: 'failed',
  consecutive_failures: 4,
  slack_failure_ts: '1700000000.000100',
  last_notified_at: null,
}

describe('qa-story-runner manual run', () => {
  let executeManualRun: typeof import('../../supabase/functions/qa-story-runner/index.ts').executeManualRun

  beforeAll(async () => {
    vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: () => {} })
    ;({ executeManualRun } = await import('../../supabase/functions/qa-story-runner/index.ts'))
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: () => {} })
  })

  function firecrawlAnswers(status: number, body: unknown) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })))
  }

  it('leaves the failure count and Slack thread alone when Firecrawl has no credits', async () => {
    firecrawlAnswers(402, { success: false, error: 'Insufficient credits' })
    const { db, writes } = fakeDb({ qa_stories: STORY, projects: null })

    const res = await executeManualRun(db, 'story-1', 'run-1')

    expect(res.status).toBe(200)
    const runRow = writes.filter((w) => w.table === 'qa_story_runs' && w.op === 'update').at(-1)
    expect(runRow?.values).toMatchObject({ status: 'skipped', error_message: 'firecrawl_no_credits', provider: 'firecrawl_actions' })
    // No story-state write at all: the count stays 4, the thread stays, last_run_status stays 'failed'.
    expect(writes.filter((w) => w.table === 'qa_stories')).toEqual([])
  })

  it('leaves the story alone when Firecrawl refuses the key (a skip, not an error)', async () => {
    firecrawlAnswers(401, { success: false, error: 'Unauthorized' })
    const { db, writes } = fakeDb({ qa_stories: STORY, projects: null })

    await executeManualRun(db, 'story-1', 'run-5')

    const runRow = writes.filter((w) => w.table === 'qa_story_runs' && w.op === 'update').at(-1)
    expect(runRow?.values).toMatchObject({ status: 'skipped', error_message: 'firecrawl_auth_rejected', provider: 'firecrawl_actions' })
    expect(writes.filter((w) => w.table === 'qa_stories')).toEqual([])
  })

  it('writes the provider on the run row and counts a failure like the scheduled path', async () => {
    firecrawlAnswers(500, { success: false, error: 'boom' })
    const { db, writes } = fakeDb({ qa_stories: STORY, projects: null })

    await executeManualRun(db, 'story-1', 'run-2')

    const runRow = writes.filter((w) => w.table === 'qa_story_runs' && w.op === 'update').at(-1)
    expect(runRow?.values).toMatchObject({ status: 'error', provider: 'firecrawl_actions' })
    const state = writes.filter((w) => w.table === 'qa_stories').at(-1)
    expect(state?.values).toMatchObject({ last_run_status: 'error', consecutive_failures: 5 })
    expect(state?.values).not.toHaveProperty('slack_failure_ts')
  })

  it('resets the failure count and clears the Slack thread when the story passes', async () => {
    firecrawlAnswers(200, { success: true, data: { markdown: '# Pricing', screenshot: null } })
    const { db, writes } = fakeDb({ qa_stories: STORY, projects: null })

    await executeManualRun(db, 'story-1', 'run-3')

    const state = writes.filter((w) => w.table === 'qa_stories').at(-1)
    expect(state?.values).toMatchObject({ last_run_status: 'passed', consecutive_failures: 0, slack_failure_ts: null })
  })

  it('keeps the failure count and the Slack thread when the run only timed out or was skipped', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('aborted', 'AbortError') }))
    const slow = fakeDb({ qa_stories: { ...STORY, script: '{"directFetch":true,"assertContains":["Pricing"]}' }, projects: null })
    await executeManualRun(slow.db, 'story-1', 'run-7')
    expect(slow.writes.filter((w) => w.table === 'qa_stories').map((w) => w.values)).toEqual([{ last_run_status: 'timeout', consecutive_failures: 4 }])

    const local = fakeDb({ qa_stories: { ...STORY, browser_provider: 'local' }, projects: null })
    await executeManualRun(local.db, 'story-1', 'run-8')
    expect(local.writes.filter((w) => w.table === 'qa_stories').map((w) => w.values)).toEqual([{ last_run_status: 'skipped', consecutive_failures: 4 }])
  })

  it('says a test without a key did not run, and leaves its failure count alone', async () => {
    const byok = await import('../../supabase/functions/_shared/byok.ts')
    vi.mocked(byok.resolveLlmKey).mockResolvedValueOnce(null as never)
    const { db, writes } = fakeDb({ qa_stories: STORY, projects: null })

    await executeManualRun(db, 'story-1', 'run-4')

    const runRow = writes.filter((w) => w.table === 'qa_story_runs' && w.op === 'update').at(-1)
    expect(runRow?.values).toMatchObject({ status: 'skipped', error_message: 'firecrawl_key_missing' })
    expect(String(runRow?.values.summary)).toContain('Settings, AI keys')
    expect(writes.filter((w) => w.table === 'qa_stories')).toEqual([])
  })

  it("reads the page without a key on an operator's own app, and not where a click is needed", async () => {
    const owner = '00000000-0000-4000-8000-0000000000aa'
    vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? owner : undefined) }, serve: () => {} })
    const asked: string[] = []
    let page = new Response('<h1>Pricing</h1>', { status: 200 })
    let reader = new Response('# Pricing', { status: 200 })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (asked.push(String(url)), (String(url).startsWith('https://r.jina.ai/') ? reader : page).clone())))
    const byok = await import('../../supabase/functions/_shared/byok.ts')
    const run = async (script: string) => {
      vi.mocked(byok.resolveLlmKey).mockResolvedValueOnce(null as never)
      const { db, writes } = fakeDb({ qa_stories: { ...STORY, script }, projects: { owner_id: owner } })
      await executeManualRun(db, 'story-1', 'run-6')
      return writes.filter((w) => w.table === 'qa_story_runs' && w.op === 'update').at(-1)?.values
    }
    expect(await run('{"assertContains":["Pricing"]}')).toMatchObject({ status: 'passed', error_message: null })
    // The text is in the HTML: no other service is asked.
    expect(asked).toEqual(['https://example.com/pricing'])
    expect(await run('{"actions":[{"type":"click","selector":"#go"}],"assertContains":["Pricing"]}')).toMatchObject({ status: 'skipped', error_message: 'firecrawl_key_missing' })
    expect(asked).toHaveLength(1)

    // The page draws its text in the browser: the reader decides.
    page = new Response('<div id="root"></div>', { status: 200 })
    expect(await run('{"assertContains":["Pricing"]}')).toMatchObject({ status: 'passed', error_message: null })
    expect(asked.slice(1)).toEqual(['https://example.com/pricing', 'https://r.jina.ai/https://example.com/pricing'])

    // The reader refuses us: no verdict on a page that answers, but a page that is down is an error.
    reader = new Response('{"code":401}', { status: 401 })
    const refused = await run('{"assertContains":["Pricing"]}')
    expect(refused).toMatchObject({ status: 'skipped', error_message: 'page_reader_unavailable' })
    expect(String(refused?.summary)).toContain('JINA_API_KEY')
    page = new Response('Not found', { status: 404 })
    expect(await run('{"assertContains":["Pricing"]}')).toMatchObject({ status: 'error' })
  })
})
