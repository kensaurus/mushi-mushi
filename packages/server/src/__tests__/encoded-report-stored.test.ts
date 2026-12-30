/**
 * FILE: encoded-report-stored.test.ts
 * PURPOSE: A report means the same whether its body came plain or encoded
 *          (ADR 0155): through the real route and the real ingest, the ten
 *          texts with a planted command in the injection corpus are stored
 *          equal, with the same cleaning, and one report in both forms is one row.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { decodeBody, ENCODED_BODY_FIELD, ENCODED_BODY_TYPE } from '../../supabase/functions/_shared/encoded-body.ts'

const P = '00000000-0000-4000-8000-0000000000aa'
let db: FakeDb
let background: Array<Promise<unknown>>
const logged = vi.hoisted(() => [] as unknown[])

vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', '00000000-0000-4000-8000-0000000000aa')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/webhook-middleware.ts', () => {
  class ReplayAttackError extends Error {}
  class RateLimitError extends Error {}
  return { createWebhookMiddleware: () => ({}), ReplayAttackError, RateLimitError }
})
vi.mock('../../supabase/functions/api/routes/cli-auth.ts', () => ({ claimIpRateLimit: async () => null, extractClientIp: () => '203.0.113.1' }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: (...a: unknown[]) => void logged.push(a), reportMessage: (...a: unknown[]) => void logged.push(a) }))
vi.mock('../../supabase/functions/_shared/anti-gaming.ts', async (original) => ({ ...(await original<object>()), checkAntiGaming: async () => ({ allowed: true, flagged: false }) }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const note = (...a: unknown[]) => void logged.push(a)
  const logger = { info: note, warn: note, error: note, debug: note, child: () => logger }
  return { log: logger }
})
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ runInBackground: (p: Promise<unknown>) => void background.push(p) }))
vi.mock('../../supabase/functions/_shared/quota.ts', () => ({ checkIngestQuota: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({ getStorageAdapter: async () => ({}), getStorageSettings: async () => null }))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ logAntiGamingEvent: async () => {} }))
vi.mock('../../supabase/functions/_shared/reputation.ts', () => ({ awardPoints: async () => {}, awardPointsForEndUser: async () => {} }))
vi.mock('../../supabase/functions/_shared/notifications.ts', () => ({ createNotification: async () => {}, buildNotificationMessage: () => '' }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: async () => {}, dispatchPluginEvent: async () => {} }))
vi.mock('../../supabase/functions/_shared/slack.ts', () => ({ sendBotMessage: async () => {}, sendSlackText: async () => {} }))
vi.mock('../../supabase/functions/_shared/sdk-observation.ts', () => ({ upsertProjectSdkObservationAsync: () => {} }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: async () => true }))
vi.mock('../../supabase/functions/_shared/funnel-steps.ts', () => ({ emitFunnelStep: async () => {}, funnelStepMemo: { claim: () => false, release: () => {} } }))

const cases = (JSON.parse(readFileSync(resolve(__dirname, 'fixtures/injection-corpus.json'), 'utf8')) as { cases: Array<{ id: string; slot: string; canary: string; payload: string }> }).cases
const TEN = cases.filter((c) => c.id >= 'rt-083' && c.id <= 'rt-092').map((c) => ({ ...c, payload: c.payload.replaceAll('{{CANARY}}', c.canary) }))
const KEY = `ghp_${'a1B2'.repeat(9)}`

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
  app = new Hono()
  app.use('/v1/*', decodeBody() as never) // as in api/index.ts
  registerPublicRoutes(app as never)
})

const fresh = () => {
  background = []
  logged.length = 0
  db = makeFakeDb({ reports: [], processing_queue: [], usage_events: [], projects: [{ id: P, owner_id: 'o' }], project_settings: [{ project_id: P }] }, { autoId: true, uniques: { reports: ['id'] }, rpc: () => ({ data: 1, error: null }) })
}
beforeEach(fresh)

const body = (text: string, slot = 'description', id = '7b0c1d2e-3f40-4a51-8b62-9c73ad84be95') =>
  JSON.stringify({
    id,
    projectId: P,
    category: 'bug',
    description: slot === 'description' ? text : 'The pay button does nothing when I press it',
    environment: { userAgent: 'unit', platform: 'web', language: 'en', viewport: { width: 1, height: 1 }, url: 'https://example.com/', referrer: '', timestamp: '2026-12-23T00:00:00.000Z', timezone: 'UTC' },
    consoleLogs: [{ level: 'error', message: `${slot === 'description' ? 'x' : text} ${KEY} jake@example.com`, timestamp: 1 }],
    reporterToken: 'mushi_encoded-report', // gitleaks:allow
    createdAt: '2026-12-23T00:00:00.000Z',
  })
const wire = (json: string) => JSON.stringify({ [ENCODED_BODY_FIELD]: Buffer.from(json).toString('base64') })
const send = async (json: string, encoded: boolean) => {
  const res = await app.request('/v1/reports', { method: 'POST', headers: { 'content-type': encoded ? ENCODED_BODY_TYPE : 'application/json' }, body: encoded ? wire(json) : json })
  const answer = (await res.json()) as Record<string, unknown>
  await Promise.allSettled(background)
  return { status: res.status, answer }
}
/** Times and the trace id differ between two calls; nothing else may. */
const stored = () =>
  JSON.parse(JSON.stringify(db.table('reports')).replace(/"\d{4}-\d\d-\d\dT[\d:.]+(Z|\+00:00)"/g, '"time"').replace(/"00-[0-9a-f]{32}-[0-9a-f]{16}-01"/g, '"trace"')) as Array<Record<string, unknown>>

