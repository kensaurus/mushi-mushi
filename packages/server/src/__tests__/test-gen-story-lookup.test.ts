/**
 * test-gen-from-story finds the story in the project's current inventory, and
 * opens the draft pull request it was asked for or says why not. The fake
 * database refuses a column the live table does not have, as Postgres does.
 */
import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import columns from './fixtures/public-columns.json'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const h = vi.hoisted(() => {
  const state = { serve: null as null | ((req: Request) => Promise<Response>), prompts: [] as string[], answer: null as unknown, env: {} as Record<string, string> }
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => state.env[k] }, serve: (fn: typeof state.serve) => { state.serve = fn } }
  return state
})
let db: FakeDb
/** The rows of a table, with an error for a filter or sort on a column it does not have. */
function strict(fake: FakeDb) {
  return {
    rpc: fake.rpc.bind(fake),
    from: (table: string) => {
      const query = fake.from(table) as unknown as Record<string, (...args: unknown[]) => unknown>
      let missing = ''
      const proxy: unknown = new Proxy(query, {
        get: (target, method: string) => {
          if (method === 'maybeSingle' && missing) return async () => ({ data: null, error: { code: '42703', message: `column ${table}.${missing} does not exist` } })
          const fn = target[method]
          if (typeof fn !== 'function') return fn
          return (...args: unknown[]) => {
            const named = method === 'select' ? String(args[0]).split(',').map((c) => c.trim()) : ['eq', 'order'].includes(method) ? [String(args[0])] : []
            missing ||= named.find((c) => !(columns as Record<string, string[]>)[table]!.includes(c)) ?? ''
            const result = fn.apply(target, args)
            return result === target ? proxy : result
          }
        },
      })
      return proxy
    },
  }
}
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => strict(db) }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (fn: unknown) => fn, tagLangfuseTrace: () => {}, reportError: () => {}, reportMessage: () => {} }))
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  LlmFailoverError: class extends Error {},
  withAnthropicOrOpenAi: async (_db: unknown, _project: string, run: (key: unknown) => Promise<unknown>) => ({ result: await run({ key: 'fake', source: 'byok' }), usedProvider: 'anthropic' }),
}))
vi.mock('../../supabase/functions/_shared/llm-usage.ts', () => ({ withLlmUsage: (_db: unknown, _ctx: unknown, run: () => unknown) => run() }))
vi.mock('../../supabase/functions/_shared/claude-messages.ts', () => ({ claudeGenerateObject: async (o: { prompt: string }) => { h.prompts.push(o.prompt); if (!h.answer) throw new Error('no model in this test'); return { object: h.answer } } }))

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const inventory = (title: string, is_current: boolean, ingested_at: string) => ({ project_id: PROJECT, is_current, ingested_at, parsed: { app: { base_url: 'https://app.example.com' }, pages: [], user_stories: [{ id: 'sign-in', title, goal: 'Open the app' }] } })

async function call(story_node_id: string) {
  await import('../../supabase/functions/test-gen-from-story/index.ts')
  const res = await h.serve!(new Request('https://api.test/', { method: 'POST', body: JSON.stringify({ project_id: PROJECT, story_node_id, open_pr: false }) }))
  return (await res.json()) as { ok: boolean; error?: { code: string } }
}
const generate = async (id: string) => (await call(id)).error?.code

beforeEach(() => {
  h.prompts.length = 0
  h.answer = null
  h.env = {}
  db = makeFakeDb({ inventories: [inventory('Old title', false, '2026-12-02'), inventory('Sign in', true, '2026-12-01')] })
})

describe('test-gen-from-story', () => {
  it('writes the test from the current inventory', async () => {
    expect(await generate('sign-in')).toBe('LLM_FAILED') // the model was asked
    expect(h.prompts).toHaveLength(1)
    expect(h.prompts[0]).toContain('title: Sign in')
  })

  it('stores the written test for review, in columns the table has', async () => {
    h.answer = { path: 'tests/sign-in.spec.ts', contents: "import { test } from '@playwright/test'", summary: 'Sign in' }
    expect(await call('sign-in')).toMatchObject({ ok: true })
    const [row] = db.tables.qa_stories!
    expect(row).toMatchObject({ project_id: PROJECT, name: 'Sign in', source: 'test_gen_from_story', approval_status: 'pending_review', origin_story_node_id: 'sign-in', enabled: false })
    expect(Object.keys(row!).filter((k) => !(columns as Record<string, string[]>).qa_stories!.includes(k))).toEqual([])
  })

  it('a story the inventory does not have is not found', async () => {
    expect(await generate('no-such-story')).toBe('STORY_NOT_FOUND')
    expect(h.prompts).toEqual([])
  })
})

