/**
 * FILE: packages/server/src/__tests__/qa-story-browser-pages.test.ts
 * PURPOSE: The daily browser job (e2e-realworld.yml, `robot-pages`) brings the text of pages only a
 *          browser can read. These tests call the real handler of qa-story-runner with a really
 *          signed token: who gets in, which stories it may touch, and that it decides nothing itself.
 */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const sent = vi.hoisted(() => ({ slack: [] as string[], plugins: [] as string[], db: null as unknown }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => sent.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  requireServiceRoleAuth: (req: Request) => (req.headers.get('Authorization') === 'Bearer service' ? null : new Response(null, { status: 401 })),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_name: string, handler: unknown) => handler }))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ startCronRun: async () => ({ finish: async () => {}, fail: async () => {} }) }))
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({ resolveLlmKey: async () => null }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({
  dispatchPluginEventDetached: async (_db: unknown, _pid: string, event: string) => void sent.plugins.push(event),
}))
vi.mock('../../supabase/functions/_shared/slack.ts', () => ({
  sendBotMessage: async (m: { text: string }) => (sent.slack.push(m.text), { ok: true, ts: 'thread-1' }),
  sendSlackText: async () => {},
  sendDiscordNotification: async () => {},
  buildQaStoryRunBlocks: () => [],
}))

import { GITHUB_OIDC_ISSUER, GITHUB_OIDC_JWKS_URL, ROBOT_PAGES_OIDC_POLICY, SDK_CATALOG_OIDC_POLICY } from '../../supabase/functions/_shared/github-oidc.ts'

type Row = Record<string, unknown>
const OPERATOR = '00000000-0000-4000-8000-0000000000aa'
const STORY_ID = '11111111-1111-4111-8111-111111111111'
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()

const story = (over: Row = {}): Row => ({
  id: STORY_ID, project_id: 'ours', name: 'Advice page', prompt: null, script: '{"assertContains":["Ask for advice"]}',
  browser_provider: 'firecrawl_actions', schedule_cron: '0 3 * * *', enabled: true, approval_status: 'approved', byok_provider: null,
  target_url: 'https://example.com/advise', last_run_status: 'passed', consecutive_failures: 0, slack_failure_ts: null, last_notified_at: null, ...over,
})
const unread = (over: Row = {}): Row => ({ id: 'run-0', story_id: STORY_ID, status: 'skipped', error_message: 'page_reader_unavailable', latency_ms: 800, created_at: ago(3), ...over })

/** The few tables the entry touches, with filters that really filter. */
function useDb(stories: Row[], runs: Row[]) {
  const tables: Record<string, Row[]> = {
    qa_stories: stories,
    qa_story_runs: runs,
    projects: [{ id: 'ours', owner_id: OPERATOR, name: 'Ours' }, { id: 'tenant', owner_id: 'somebody', name: 'Theirs' }],
    project_settings: [{ project_id: 'ours', slack_channel_id: 'C1' }, { project_id: 'tenant', slack_channel_id: 'C2' }],
  }
  const from = (table: string) => {
    const tests: Array<(r: Row) => boolean> = []
    let change: Row | null = null
    let newestFirst = false
    let most = Infinity
    const hits = () => {
      const rows = tables[table].filter((r) => tests.every((t) => t(r)))
      if (newestFirst) rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      rows.splice(most)
      if (change) for (const r of rows) Object.assign(r, change)
      return rows
    }
    const chain: Record<string, unknown> = {
      select: () => chain,
      order: (k: string, o: { ascending: boolean }) => ((newestFirst = k === 'created_at' && !o.ascending), chain),
      limit: (n: number) => ((most = n), chain),
      not: (k: string, _is: string, v: unknown) => (tests.push((r) => (r[k] ?? null) !== v), chain),
      eq: (k: string, v: unknown) => (tests.push((r) => r[k] === v), chain),
      gte: (k: string, v: string) => (tests.push((r) => String(r[k]) >= v), chain),
      update: (values: Row) => ((change = values), chain),
      insert: (values: Row) => {
        const row = { id: `run-${tables[table].length}`, created_at: new Date().toISOString(), ...values }
        tables[table].push(row)
        tests.push((r) => r === row)
        return chain
      },
      single: async () => ({ data: hits()[0] ?? null, error: null }),
      maybeSingle: async () => ({ data: hits()[0] ?? null, error: null }),
      then: (done: (v: unknown) => unknown) => done({ data: hits(), error: null }),
    }
    return chain
  }
  sent.db = { from }
  return { stories, runs }
}

