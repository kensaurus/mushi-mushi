/**
 * FILE: packages/server/src/__tests__/sdk-assistant-platform-key.test.ts
 * PURPOSE: The in-app assistant (POST /v1/sdk/assistant) answers end users'
 *          questions on the project's own AI key. Mushi's own key is used only
 *          when the project turned on `assistant_use_platform_key` (off by
 *          default, ADR 0096), and never while the hourly cap cannot be
 *          checked (fails closed). With no key to use, the route answers 503
 *          ASSISTANT_NEEDS_KEY. That `platform: false` really keeps Mushi's key
 *          out is proven in openrouter-privacy.test.ts.
 */
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

class LlmFailoverError extends Error {
  constructor(public code: string) {
    super(`LLM failover: ${code}`)
    this.name = 'LlmFailoverError'
  }
}

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  rpcError: null as null | { message: string },
  ownKey: false,
  routed: [] as Array<{ platform?: boolean } | undefined>,
  audits: [] as unknown[],
  updates: [] as unknown[],
}))

function fakeDb() {
  return {
    from(table: string) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const q: any = {
        select: () => q,
        eq: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: async () => (table === 'project_settings' ? { data: h.settings, error: null } : { data: { name: 'App' }, error: null }),
        insert: () => ({ then: (fn: (r: { error: null }) => void) => fn({ error: null }) }),
        upsert: async (row: unknown) => (h.updates.push(row), { error: null }),
      }
      return q
    },
    rpc: async () => ({ error: h.rpcError }),
  }
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => fakeDb() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ tagLangfuseTrace: () => {}, reportError: vi.fn() }))
vi.mock('../../supabase/functions/_shared/observability.ts', () => ({
  createTrace: () => ({ id: 't', span: () => ({ end: () => {} }), end: async () => {} }),
}))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ logLlmInvocation: async () => {} }))
vi.mock('../../supabase/functions/_shared/llm-cost.ts', () => ({ priceLlmCall: async () => ({ costUsd: 0 }) }))
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', () => ({
  verifyEndUserToken: async () => null,
  MUSHI_USER_TOKEN_HEADER: 'X-Mushi-User-Token',
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async (...a: unknown[]) => void h.audits.push(a) }))
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({ projectHasOwnLlmKey: async () => h.ownKey }))
vi.mock('../../supabase/functions/api/helpers.ts', () => ({ projectConfigDenied: async () => null }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', 'p1')
    c.set('userId', 'u1')
    await next()
  }
  return { apiKeyAuth: pass, jwtAuth: pass }
})
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  LlmFailoverError,
  withAnthropicOrOpenAi: async (_db: unknown, _p: string, _a: unknown, _o: unknown, _r: unknown, opts?: { platform?: boolean }) => {
    h.routed.push(opts)
    if (!h.ownKey && opts?.platform !== true) throw new LlmFailoverError('NO_KEYS_CONFIGURED')
    return {
      result: { object: { kind: 'answer', text: 'Hi', steps: [], question: '', options: [] }, usage: { promptTokens: 1, completionTokens: 1 } },
      usedProvider: 'openai',
      fallbackUsed: false,
      keySource: h.ownKey ? 'byok' : 'env',
    }
  },
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerSdkAssistantRoutes } = await import('../../supabase/functions/api/routes/sdk-assistant.ts')
  app = new Hono()
  registerSdkAssistantRoutes(app as never)
})
beforeEach(() => {
  h.settings = { assistant_enabled: true }
  h.rpcError = null
  h.ownKey = false
  h.routed = []
  h.audits = []
  h.updates = []
})

const ask = () => app.request('/v1/sdk/assistant', { method: 'POST', body: JSON.stringify({ message: 'How do I export?' }), headers: { 'content-type': 'application/json' } })

describe('the size of a question', () => {
  const LIMIT = 256 * 1024
  const send = (body: unknown) => app.request('/v1/sdk/assistant', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  /** Characters of three bytes: the largest a text of this length can be on the wire. */
  const text = (n: number) => 'あ'.repeat(n)
  const turn = (summary: string) => ({ message: text(2_000), threadId: null, context: { route: '/orders', title: 'Orders', summary, filters: { status: 'open' }, selection: { kind: 'order', id: 'o1', label: 'Order 1' } } })

  it('the longest question and page text the assistant uses are answered', async () => {
    h.ownKey = true
    const res = await send(turn(text(6_000)))
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ kind: 'answer', text: 'Hi' })
  })

  it('up to the limit a longer page text is answered too; over it the answer is 413 and no model is asked', async () => {
    h.ownKey = true
    const bytes = (body: unknown) => new TextEncoder().encode(JSON.stringify(body)).byteLength
    const room = LIMIT - bytes(turn(''))
    expect(bytes(turn('a'.repeat(room)))).toBe(LIMIT)
    expect((await send(turn('a'.repeat(room)))).status).toBe(200)
    h.routed = []
    const res = await send(turn('a'.repeat(room + 1)))
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({ ok: false, error: { code: 'PAYLOAD_TOO_LARGE', message: 'This request is too large. At most 256 KB can be sent here.' } })
    expect(h.routed).toEqual([])
  })
})

describe('SDK assistant and Mushi\'s own AI key', () => {
  it('off by default: no own key answers 503 ASSISTANT_NEEDS_KEY, never on Mushi\'s key', async () => {
    const res = await ask()
    expect(res.status).toBe(503)
    expect((await res.json()).error.code).toBe('ASSISTANT_NEEDS_KEY')
    expect(h.routed).toEqual([{ platform: false }])
  })

  it("the project's own key answers with the setting off", async () => {
    h.ownKey = true
    const res = await ask()
    expect(res.status).toBe(200)
    expect(h.routed).toEqual([{ platform: false }])
  })

  it('turned on: Mushi\'s key may answer', async () => {
    h.settings = { assistant_enabled: true, assistant_use_platform_key: true }
    const res = await ask()
    expect(res.status).toBe(200)
    expect(h.routed).toEqual([{ platform: true }])
  })

  it('the cap cannot be checked: Mushi\'s key is not used (503), the own key still answers', async () => {
    h.settings = { assistant_enabled: true, assistant_use_platform_key: true }
    h.rpcError = { message: 'function scoped_rate_limit_claim does not exist' }
    const res = await ask()
    expect(res.status).toBe(503)
    expect((await res.json()).error.code).toBe('ASSISTANT_UNAVAILABLE')
    expect(h.routed).toEqual([{ platform: false }])

    h.ownKey = true
    expect((await ask()).status).toBe(200)
  })

  it('the cap reached answers 429 before any model call', async () => {
    h.rpcError = { message: 'rate_limit_exceeded' }
    expect((await ask()).status).toBe(429)
    expect(h.routed).toEqual([])
  })

  it('the console reads and writes the toggle, and the change is audited', async () => {
    h.settings = { assistant_enabled: true, assistant_use_platform_key: true }
    const got = await (await app.request('/v1/admin/projects/p1/assistant')).json()
    expect(got.data).toMatchObject({ usePlatformKey: true, hasOwnKey: false })
    const put = await app.request('/v1/admin/projects/p1/assistant', { method: 'PUT', body: JSON.stringify({ usePlatformKey: false }), headers: { 'content-type': 'application/json' } })
    expect(put.status).toBe(200)
    expect(h.updates[0]).toMatchObject({ project_id: 'p1', assistant_use_platform_key: false })
    expect(h.audits[0]).toEqual(expect.arrayContaining([expect.objectContaining({ usePlatformKey: false })]))
  })
})
