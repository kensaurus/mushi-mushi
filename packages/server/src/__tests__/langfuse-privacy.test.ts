/**
 * FILE: packages/server/src/__tests__/langfuse-privacy.test.ts
 * PURPOSE: Langfuse Cloud has no server-side masking, so observability.ts
 *          scrubs and caps every text before it leaves: span metadata (nested
 *          objects too), the error text (status_message attribute and the
 *          OTLP status), and score comments. With no host set, traces go to
 *          the Japan region (ADR 0097). Uses the real PII scrubber.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn() }))

const env: Record<string, string | undefined> = { LANGFUSE_SECRET_KEY: 'sk', LANGFUSE_PUBLIC_KEY: 'pk' }
;(globalThis as unknown as { Deno: unknown }).Deno = { env: { get: (k: string) => env[k] } }

const { createTrace, scoreExistingTrace } = await import('../../supabase/functions/_shared/observability.ts')
const { platformLangfuseHost, LANGFUSE_DEFAULT_HOST } = await import('../../supabase/functions/_shared/langfuse-host.ts')

const EMAIL = 'jane.doe@example.com'
const TOKEN = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'
let calls: Array<{ url: string; body: string }>
beforeEach(() => {
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body) })
    return new Response('{}', { status: 200 })
  }))
})
afterEach(() => vi.unstubAllGlobals())
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('nothing personal or secret reaches Langfuse', () => {
  it('scrubs span metadata (nested too), the error text and the OTLP status message', async () => {
    const trace = createTrace('t', { projectId: 'p1', note: `from ${EMAIL}` })
    trace.span('s').end({
      model: 'gpt-6-luna',
      error: `provider echoed ${EMAIL} and ${TOKEN}`,
      detail: { who: EMAIL, nested: { key: TOKEN } },
    })
    await flush()
    await trace.end()
    const sent = calls.map((c) => c.body).join('\n')
    expect(sent).not.toContain(EMAIL)
    expect(sent).not.toContain(TOKEN)
    expect(sent).toContain('[REDACTED_EMAIL]')
    // The trace id and the ISO completion time pass unchanged.
    expect(sent).toContain(trace.id)
    expect(sent).toMatch(/completedAt","value":\{"stringValue":"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"/)
  })

  it('ids and model names reach Langfuse unchanged', async () => {
    const projectId = '1000000a-0000-4000-8000-000000000000'
    const reportId = '3f2a9c1e-7b4d-4e8a-9c3f-123456789012'
    const trace = createTrace('t', { projectId, reportId })
    trace.span('s').end({ model: 'claude-haiku-4.5', keyId: reportId })
    await flush()
    await trace.end()
    const sent = calls.map((c) => c.body).join('
')
    expect(sent).toContain(projectId)
    expect(sent).toContain(reportId)
    expect(sent).toContain('claude-haiku-4.5')
    expect(sent).not.toContain('REDACTED_CC')
  })

  it('scrubs and caps score comments', async () => {
    await scoreExistingTrace('trace-1', 'helpful', 1, `${EMAIL} ${'x'.repeat(2000)}`)
    const body = JSON.parse(calls[0].body) as { comment: string }
    expect(body.comment).not.toContain(EMAIL)
    expect(body.comment.length).toBeLessThanOrEqual(500)
  })

  it('caps long text', async () => {
    const trace = createTrace('t')
    trace.span('s').end({ error: 'e'.repeat(5000), blob: 'b'.repeat(5000) })
    await flush()
    const spans = JSON.parse(calls[0].body).resourceSpans[0].scopeSpans[0].spans as Array<{
      attributes: Array<{ key: string; value: { stringValue?: string } }>
      status: { message?: string }
    }>
    const longest = Math.max(...spans[0].attributes.map((a) => a.value.stringValue?.length ?? 0))
    expect(longest).toBeLessThanOrEqual(1000)
    expect(spans[0].status.message!.length).toBeLessThanOrEqual(500)
  })
})

describe('Langfuse region', () => {
  it('defaults to Japan when no host is set', () => {
    expect(LANGFUSE_DEFAULT_HOST).toBe('https://jp.cloud.langfuse.com')
    expect(platformLangfuseHost(() => undefined)).toBe('https://jp.cloud.langfuse.com')
    expect(platformLangfuseHost((n) => (n === 'LANGFUSE_BASE_URL' ? 'https://cloud.langfuse.com/' : undefined))).toBe('https://cloud.langfuse.com')
  })

  it('the tracer sends to the Japan region with no host set', async () => {
    await scoreExistingTrace('trace-1', 'helpful', 1)
    expect(calls[0].url).toBe('https://jp.cloud.langfuse.com/api/public/scores')
  })
})