describe('the daily browser job', () => {
  let handler: (req: Request) => Promise<Response>
  let key: CryptoKey
  const b64u = (b: Uint8Array | string) => Buffer.from(b as never).toString('base64url')

  async function token(claims: Row = {}) {
    const now = Math.floor(Date.now() / 1000)
    const input = `${b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' }))}.${b64u(JSON.stringify({
      iss: GITHUB_OIDC_ISSUER, aud: ROBOT_PAGES_OIDC_POLICY.audience, repository_id: ROBOT_PAGES_OIDC_POLICY.repositoryId,
      repository_owner_id: ROBOT_PAGES_OIDC_POLICY.repositoryOwnerId, workflow_ref: ROBOT_PAGES_OIDC_POLICY.workflowRef,
      event_name: 'schedule', iat: now - 5, exp: now + 300, ...claims,
    }))}`
    return `${input}.${b64u(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input))))}`
  }
  const call = async (method: string, body?: unknown, claims?: Row) =>
    handler(new Request('https://x.test/qa-story-runner', {
      method,
      headers: { Authorization: `Bearer ${await token(claims)}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }))
  const bring = async (text: string) => (await (await call('POST', { story_id: STORY_ID, text })).json()).data

  beforeAll(async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
    key = pair.privateKey
    const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' }
    vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? OPERATOR : undefined) }, serve: (h: typeof handler) => (handler = h) })
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
      if (String(url) === GITHUB_OIDC_JWKS_URL) return Response.json({ keys: [jwk] })
      throw new Error('this entry opens no page')
    }))
    await import('../../supabase/functions/qa-story-runner/index.ts')
  })
  afterAll(() => vi.unstubAllGlobals())
  beforeEach(() => {
    sent.slack = []
    sent.plugins = []
  })

  it('lets in only our daily workflow on master', async () => {
    useDb([story()], [unread()])
    for (const event_name of ['schedule', 'workflow_dispatch']) expect((await call('GET', undefined, { event_name })).status).toBe(200)
    for (const wrong of [
      { aud: SDK_CATALOG_OIDC_POLICY.audience, workflow_ref: SDK_CATALOG_OIDC_POLICY.workflowRef, event_name: 'push' },
      { workflow_ref: ROBOT_PAGES_OIDC_POLICY.workflowRef.replace('refs/heads/master', 'refs/heads/other') },
      { workflow_ref: ROBOT_PAGES_OIDC_POLICY.workflowRef.replace('e2e-realworld', 'ci') },
      { event_name: 'pull_request' },
      { event_name: 'push' },
      { repository_id: '1' },
    ]) expect((await call('GET', undefined, wrong)).status, JSON.stringify(wrong)).toBe(401)
    expect((await handler(new Request('https://x.test/', { method: 'GET' }))).status).toBe(401)
  })

  it('starts no scheduled and no manual run for it', async () => {
    const { runs } = useDb([story({ schedule_cron: '* * * * *' })], [unread()])
    expect((await call('POST', { trigger: 'manual', story_id: STORY_ID, run_id: STORY_ID })).status).toBe(400)
    expect((await call('POST', {})).status).toBe(400)
    expect((await call('PUT', {})).status).toBe(405)
    expect(runs).toHaveLength(1)
  })

  it('names the address of a page the schedule could not read, and not the words it looks for', async () => {
    useDb([story()], [unread()])
    const answer = await (await call('GET')).json()
    expect(answer.data.pages).toEqual([{ story_id: STORY_ID, url: expect.stringMatching(/^https:\/\/example\.com\/advise\?mushi_monitor=qa/) }])
    expect(JSON.stringify(answer)).not.toContain('Ask for advice')
  })

  it.each([
    ['switched off', { enabled: false }, {}],
    ['not approved', { approval_status: 'pending_review' }, {}],
    ["another team's", { project_id: 'tenant' }, {}],
    ['one that has to click', { script: '{"actions":[{"type":"click","selector":"#go"}],"assertContains":["Ask for advice"]}' }, {}],
    ['one that runs on a computer', { browser_provider: 'local' }, {}],
    ['not on https', { target_url: 'http://example.com/advise' }, {}],
    ['on a private address', { target_url: 'https://10.0.0.5/advise' }, {}],
    ['one the schedule can read', {}, { status: 'passed', error_message: null }],
    ['one that last waited a week ago', {}, { created_at: ago(24 * 7) }],
  ])('has no business with a story that is %s', async (_what, changed, run) => {
    const { runs } = useDb([story(changed)], [unread(run)])
    expect((await (await call('GET')).json()).data.pages).toEqual([])
    expect(await bring('Ask for advice')).toEqual({ stored: false })
    expect(runs).toHaveLength(1)
  })

  it('leaves a page alone that the schedule has read since, and comes back to one it still cannot read', async () => {
    const since = unread({ id: 'run-1', status: 'passed', error_message: null, created_at: ago(1) })
    useDb([story()], [unread(), since])
    expect((await (await call('GET')).json()).data.pages).toEqual([])
    // The same pass brought by the browser job itself says nothing about the schedule.
    useDb([story()], [unread(), { ...since, latency_ms: null }])
    expect((await (await call('GET')).json()).data.pages).toHaveLength(1)
  })

  it('stores nothing without text, for an unknown story, or over the size limit', async () => {
    const { runs, stories } = useDb([story()], [unread()])
    expect(await bring(' \n ')).toEqual({ stored: false })
    expect((await (await call('POST', { story_id: '22222222-2222-4222-8222-222222222222', text: 'x' })).json()).data).toEqual({ stored: false })
    expect((await call('POST', { story_id: STORY_ID, text: 'x'.repeat(600 * 1024) })).status).toBe(413)
    expect(runs).toHaveLength(1)
    expect(stories[0]).toMatchObject({ last_run_status: 'passed', consecutive_failures: 0 })
  })

  it('takes no address, words or verdict from the job', async () => {
    const { runs } = useDb([story()], [unread()])
    for (const extra of [{ url: 'https://evil.test' }, { script: '{}' }, { status: 'passed' }]) {
      expect((await call('POST', { story_id: STORY_ID, text: 'Ask for advice', ...extra })).status).toBe(400)
    }
    expect(runs).toHaveLength(1)
  })

  it('scores the text like a scheduled run: a failure is told once, and a later pass is the recovery', async () => {
    const { runs, stories } = useDb([story()], [unread()])
    expect(await bring('Something went wrong')).toEqual({ stored: true })
    expect(runs.at(-1)).toMatchObject({
      story_id: STORY_ID, project_id: 'ours', status: 'failed', provider: 'firecrawl_actions', latency_ms: null,
      assertion_failures: [{ step: 'content', expected: 'Ask for advice', actual: '(not found in page text)' }],
    })
    expect(stories[0]).toMatchObject({ last_run_status: 'failed', consecutive_failures: 1, slack_failure_ts: 'thread-1' })
    expect(sent.slack).toHaveLength(1)

    expect(await bring('Here you can ask for advice.')).toEqual({ stored: true })
    expect(runs.at(-1)).toMatchObject({ status: 'passed', assertion_failures: [] })
    expect(stories[0]).toMatchObject({ last_run_status: 'passed', consecutive_failures: 0, slack_failure_ts: null })
    expect(sent.slack).toEqual([expect.any(String), expect.stringContaining('recovered after 1')])
    expect(sent.plugins).toEqual(['qa_story.failed', 'qa_story.recovered'])
  })

  it('is asked by a job with the same audience, in the workflow the server trusts', () => {
    const file = ROBOT_PAGES_OIDC_POLICY.workflowRef.replace('kensaurus/mushi-mushi/', '').split('@')[0]
    const workflow = readFileSync(new URL(`../../../../${file}`, import.meta.url), 'utf8')
    expect(workflow).toContain(`OIDC_AUDIENCE: ${ROBOT_PAGES_OIDC_POLICY.audience}\n`)
  })
})
