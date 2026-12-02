/**
 * AI-drafted release notes keep a machine-readable AI mark (EU AI Act Art.
 * 50(2)) and a visible "Drafted with AI" label until a person edits them.
 *
 * - PATCH /v1/admin/releases/:id records who edited the body, but only for a
 *   console user (JWT) whose save changed the body. An API key or MCP client
 *   is not a person, and the console's save-before-publish resends the same
 *   body, which is not an edit.
 * - withAiDisclosure is what /v1/sdk/me/credits sends end users: the mark,
 *   the model, and the label, never who edited.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const REL = '2000000a-0000-4000-8000-000000000000'
const USER = '3000000a-0000-4000-8000-000000000000'
let db: FakeDb
let authMethod: 'jwt' | 'apiKey' = 'jwt'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', authMethod)
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertTargetProjectAccess: async () => ({ ok: true, role: 'owner' }),
}))

type Releases = typeof import('../../supabase/functions/api/routes/releases.ts')
let mod: Releases
let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  mod = await import('../../supabase/functions/api/routes/releases.ts')
  app = new Hono()
  mod.registerReleasesRoutes(app as never)
})

beforeEach(() => {
  authMethod = 'jwt'
  db = makeFakeDb({
    releases: [{
      id: REL, project_id: P, version: '1.4.0', title: 'v1.4.0', status: 'draft',
      body_md: 'AI draft body', ai_generated: true, ai_model: 'claude-test-model',
      body_edited_by: null, body_edited_at: null,
    }],
  })
})

const patch = (body: Record<string, unknown>) =>
  app.request(`/v1/admin/releases/${REL}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

describe('PATCH /v1/admin/releases/:id records a person\'s edit', () => {
  it('a console user who changes the body is recorded, and the AI mark stays as provenance', async () => {
    const res = await patch({ body_md: 'Rewritten by a person' })
    expect(res.status).toBe(200)
    const row = db.tables.releases[0]!
    expect(row.body_md).toBe('Rewritten by a person')
    expect(row.body_edited_by).toBe(USER)
    expect(typeof row.body_edited_at).toBe('string')
    expect(row.ai_generated).toBe(true)
    expect(mod.withAiDisclosure(row)!.ai_label).toBeNull()
  })

  it('resending the same body (save before publish) is not an edit', async () => {
    const res = await patch({ body_md: 'AI draft body', fulfilled_ticket_ids: [] })
    expect(res.status).toBe(200)
    expect(db.tables.releases[0]!.body_edited_by).toBeNull()
    expect(mod.withAiDisclosure(db.tables.releases[0]!)!.ai_label).toBe('Drafted with AI')
  })

  it('an API key or MCP client changing the body is not a person: the label stays', async () => {
    authMethod = 'apiKey'
    const res = await patch({ body_md: 'Rewritten by an agent' })
    expect(res.status).toBe(200)
    expect(db.tables.releases[0]!.body_edited_by).toBeNull()
    expect(mod.withAiDisclosure(db.tables.releases[0]!)!.ai_label).toBe('Drafted with AI')
  })
})

describe('withAiDisclosure (what end users get from /v1/sdk/me/credits)', () => {
  it('labels unedited AI notes, keeps the model, and never sends who edited', () => {
    const out = mod.withAiDisclosure({ id: REL, body_md: 'x', ai_generated: true, ai_model: 'm', body_edited_at: null })!
    expect(out).toMatchObject({ ai_generated: true, ai_model: 'm', human_edited: false, ai_label: 'Drafted with AI' })
    // The shared visible line (_shared/ai-text-mark.ts), so a parser finds `AI-generated:` everywhere.
    expect(out.ai_notice).toBe("AI-generated: Mushi Mushi's AI wrote these release notes.")
    expect(out).not.toHaveProperty('body_edited_at')
    expect(out).not.toHaveProperty('body_edited_by')

    const edited = mod.withAiDisclosure({ id: REL, ai_generated: true, ai_model: 'm', body_edited_at: '2026-12-02T00:00:00Z' })!
    expect(edited).toMatchObject({ ai_generated: true, human_edited: true, ai_label: null, ai_notice: null })
  })

  it('notes no model wrote, or rows read before the migration, carry no mark', () => {
    expect(mod.withAiDisclosure({ id: REL, ai_generated: false, ai_model: null })).toMatchObject({ ai_generated: false, ai_label: null, ai_model: null })
    expect(mod.withAiDisclosure({ id: REL, body_md: 'x' })).toMatchObject({ ai_generated: false, ai_label: null })
    expect(mod.withAiDisclosure(null)).toBeNull()
  })
})

describe('/v1/sdk/me/credits wiring', () => {
  it('reads the mark columns and sends every release through withAiDisclosure, never body_edited_by', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const src = readFileSync(fileURLToPath(new URL('../../supabase/functions/api/routes/releases.ts', import.meta.url)), 'utf8')
    const route = src.slice(src.indexOf("app.get('/v1/sdk/me/credits'"))
    expect(route).toContain('ai_generated, ai_model, body_edited_at')
    expect(route).toContain('withAiDisclosure(')
    expect(route).not.toContain('body_edited_by')
    expect(route).toContain('aiHeaderValue(AI_PART.release_notes)')
  })
})
