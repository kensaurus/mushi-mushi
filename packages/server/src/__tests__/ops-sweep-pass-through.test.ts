/**
 * pg_cron still posts the Ops alert rules sweep to api-loop, which passes it on to api-more
 * (2026-12-24). The real api-loop index runs here, with only the network replaced.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const ROOT = 'https://ref.supabase.co'
const SIGN_IN = 'Bearer internal-caller-secret-for-this-test'
const ENV: Record<string, string> = { SUPABASE_URL: ROOT, SUPABASE_SERVICE_ROLE_KEY: 'service-role-for-this-test', MUSHI_INTERNAL_CALLER_SECRET: SIGN_IN.slice(7) }

let handler: (req: Request) => Promise<Response> | Response
let sent: Array<{ url: string; signIn: string | null; body: string }>
let answer: () => Response

const post = (headers: Record<string, string> = {}) =>
  handler(new Request(`${ROOT}/api-loop/v1/internal/ops/sweep`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{"trigger":"cron"}' }))

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: typeof handler) => void (handler = h) }
  await import('../../supabase/functions/api-loop/index.ts')
}, 120_000)

beforeEach(() => {
  sent = []
  answer = () => new Response('{"ok":true,"data":{"started":true}}', { status: 202, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), signIn: (init.headers as Headers).get('authorization'), body: await new Response(init.body as BodyInit).text() })
    return answer()
  }))
})

describe('the Ops sweep that pg_cron posts to api-loop', () => {
  it("reaches api-more with the job's own sign-in and body", async () => {
    const res = await post({ authorization: SIGN_IN })
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ ok: true, data: { started: true } })
    expect(sent).toEqual([{ url: `${ROOT}/functions/v1/api-more/v1/internal/ops/sweep`, signIn: SIGN_IN, body: '{"trigger":"cron"}' }])
  })

  it.each([401, 500, 503])("answers api-more's own status %i, once", async (status) => {
    answer = () => new Response('{"ok":false}', { status, headers: { 'content-type': 'application/json' } })
    expect((await post({ authorization: SIGN_IN })).status).toBe(status)
    expect(sent).toHaveLength(1)
  })

  it.each([['no sign-in', {}], ['a wrong one', { authorization: 'Bearer nope' }]])('%s is refused before anything is passed on', async (_name, headers) => {
    const res = await post(headers as Record<string, string>)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Requires valid internal caller token' } })
    expect(sent).toEqual([])
  })
})
