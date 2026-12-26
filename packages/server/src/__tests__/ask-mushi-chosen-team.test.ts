/**
 * Ask Mushi with no app named answers on the oldest app of the chosen team, with that app's AI key.
 * It took the oldest app of any team (2026-12-24). In a team without an app it still answers general
 * questions, on the platform keys, and the model is told that there is no app yet.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearOpenRouterPrivacyCache } from '../../supabase/functions/_shared/byok.ts'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const h = vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  return { db: null as unknown, paid: [] as unknown[], searched: [] as unknown[], sent: [] as string[], fail: '', limit: null as string | null, claims: [] as unknown[] }
})
const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const [ONE, TWO, EMPTY, APP_1, APP_2] = [1, 2, 3, 11, 12].map(id) as [string, string, string, string, string]
const PERSON = id(21)
const key = { key: 'fake', source: 'env', model: null }

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => { c.set('userId', PERSON); c.set('authMethod', 'jwt'); await (await import('../../supabase/functions/_shared/request-write-scope.ts')).runForRequestMethod('POST', next) }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  withAnthropicOrOpenAi: async (_db: unknown, app: unknown, claude: (k: unknown) => Promise<unknown>) => { h.paid.push(app); return { result: await claude(key), usedProvider: 'anthropic', fallbackUsed: false } },
  withPlatformRoute: async (_db: unknown, app: unknown, _o: unknown, ways: { anthropic?: (k: unknown) => Promise<unknown>; openai: (k: unknown) => Promise<unknown> }) => { h.paid.push(app); return { result: await (ways.anthropic ?? ways.openai)(key), fallbackUsed: false } },
}))
vi.mock('../../supabase/functions/_shared/embeddings.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), createEmbedding: async (_text: string, opts: { projectId?: string }) => { h.searched.push(opts.projectId); return [0.5] } }))
vi.mock('../../supabase/functions/_shared/openai-compat.ts', () => ({ openAiProvider: () => () => 'model' }))
vi.mock('../../supabase/functions/_shared/structured-output.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), generateValidatedObject: async (_s: unknown, a: { system: string; messages: unknown }) => { h.sent.push(JSON.stringify([a.system, a.messages])); return { object: { kind: 'answer', text: 'from a model', steps: [], navTargets: [], question: '', options: [] } } } }))
vi.mock('../../supabase/functions/_shared/claude-messages.ts', () => ({
  claudeGenerateObject: async (a: unknown) => { h.sent.push(JSON.stringify(a)); return { object: { kind: 'answer', text: 'from a model', steps: [], navTargets: [], question: '', options: [] } } },
  claudeStreamText: (a: unknown) => { h.sent.push(JSON.stringify(a)); return { textStream: (async function* () { yield 'from a model' })(), usage: Promise.resolve({}), experimental_providerMetadata: Promise.resolve({}) } },
}))

const { registerAskMushiRoutes } = await import('../../supabase/functions/api/routes/ask-mushi.ts')
const app = new Hono()
registerAskMushiRoutes(app as never)

let db: FakeDb
beforeEach(() => {
  h.paid = []
  h.searched = []
  h.sent = []
  h.claims = []
  h.fail = ''
  h.limit = null
  clearOpenRouterPrivacyCache()
  h.db = db = makeFakeDb({
    organizations: [ONE, TWO, EMPTY].map((o) => ({ id: o, name: o })),
    organization_members: [ONE, TWO, EMPTY].map((organization_id) => ({ organization_id, user_id: PERSON, role: 'owner' })),
    project_members: [],
    projects: [
      { id: APP_1, name: 'First', organization_id: ONE, owner_id: PERSON, created_at: '2026-01-01' },
      { id: APP_2, name: 'Second', organization_id: TWO, owner_id: PERSON, created_at: '2026-01-02' },
    ],
    reports: [APP_1, APP_2].map((project_id, i) => ({ id: id(101 + i), project_id, description: `words of app ${i + 1}`, category: 'bug', severity: 'high', status: 'new', created_at: '2026-12-20', restricted_at: null })),
    ask_mushi_messages: [],
  }, {
    rpc: () => null,
    failRead: (table) => (table === h.fail ? 'no answer' : null),
  })
  const rpc = db.rpc.bind(db)
  db.rpc = ((fn: string, args: Record<string, unknown>) => {
    if (fn !== 'scoped_rate_limit_claim') return rpc(fn, args)
    h.claims.push(args)
    return Promise.resolve({ data: null, error: h.limit ? { message: h.limit } : null })
  }) as never
})

describe.each([['one answer', '/v1/admin/ask-mushi/messages'], ['a stream', '/v1/admin/ask-mushi/messages/stream']])('%s', (_name, path) => {
  const ask = async (headers: Record<string, string>) => {
    const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ route: '/', mode: 'chat', messages: [{ role: 'user', content: 'what broke?' }] }) })
    expect(res.status).toBe(200)
    return res.text()
  }

  it.each([
    ['the chosen team', { 'X-Mushi-Org-Id': TWO }, APP_2, 'words of app 2', 'words of app 1'],
    ['a named app of another team', { 'X-Mushi-Org-Id': ONE, 'X-Mushi-Project-Id': APP_2 }, APP_2, 'words of app 2', 'words of app 1'],
    ['no team, as before', {}, APP_1, 'words of app 1', 'words of app 2'],
  ])('%s', async (_n, headers, pays, reads, not) => {
    await ask(headers as Record<string, string>)
    expect(h.paid).toEqual([pays])
    expect(h.sent.join()).toContain(reads)
    expect(h.sent.join()).not.toContain(not)
  })

  it('a team without an app: a general answer on the platform keys, and the model knows there is no app', async () => {
    expect(await ask({ 'X-Mushi-Org-Id': EMPTY })).toContain('from a model')
    expect(h.paid).toEqual([null])
    expect(h.sent.join()).toContain('This workspace has no app yet')
    expect(h.sent.join()).not.toMatch(/words of app|Active project: (First|Second)/)
    await vi.waitFor(() => expect(db.tables.ask_mushi_messages!.map((m) => m.project_id)).toEqual([null, null]))
  })

  it('the same for somebody without any app', async () => {
    db.tables.organization_members = []
    db.tables.projects = []
    await ask({})
    expect([h.paid, h.sent.join().includes('This workspace has no app yet')]).toEqual([[null], true])
  })

  it.each([
    ['a viewer of a team with an app', () => { for (const m of db.tables.organization_members!) m.role = 'viewer'; for (const p of db.tables.projects!) p.owner_id = id(99) }],
  ])('%s is not told that there is no app', async (_n, set) => {
    set()
    await ask({ 'X-Mushi-Org-Id': TWO })
    expect(h.sent).toHaveLength(1)
    expect(h.sent.join()).not.toContain('This workspace has no app yet')
  })

  it.each([
    ['the teams', 'organization_members'],
    ['the apps', 'projects'],
    ['the AI privacy setting', 'project_settings'],
  ])('when %s cannot be read, nothing is sent and the person can try again', async (_n, table) => {
    h.fail = table
    const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Mushi-Org-Id': TWO }, body: JSON.stringify({ messages: [{ role: 'user', content: 'what broke?' }] }) })
    expect([res.status, await res.json()]).toEqual([503, { ok: false, error: { code: 'LLM_PRIVACY_UNAVAILABLE', message: 'Mushi Mushi could not read the AI privacy setting of this app, so nothing was sent. Try again in a minute.' } }])
    expect(h.paid).toEqual([])
  })

  it('a question that names another app runs under the strictest AI privacy setting of the two', async () => {
    db.tables.fix_attempts = [{ id: id(201), project_id: APP_2, report_id: null, status: 'completed' }]
    const names = async (mention: string) => {
      h.paid = []
      const res = await say([{ role: 'user', content: `what about ${mention}?` }])
      await res.text()
      return h.paid
    }
    const three = [`@report:${id(102)}`, `@fix:${id(201)}`, `@project:${APP_2}`]
    for (const m of three) expect([m, await names(m)]).toEqual([m, [APP_1]])
    clearOpenRouterPrivacyCache()
    db.tables.project_settings = [{ project_id: APP_2, openrouter_privacy: 'zero_retention' }]
    for (const m of three) expect([m, await names(m)]).toEqual([m, [APP_2]])
    expect(await names(`@report:${id(101)}`)).toEqual([APP_1])
  })

  it('a viewer asks under the AI privacy setting of the open app, and gets no reports', async () => {
    for (const m of db.tables.organization_members!) m.role = 'viewer'
    for (const p of db.tables.projects!) p.owner_id = id(99)
    db.tables.project_settings = [{ project_id: APP_2, openrouter_privacy: 'zero_retention' }]
    await ask({ 'X-Mushi-Org-Id': TWO, 'X-Mushi-Project-Id': APP_2 })
    await ask({ 'X-Mushi-Org-Id': ONE, 'X-Mushi-Project-Id': APP_1 })
    // An app the person cannot see decides nothing.
    db.tables.organization_members = db.tables.organization_members!.filter((m) => m.organization_id !== TWO)
    await ask({ 'X-Mushi-Org-Id': ONE, 'X-Mushi-Project-Id': APP_2 })
    expect(h.paid).toEqual([APP_2, null, null])
    expect(h.sent.join()).not.toContain('words of app')
  })

  const say = (messages: unknown) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Mushi-Org-Id': ONE }, body: JSON.stringify({ route: '/', mode: 'chat', messages }) })

  it('a question of 20,000 characters is answered, a longer one is refused before anything is read or counted', async () => {
    const reads = vi.spyOn(db, 'from')
    const res = await say([{ role: 'user', content: 'earlier' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'q'.repeat(20_001) }])
    expect([res.status, await res.json()]).toEqual([400, { ok: false, error: { code: 'QUESTION_TOO_LONG', message: 'Your question is longer than 20,000 characters. Shorten it and try again.' } }])
    expect([reads.mock.calls, h.claims, h.sent]).toEqual([[], [], []])
    const fits = await say([{ role: 'user', content: 'q'.repeat(20_000) }])
    expect(fits.status).toBe(200)
    await fits.text()
    expect(h.sent.join()).toContain('q'.repeat(20_000))
  })

  it('a long conversation keeps the question whole and the newest turns, 60,000 characters in all', async () => {
    const turn = (role: string, letter: string, n: number) => ({ role, content: letter.repeat(n) })
    const read = async (messages: unknown[]) => {
      h.sent = []
      const res = await say(messages)
      expect(res.status).toBe(200)
      await res.text()
      return Object.fromEntries([...h.sent.join().matchAll(/([a-z])\1{99,}/g)].map((m) => [m[1], m[0].length]))
    }
    const q = turn('user', 'q', 20_000)
    // Exactly full, then one character more: the oldest pair is left out, not cut.
    expect(await read([turn('user', 'u', 10_000), turn('assistant', 'v', 10_000), turn('user', 'w', 10_000), turn('assistant', 'x', 10_000), q])).toEqual({ u: 10_000, v: 10_000, w: 10_000, x: 10_000, q: 20_000 })
    expect(await read([turn('user', 'u', 10_001), turn('assistant', 'v', 10_000), turn('user', 'w', 10_000), turn('assistant', 'x', 10_000), q])).toEqual({ w: 10_000, x: 10_000, q: 20_000 })
    // A gap is never closed with an older, shorter turn.
    expect(await read([turn('user', 'u', 200), turn('assistant', 'v', 50_000), turn('user', 'w', 300), turn('assistant', 'x', 300), q])).toEqual({ w: 300, x: 300, q: 20_000 })
    // What comes after the question counts too.
    expect(await read([turn('user', 'u', 200), q, turn('assistant', 'z', 90_000)])).toEqual({ q: 20_000 })
  })

  it.each([
    ['used up', 'rate_limit_exceeded', 429],
    ['cannot be read', 'no such function', 503],
  ])("the person's hourly limit holds without an app too: %s", async (_n, message, status) => {
    h.limit = message
    const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Mushi-Org-Id': EMPTY }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] }) })
    expect([res.status, h.sent]).toEqual([status, []])
    expect(h.claims).toEqual([{ p_user_id: PERSON, p_scope: 'assist', p_max_per_window: 300, p_window: '1 hour' }])
  })
})

it("the console guide searches the help texts under the open app's settings", async () => {
  const guide = (org: string) => app.request('/v1/admin/ask-mushi/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Mushi-Org-Id': org },
    body: JSON.stringify({ route: '/', mode: 'navigate', messages: [{ role: 'user', content: 'where are my keys?' }] }),
  })
  expect((await guide(TWO)).status).toBe(200)
  expect((await guide(EMPTY)).status).toBe(200)
  expect(h.searched).toEqual([APP_2, undefined])
})