describe('the draft pull request', () => {
  const PR = 'https://github.com/acme/shop/pull/9'
  let calls: Array<{ call: string; token: string | null; body: string }>
  /** Answers by "METHOD path-ending"; anything else gets a 200. */
  let answers: Record<string, () => Response>
  let n = 0

  beforeEach(() => {
    calls = []
    answers = {
      'GET /contents/tests/sign-in.spec.ts': () => new Response('{}', { status: 404 }),
      'GET /repos/acme/shop': () => Response.json({ default_branch: 'trunk' }),
      'GET /git/ref/heads/trunk': () => Response.json({ object: { sha: 'abc' } }),
      'POST /pulls': () => Response.json({ html_url: PR, number: 9 }, { status: 201 }),
    }
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const { pathname } = new URL(url)
      const call = `${init?.method ?? 'GET'} ${pathname}`
      calls.push({ call, token: new Headers(init?.headers).get('authorization'), body: String(init?.body ?? '') })
      const key = Object.keys(answers).find((k) => { const [m, p] = k.split(' '); return call.startsWith(`${m} `) && pathname.endsWith(p!) })
      return key ? answers[key]!() : Response.json({})
    })
    h.answer = { path: 'tests/sign-in.spec.ts', contents: "import { test } from '@playwright/test'", summary: 'Sign in' }
  })
  afterEach(() => vi.unstubAllGlobals())

  /** A new project each time: tokens and repos are cached per project. */
  async function ask(setup: { repo?: string | null; installation?: number; settings?: Record<string, unknown>; open_pr?: boolean } = {}) {
    const id = `2000000a-0000-4000-8000-${String(++n).padStart(12, '0')}`
    const { repo = 'https://github.com/acme/shop', settings = { github_installation_token_ref: 'vault://t-1' } } = setup
    db = makeFakeDb({
      inventories: [{ ...inventory('Sign in', true, '2026-12-01'), project_id: id }],
      projects: [{ id, organization_id: null, owner_id: 'owner' }],
      project_settings: [{ project_id: id, ...settings }],
      project_repos: repo ? [{ project_id: id, repo_url: repo, is_primary: true, github_app_installation_id: setup.installation ?? null }] : [],
    }, { autoId: true, rpc: (fn) => (fn === 'vault_get_secret' ? 'app-token' : null) })
    await import('../../supabase/functions/test-gen-from-story/index.ts')
    const res = await h.serve!(new Request('https://api.test/', { method: 'POST', body: JSON.stringify({ project_id: id, story_node_id: 'sign-in', open_pr: setup.open_pr }) }))
    return (await res.json()) as { ok: boolean; data: { prUrl: string | null; prReason?: string } }
  }

  it("is opened in the app's repo with the app's own token", async () => {
    const { data } = await ask()
    expect(data).toMatchObject({ prUrl: PR })
    expect(data).not.toHaveProperty('prReason')
    expect(new Set(calls.map((c) => c.token))).toEqual(new Set(['Bearer app-token']))
    expect(JSON.parse(calls.find((c) => c.call.endsWith('/pulls'))!.body)).toMatchObject({ draft: true, base: 'trunk' })
    expect(db.tables.qa_stories![0]!.generated_pr_url).toBe(PR)
  })

  describe('with the GitHub App and no stored token', () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const setup = { installation: 77, settings: {} }
    let grants: Record<string, string>
    beforeEach(async () => {
      ;(await import('../../supabase/functions/_shared/github.ts')).clearInstallationTokenCache()
      h.env = { GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: String(privateKey.export({ type: 'pkcs8', format: 'pem' })) }
      grants = { contents: 'write', pull_requests: 'write' }
      answers['GET /app/installations/77'] = () => Response.json({ id: 77, permissions: grants })
      answers['POST /access_tokens'] = () => Response.json({ token: 'installation-token', expires_at: '2099-01-01T00:00:00Z', permissions: grants }, { status: 201 })
    })
    const onRepo = () => calls.filter((c) => c.call.includes('/repos/'))

    it('is opened with a token for that repo and those two permissions only', async () => {
      expect((await ask(setup)).data.prUrl).toBe(PR)
      expect(JSON.parse(calls.find((c) => c.call.endsWith('/access_tokens'))!.body)).toEqual({ repositories: ['shop'], permissions: { contents: 'write', pull_requests: 'write' } })
      expect(new Set(onRepo().map((c) => c.token))).toEqual(new Set(['Bearer installation-token']))
    })

    it('a permission the App does not have is named', async () => {
      grants = { contents: 'write' }
      const { data } = await ask(setup)
      expect(data).toMatchObject({ prUrl: null, prReason: expect.stringContaining('Pull requests') })
      expect(onRepo()).toEqual([])
    })
  })

  it('a repo saved only in the settings works too', async () => {
    const settings = { github_repo_url: 'https://github.com/acme/shop.git', github_installation_token_ref: 'vault://t-1' }
    expect((await ask({ repo: null, settings })).data.prUrl).toBe(PR)
  })

  it("never uses the server's own GitHub token", async () => {
    h.env = { GITHUB_TOKEN: 'server-token', MUSHI_OPERATOR_USER_IDS: 'owner' }
    const { ok, data } = await ask({ settings: {} })
    expect({ ok, prUrl: data.prUrl }).toEqual({ ok: true, prUrl: null })
    expect(data.prReason).toContain('GitHub access')
    expect(calls).toEqual([])
  })

  it('without a repo the answer says so', async () => {
    expect((await ask({ repo: null })).data).toMatchObject({ prUrl: null, prReason: expect.stringContaining('no GitHub repo') })
    expect(calls).toEqual([])
  })

  it.each([
    ['GET /repos/acme/shop', 404, 'read the repo'],
    ['POST /git/refs', 403, 'create a branch'],
    ['PUT /contents/tests/sign-in.spec.ts', 403, 'save the test'],
    ['POST /pulls', 422, 'open the pull request'],
  ])('when GitHub refuses %s with %i, the answer names the step', async (call, status, step) => {
    answers = { [call]: () => new Response('{"message":"internal detail"}', { status }), ...Object.fromEntries(Object.entries(answers).filter(([k]) => k !== call)) }
    const { ok, data } = await ask()
    expect({ ok, prUrl: data.prUrl }).toEqual({ ok: true, prUrl: null })
    expect(data.prReason).toContain(step)
    expect(data.prReason).toContain(String(status))
    expect(data.prReason).not.toContain('internal detail')
  })

  it('an unexpected error is logged, and the answer stays plain', async () => {
    answers['GET /repos/acme/shop'] = () => { throw new Error('socket detail') }
    const { data } = await ask()
    expect(data.prReason).toBeTruthy()
    expect(data.prReason).not.toContain('socket detail')
  })

  it.each(['.github/workflows/a.test.yml', '.github/a.spec.ts', '../a.spec.ts', 'tests/../../a.spec.ts', '/tests/a.spec.ts', 'src/app.ts', 'package.json', 'tests\\a.spec.ts'])('only a test file is written, not %s', async (path) => {
    h.answer = { ...(h.answer as object), path }
    expect((await ask()).data).toMatchObject({ prUrl: null, prReason: expect.stringContaining('test file') })
    expect(calls).toEqual([])
    expect(db.tables.qa_stories).toHaveLength(1)
  })

  it.each(['e2e/a.spec.ts', 'apps/web/tests/sign in.test.tsx', 'tests/(auth)/[id].spec.js'])('%s is a test file', async (path) => {
    h.answer = { ...(h.answer as object), path }
    expect((await ask()).data.prUrl).toBe(PR)
  })

  it('not asked for, there is no pull request and no reason', async () => {
    const { data } = await ask({ open_pr: false })
    expect(data.prUrl).toBeNull()
    expect(data).not.toHaveProperty('prReason')
    expect(calls).toEqual([])
  })
})
