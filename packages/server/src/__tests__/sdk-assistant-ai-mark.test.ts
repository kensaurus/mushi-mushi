/**
 * POST /v1/sdk/assistant marks every reply as AI output (EU AI Act Art.
 * 50(2)): the response carries `ai_generated: true` and the model that wrote
 * it, and the stored assistant row records the same mark. The SDK reads the
 * response to set data-ai-generated on each reply.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
let db: FakeDb

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ tagLangfuseTrace: () => {}, reportError: vi.fn() }))
vi.mock('../../supabase/functions/_shared/observability.ts', () => ({
  createTrace: () => ({ id: 'trace-1', span: () => ({ end: () => {} }), end: async () => {} }),
}))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ logLlmInvocation: async () => {} }))
vi.mock('../../supabase/functions/_shared/llm-cost.ts', () => ({ priceLlmCall: async () => ({ costUsd: 0 }) }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/api/helpers.ts', () => ({ projectConfigDenied: () => null }))
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', () => ({
  verifyEndUserToken: async () => null,
  MUSHI_USER_TOKEN_HEADER: 'X-Mushi-User-Token',
}))
vi.mock('../../supabase/functions/_shared/claude-messages.ts', () => ({
  claudeGenerateObject: async () => ({
    object: { kind: 'answer', text: 'Tap Settings, then Profile.', steps: [], question: '', options: [] },
    usage: { promptTokens: 10, completionTokens: 5 },
  }),
}))
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  withAnthropicOrOpenAi: async (_db: unknown, _pid: string, primary: (k: unknown) => Promise<unknown>) => ({
    result: await primary({ key: 'k', source: 'byok', model: 'claude-test-model' }),
    usedProvider: 'anthropic',
    model: 'claude-test-model',
    fallbackUsed: false,
  }),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerSdkAssistantRoutes } = await import('../../supabase/functions/api/routes/sdk-assistant.ts')
  app = new Hono()
  registerSdkAssistantRoutes(app as never)
})

beforeEach(() => {
  db = makeFakeDb({
    project_settings: [{ project_id: P, assistant_enabled: true, assistant_knowledge: null }],
    projects: [{ id: P, name: 'Demo' }],
    sdk_assistant_messages: [],
  })
})

describe('POST /v1/sdk/assistant AI mark', () => {
  it('returns ai_generated and the model, and stores the mark on the assistant row', async () => {
    const res = await app.request('/v1/sdk/assistant', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'How do I change my name?' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; data: Record<string, unknown> }
    expect(body.data).toMatchObject({ kind: 'answer', text: 'Tap Settings, then Profile.', ai_generated: true, model: 'claude-test-model' })

    await vi.waitFor(() => expect(db.tables.sdk_assistant_messages.filter((r) => r.role === 'assistant')).toHaveLength(1))
    const row = db.tables.sdk_assistant_messages.find((r) => r.role === 'assistant')!
    expect(row.model).toBe('claude-test-model')
    expect(row.meta).toMatchObject({ ai_generated: true })
    // The person's own turn is not marked.
    const mine = db.tables.sdk_assistant_messages.find((r) => r.role === 'user')!
    expect((mine.meta as Record<string, unknown>).ai_generated).toBeUndefined()
  })
})

describe('a message above the limit', () => {
  const ask = async (message: string) => {
    const res = await app.request('/v1/sdk/assistant', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }) })
    return { status: res.status, data: ((await res.json()) as { data: Record<string, unknown> }).data }
  }

  it('gets a sentence with the limit, in the shape every widget shows, and reaches no model', async () => {
    const { status, data } = await ask('a'.repeat(2_345))
    expect(status).toBe(200)
    expect(data).toMatchObject({ kind: 'answer', text: 'This message is too long: 2,345 characters, and the limit is 2,000. Shorten it and send it again.', too_long: true })
    expect(data.ai_generated).toBeUndefined()
    expect(db.tables.sdk_assistant_messages).toEqual([])
  })

  it('at the limit is answered', async () => {
    expect((await ask(` ${'a'.repeat(2_000)} `)).data.text).toBe('Tap Settings, then Profile.')
  })
})
