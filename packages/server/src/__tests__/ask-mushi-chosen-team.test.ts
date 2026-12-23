/**
 * Ask Mushi with no app named answers on the oldest app of the chosen team, with that app's AI key.
 * It took the oldest app of any team (2026-12-24). A team without an app gets a fixed sentence and
 * no model is called.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const h = vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  return { db: null as unknown, paid: [] as unknown[], sent: [] as string[] }
})
const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const [ONE, TWO, EMPTY, APP_1, APP_2] = [1, 2, 3, 11, 12].map(id) as [string, string, string, string, string]
const PERSON = id(21)
const key = { key: 'fake', source: 'env', model: null }

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => { c.set('userId', PERSON); c.set('authMethod', 'jwt'); await next() }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  withAnthropicOrOpenAi: async (_db: unknown, app: unknown, claude: (k: unknown) => Promise<unknown>) => { h.paid.push(app); return { result: await claude(key), usedProvider: 'anthropic', fallbackUsed: false } },
  withPlatformRoute: async (_db: unknown, app: unknown, _o: unknown, ways: { anthropic: (k: unknown) => Promise<unknown> }) => { h.paid.push(app); return { result: await ways.anthropic(key), fallbackUsed: false } },
}))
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
  h.sent = []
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
  })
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

  it('a team without an app: says so, calls no model and keeps no turn', async () => {
    const text = await ask({ 'X-Mushi-Org-Id': EMPTY })
    expect(text).toContain('This workspace has no app yet')
    expect(text).toContain('"noModel":true')
    expect([h.paid, h.sent, db.tables.ask_mushi_messages]).toEqual([[], [], []])
  })
})
