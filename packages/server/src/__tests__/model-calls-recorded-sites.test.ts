/**
 * FILE: packages/server/src/__tests__/model-calls-recorded-sites.test.ts
 * PURPOSE: The health check of the Claude key, the check of a tuned model and
 *          an Ask Mushi stream no provider answered each write their cost row
 *          (the source scan is model-calls-recorded.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
let db: FakeDb
const logged = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const env: Record<string, string> = {}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[level] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'u1')
    await next()
  },
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ tagLangfuseTrace: () => {}, reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/observability.ts', () => ({
  createTrace: () => ({ id: 'trace-1', span: () => ({ end: () => {} }), end: async () => {} }),
  scoreExistingTrace: async () => {},
}))
vi.mock('../../supabase/functions/_shared/telemetry.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  logLlmInvocation: async (_db: unknown, rec: Record<string, unknown>) => {
    logged.push(rec)
    return { error: null }
  },
}))
vi.mock('../../supabase/functions/_shared/byok.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveLlmKey: async () => ({ key: 'sk-test', source: 'byok', hint: 'test' }),
}))
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  withAnthropicOrOpenAi: vi.fn(),
  withPlatformRoute: async () => { throw new Error('every provider refused') },
}))

const fetchMock = vi.fn()
beforeEach(() => {
  logged.length = 0
  for (const k of Object.keys(env)) delete env[k]
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } })
  vi.stubGlobal('fetch', fetchMock.mockReset())
  db = makeFakeDb({ projects: [], organization_members: [], project_members: [], ask_mushi_messages: [], reports: [] })
})
afterEach(() => vi.unstubAllGlobals())

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe('the Claude key health check', () => {
  const probe = async () => {
    env.ANTHROPIC_API_KEY = 'sk-ant-test'
    const { probeIntegration } = await import('../../supabase/functions/_shared/integration-probes.ts')
    return probeIntegration('anthropic', db as never, {}, {})
  }

  it('records its one-token call as the platform’s own', async () => {
    fetchMock.mockResolvedValue(json({ usage: { input_tokens: 8, output_tokens: 1 } }))
    expect((await probe()).status).toBe('ok')
    expect(logged).toHaveLength(1)
    // No project: an app nobody used must not look busy because its key was checked.
    expect(logged[0]).toMatchObject({ functionName: 'integration-health-probe', stage: 'health-check', projectId: null, status: 'success', keySource: 'env', inputTokens: 8, outputTokens: 1, skipHostedBilling: true })
  })

  it('records a refused call as failed, once', async () => {
    fetchMock.mockResolvedValue(json({ error: 'no' }, 401))
    expect((await probe()).status).toBe('down')
    expect(logged.map((r) => r.status)).toEqual(['error'])
  })

  it('records a call that never came back, once', async () => {
    fetchMock.mockRejectedValue(new DOMException('The operation timed out', 'TimeoutError'))
    await probe()
    expect(logged.map((r) => r.status)).toEqual(['timeout'])
  })
})

describe('the check of a tuned model', () => {
  const sample = { description: 'd', user_category: 'bug', user_intent: null }

  it('records an OpenAI prediction with the key it used', async () => {
    const { getAdapter } = await import('../../supabase/functions/_shared/fine-tune-vendor.ts')
    fetchMock.mockResolvedValue(json({ choices: [{ message: { content: '{"category":"bug"}' } }], usage: { prompt_tokens: 40, completion_tokens: 6 } }))
    const out = await getAdapter('openai').predict(db as never, { project_id: P, base_model: 'openai:gpt-4o-mini', fine_tuned_model_id: 'ft:m' } as never, sample as never)
    expect(out.category).toBe('bug')
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ functionName: 'fine-tune', stage: 'validate', projectId: P, primaryModel: 'ft:m', status: 'success', keySource: 'byok', inputTokens: 40, outputTokens: 6 })
  })

  it('records a Bedrock prediction under its base model, without the account in the model’s address', async () => {
    Object.assign(env, { MUSHI_BEDROCK_FINETUNE_ENABLED: '1', AWS_ACCESS_KEY_ID: 'AKIATEST', AWS_SECRET_ACCESS_KEY: 'secret' })
    const { getAdapter } = await import('../../supabase/functions/_shared/fine-tune-vendor.ts')
    fetchMock.mockResolvedValue(json({ completion: '{"category":"bug"}' }))
    await getAdapter('bedrock').predict(db as never, { project_id: P, base_model: 'bedrock:some.model', fine_tuned_model_id: 'arn:aws:bedrock:us-east-1:1:custom-model/x' } as never, sample as never)
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ functionName: 'fine-tune', stage: 'validate', projectId: P, primaryModel: 'some.model', keySource: 'env' })
  })
})

describe('an Ask Mushi stream no provider answered', () => {
  it('is recorded as failed, with the trace it opened', async () => {
    const { registerAskMushiRoutes } = await import('../../supabase/functions/api/routes/ask-mushi.ts')
    const app = new Hono()
    registerAskMushiRoutes(app as never)
    const res = await app.request('/v1/admin/ask-mushi/messages/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] }),
    })
    expect(await res.text()).toContain('LLM_UNAVAILABLE')
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ functionName: 'ask-mushi', stage: 'ask-mushi-stream', status: 'error', langfuseTraceId: 'trace-1' })
  })
})
