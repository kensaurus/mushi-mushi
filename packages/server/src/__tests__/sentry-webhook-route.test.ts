/**
 * FILE: sentry-webhook-route.test.ts
 * PURPOSE: The tenant guard on the real routes (ADR 0076), end to end through
 *          Hono: POST /v1/webhooks/sentry files another app's issue under
 *          that app or not at all, a routed delivery follows the target
 *          project's own switches (user feedback, Seer), and nothing is filed
 *          under the receiving project. Replaces the source-text checks.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const GLOT = '11111111-1111-4111-8111-111111111111'
const TWM = '22222222-2222-4222-8222-222222222222'

const state = vi.hoisted(() => ({ owners: [] as string[], classified: [] as Array<[string, string]> }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (_c: unknown, next: () => Promise<void>) => { await next() }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/webhook-middleware.ts', () => {
  class ReplayAttackError extends Error {}
  class RateLimitError extends Error {}
  return {
    createWebhookMiddleware: () => ({
      audit: async () => ({ id: 'audit-1', resolve: async () => {}, setProject: async () => {} }),
      hasAcceptedDuplicate: async () => false,
      checkReplay: async () => {},
      checkRateLimit: () => {},
    }),
    ReplayAttackError,
    RateLimitError,
  }
})
vi.mock('../../supabase/functions/api/routes/cli-auth.ts', () => ({
  claimIpRateLimit: async () => null,
  extractClientIp: () => '203.0.113.1',
}))
vi.mock('../../supabase/functions/_shared/sentry-webhook-verify.ts', () => ({
  readSentryHookHeaders: () => ({ requestId: 'req-1' }),
  verifySentryDelivery: async () => ({ ok: true }),
}))
vi.mock('../../supabase/functions/_shared/ops-forward.ts', () => ({ forwardSentryOps: () => {} }))
vi.mock('../../supabase/functions/api/helpers.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, triggerClassification: (reportId: string, projectId: string) => state.classified.push([reportId, projectId]) }
})

let db: FakeDb
let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: { env: { get: () => undefined } } }).Deno = { env: { get: () => undefined } }
  const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
  app = new Hono()
  registerPublicRoutes(app as never)
})

function seed(over: { glot?: Record<string, unknown>; twm?: Record<string, unknown> } = {}) {
  db = makeFakeDb(
    {
      project_settings: [
        { project_id: GLOT, sentry_webhook_secret: 'vault://x', sentry_project_slug: 'glot-it', sentry_extra_project_slugs: [], sentry_seer_enabled: true, sentry_consume_user_feedback: true, ...over.glot },
        { project_id: TWM, sentry_project_slug: 'the-wanting-mind', sentry_extra_project_slugs: [], sentry_seer_enabled: false, sentry_consume_user_feedback: true, ...over.twm },
      ],
      reports: [],
      report_external_issues: [],
    },
    {
      rpc: (fn) => (fn === 'sentry_project_owners' ? state.owners.map((project_id) => ({ project_id })) : null),
    },
  )
}

async function post(path: string, body: unknown) {
  const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as { ok: boolean; data?: Record<string, unknown> } }
}

const TWM_ISSUE = {
  action: 'created',
  data: { issue: { id: '7874817615', title: 'RevenueCat: offerings failed', level: 'error', project: { slug: 'the-wanting-mind' } } },
}

beforeEach(() => {
  state.owners = []
  state.classified = []
})

describe('POST /v1/webhooks/sentry (the 2026-12-01 contamination)', () => {
  it('files another app’s issue under that app, never under the receiving project', async () => {
    state.owners = [TWM]
    seed()
    const res = await post(`/v1/webhooks/sentry?projectId=${GLOT}`, TWM_ISSUE)
    expect(res.status).toBe(200)
    expect(res.json.data).toMatchObject({ action: 'created', routedTo: TWM })
    expect(db.tables.reports.map((r) => r.project_id)).toEqual([TWM])
    expect(db.tables.report_external_issues[0]).toMatchObject({ project_id: TWM, external_id: '7874817615', sentry_project_slug: 'the-wanting-mind' })
    // An issue webhook carries no event: the report is classified after the latest event is read
    // (sentry-event-enrich.ts), in the background.
    await vi.waitFor(() => expect(state.classified.map(([, p]) => p)).toEqual([TWM]))
    expect(db.rpcCalls).toContainEqual({ fn: 'bump_sentry_intake_count', args: { p_project_id: GLOT, p_reason: 'other_project_routed' } })
  })

  it('does not file an issue no app here owns, answers 200 so Sentry does not retry, and counts it', async () => {
    seed()
    const res = await post(`/v1/webhooks/sentry?projectId=${GLOT}`, TWM_ISSUE)
    expect(res.status).toBe(200)
    expect(res.json.data).toMatchObject({ action: 'ignored_other_project', sentryProject: 'the-wanting-mind' })
    expect(db.tables.reports).toEqual([])
    expect(db.rpcCalls).toContainEqual({ fn: 'bump_sentry_intake_count', args: { p_project_id: GLOT, p_reason: 'other_project_dropped' } })
  })

  it('files the app’s own issue where it was sent', async () => {
    seed()
    const own = { action: 'created', data: { issue: { id: '4501', title: 'TypeError: x', level: 'error', project: { slug: 'glot-it' } } } }
    const res = await post(`/v1/webhooks/sentry?projectId=${GLOT}`, own)
    expect(res.json.data).toMatchObject({ action: 'created' })
    expect(res.json.data).not.toHaveProperty('routedTo')
    expect(db.tables.reports.map((r) => r.project_id)).toEqual([GLOT])
  })

  it('a routed user feedback follows the target project’s own switch', async () => {
    state.owners = [TWM]
    seed({ twm: { sentry_consume_user_feedback: false } })
    const feedback = { action: 'created', data: { feedback: { message: 'Paywall is blank', project_slug: 'the-wanting-mind' } } }
    const res = await post(`/v1/webhooks/sentry?projectId=${GLOT}`, feedback)
    expect(res.json.data).toMatchObject({ action: 'ignored_feedback_off' })
    expect(db.tables.reports).toEqual([])
  })
})

it('user feedback that could not be saved answers 500 and is not classified', async () => {
  seed()
  db.options.failWrite = (table) => (table === 'reports' ? 'connection lost' : null)
  const feedback = { action: 'created', data: { feedback: { message: 'Paywall is blank', project_slug: 'glot-it' } } }
  expect((await post(`/v1/webhooks/sentry?projectId=${GLOT}`, feedback)).status).toBe(500)
  expect(state.classified).toEqual([])
})

describe('POST /v1/webhooks/sentry/seer', () => {
  const seer = {
    data: {
      issue: { id: '7874817615', shortId: 'THE-WANTING-MIND-31', permalink: 'https://x/issues/7874817615/', project: { slug: 'the-wanting-mind' } },
      seer_analysis: { rootCause: 'cause', fixSuggestion: 'fix' },
    },
  }

  it('drops analysis of an issue no app here owns', async () => {
    seed()
    const res = await post(`/v1/webhooks/sentry/seer?projectId=${GLOT}`, seer)
    expect(res.json.data).toMatchObject({ ignored: 'other_project' })
  })

  it('a routed delivery follows the target project’s Seer switch, not the receiver’s', async () => {
    state.owners = [TWM]
    seed()
    const res = await post(`/v1/webhooks/sentry/seer?projectId=${GLOT}`, seer)
    expect(res.json.data).toMatchObject({ ignored: 'seer_disabled' })
  })
})
