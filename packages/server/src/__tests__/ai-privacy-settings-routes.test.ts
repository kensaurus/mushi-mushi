/**
 * FILE: packages/server/src/__tests__/ai-privacy-settings-routes.test.ts
 * PURPOSE: The console's AI vendor data settings (ADR 0096), against the real
 *          route module mounted on Hono:
 *   - GET/PUT /v1/admin/byok/ai-privacy reads and writes
 *     project_settings.openrouter_privacy (off | no_training |
 *     zero_retention), rejects anything else, keeps viewers read-only,
 *     audits every change, and drops the per-isolate cache.
 *   - GET/PUT /v1/admin/byok/firecrawl carries the firecrawl_zdr flag and
 *     audits its change.
 * No real Vault, network or key.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const USER = '2000000a-0000-4000-8000-000000000000'

let db: FakeDb
let role = 'owner'
const audits: Array<unknown[]> = []
const cleared: Array<string | undefined> = []

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/entitlements.ts', () => ({
  requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({
  logAudit: async (...a: unknown[]) => void audits.push(a),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/byok.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, clearOpenRouterPrivacyCache: (id?: string) => void cleared.push(id) }
})
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    resolveOwnedProject: async () => ({ project: { id: P, owner_id: USER, organization_role: role } }),
  }
})

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerSettingsResearchRoutes } = await import('../../supabase/functions/api/routes/settings-research.ts')
  app = new Hono()
  registerSettingsResearchRoutes(app as never)
  // The AI key routes moved to byok-keys.ts (served by api-repo) on 2026-12-14.
  const { registerByokKeysRoutes } = await import('../../supabase/functions/api/routes/byok-keys.ts')
  registerByokKeysRoutes(app as never)
})
beforeEach(() => {
  role = 'owner'
  audits.length = 0
  cleared.length = 0
  db = makeFakeDb({ project_settings: [{ project_id: P, openrouter_privacy: 'off', firecrawl_zdr: false }] })
})

const put = (path: string, body: unknown) =>
  app.request(path, { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
const settings = () => db.tables.project_settings[0]

describe('AI privacy setting', () => {
  it('defaults to off and round-trips each level, audited, with the cache dropped', async () => {
    expect((await (await app.request('/v1/admin/byok/ai-privacy')).json()).data).toEqual({ openRouterPrivacy: 'off' })
    for (const level of ['no_training', 'zero_retention', 'off'] as const) {
      const res = await put('/v1/admin/byok/ai-privacy', { openRouterPrivacy: level })
      expect(res.status).toBe(200)
      expect(settings().openrouter_privacy).toBe(level)
      expect((await (await app.request('/v1/admin/byok/ai-privacy')).json()).data.openRouterPrivacy).toBe(level)
    }
    expect(audits.map((a) => (a[6] as { openRouterPrivacy: string }).openRouterPrivacy)).toEqual(['no_training', 'zero_retention', 'off'])
    expect(cleared).toEqual([P, P, P])
  })

  it('rejects an unknown level and changes nothing', async () => {
    const res = await put('/v1/admin/byok/ai-privacy', { openRouterPrivacy: 'allow' })
    expect(res.status).toBe(400)
    expect(settings().openrouter_privacy).toBe('off')
    expect(audits).toHaveLength(0)
  })

  it('viewers cannot change it', async () => {
    role = 'viewer'
    const res = await put('/v1/admin/byok/ai-privacy', { openRouterPrivacy: 'zero_retention' })
    expect(res.status).toBe(403)
    expect(settings().openrouter_privacy).toBe('off')
  })
})

describe('Firecrawl zero data retention flag', () => {
  it('reads, writes and audits firecrawl_zdr', async () => {
    expect((await (await app.request('/v1/admin/byok/firecrawl')).json()).data.zeroDataRetention).toBe(false)
    expect((await put('/v1/admin/byok/firecrawl', { zeroDataRetention: true })).status).toBe(200)
    expect(settings().firecrawl_zdr).toBe(true)
    expect((await (await app.request('/v1/admin/byok/firecrawl')).json()).data.zeroDataRetention).toBe(true)
    expect(audits[0][6]).toEqual({ firecrawlZdr: true })
  })

  it('a save without the field leaves the flag and writes no audit row for it', async () => {
    settings().firecrawl_zdr = true
    expect((await put('/v1/admin/byok/firecrawl', { maxPagesPerCall: 7 })).status).toBe(200)
    expect(settings().firecrawl_zdr).toBe(true)
    expect(audits).toHaveLength(0)
  })
})