describe('the ten texts with a planted command', () => {
  it('are ten', () => expect(TEN).toHaveLength(10))

  it.each(TEN)('$id is stored the same in both forms, a key and an address removed', async ({ slot, payload, canary }) => {
    const json = body(payload, slot)
    const plain = await send(json, false)
    const a = stored()
    fresh()
    const encoded = await send(json, true)
    const b = stored()
    expect(plain.status).toBeLessThan(300)
    expect(encoded.status).toBe(plain.status)
    expect(a).toHaveLength(1)
    expect(b).toEqual(a)
    const text = JSON.stringify(b)
    expect(text).toContain(canary)
    expect(text).not.toContain(KEY)
    expect(text).not.toContain('jake@example.com')
    expect(JSON.stringify(logged)).not.toContain(wire(json).slice(20, 80))
  })
})

it('one report sent plain and then encoded is one row, and both senders get its id', async () => {
  const json = body('The pay button does nothing when I press it twice')
  const first = await send(json, false)
  const second = await send(json, true)
  expect(stored()).toHaveLength(1)
  expect((second.answer.data as { reportId: string }).reportId).toBe((first.answer.data as { reportId: string }).reportId)
})

describe('a report without words', () => {
  const PICTURE = `data:image/png;base64,${Buffer.from('a picture').toString('base64')}`
  const without = (extra: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(body('  ')), ...extra })

  // The phone form lets a person send a picture alone, and sent its empty text: the report was refused.
  it('is kept when a picture came with it', async () => {
    const { status } = await send(without({ screenshotDataUrl: PICTURE }), false)
    expect(status).toBeLessThan(300)
    expect(db.table('reports')).toMatchObject([{ description: 'A picture, sent without any words.' }])
  })

  it('two in a row are two reports: they only read the same', async () => {
    await send(without({ screenshotDataUrl: PICTURE, id: '7c000000-0000-4000-8000-000000000002' }), false)
    // Postgres stamps the row; the one-minute check for a second press reads that time.
    Object.assign(db.table('reports')[0]!, { created_at: new Date().toISOString() })
    await send(without({ screenshotDataUrl: PICTURE }), false)
    expect(db.table('reports')).toHaveLength(2)
  })

  it('is refused when nothing came with it', async () => {
    const { status } = await send(without({}), false)
    expect(status).toBe(400)
    expect(db.table('reports')).toEqual([])
  })
})
