/**
 * QA runs never stored the screenshots and pages they listed (27,066 evidence rows on 2026-12-07,
 * no qa-evidence bucket, no file). The console printed each row's made-up path, the Slack alert
 * attached a thumbnail from an address no route serves, and an MCP tool promised screenshot URLs.
 * Now: the runner records only what it stores, the evidence route returns only rows whose file
 * exists, and nothing promises a screenshot.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const R = '2000000a-0000-4000-8000-000000000000'
const FN = join(__dirname, '../../supabase/functions')
let db: FakeDb
let stored: Set<string>

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'owner')
    c.set('authMethod', 'jwt')
    await next()
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ownedProjectIds: async () => [P],
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerQaCoverageRoutes } = await import('../../supabase/functions/api/routes/qa-coverage.ts')
  app = new Hono()
  registerQaCoverageRoutes(app as never)
}, 60_000)

beforeEach(() => {
  stored = new Set([`${P}/${R}/real.png`, `${P}/${R}/kept-page.md`])
  const row = (id: string, kind: string, name: string) => ({ id, run_id: R, kind, storage_path: `qa-evidence/${P}/${R}/${name}`, mime: 'x/y', step_label: null, captured_at: '2026-12-07T00:00:00Z' })
  db = makeFakeDb({
    qa_story_runs: [{ id: R, project_id: P }],
    qa_story_evidence: [row('e1', 'screenshot', 'firecrawl.png'), row('e2', 'dom', 'lost-page.md'), row('e3', 'screenshot', 'real.png'), row('e4', 'dom', 'kept-page.md'), row('e5', 'console', 'console.log')],
  })
  ;(db as unknown as { storage: unknown }).storage = {
    from: (bucket: string) => ({
      createSignedUrl: async (path: string) =>
        bucket === 'qa-evidence' && stored.has(path)
          ? { data: { signedUrl: `https://files.example/${path}?token=t` }, error: null }
          : { data: null, error: { message: 'Object not found' } },
    }),
  }
})

describe('the evidence route', () => {
  const get = async () => {
    const res = await app.request(`/v1/admin/projects/${P}/qa-stories/s1/runs/${R}/evidence`)
    return { status: res.status, text: await res.text() }
  }

  it('returns only the rows whose file exists, of every kind, and never a made-up path', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const rows = (JSON.parse(res.text).data.evidence as Array<{ id: string; signed_url: string }>)
    expect(rows.map((r) => r.id)).toEqual(['e3', 'e4'])
    expect(rows.every((r) => r.signed_url.startsWith('https://files.example/'))).toBe(true)
    for (const gone of ['firecrawl.png', 'lost-page.md', 'console.log']) expect(res.text).not.toContain(gone)
  })

  it('answers an empty list when nothing was stored, as for every run today', async () => {
    stored.clear()
    expect(JSON.parse((await get()).text).data.evidence).toEqual([])
  })
})

describe('nothing records or promises a screenshot that is not stored', () => {
  const read = (rel: string) => readFileSync(join(FN, rel), 'utf8')

  it('the runner writes no evidence rows and attaches no thumbnail', () => {
    const runner = read('qa-story-runner/index.ts')
    expect(runner).not.toMatch(/from\('qa_story_evidence'\)\s*\.insert\(/)
    expect(runner).not.toContain('qa-evidence/')
    expect(runner).not.toContain('screenshotBase64')
  })

  it('the Slack alert builds no thumbnail address that no route serves', () => {
    expect(read('_shared/slack.ts')).not.toContain('/api/qa-evidence/')
  })
})
