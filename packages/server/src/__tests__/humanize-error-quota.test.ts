/**
 * FILE: humanize-error-quota.test.ts
 * PURPOSE: What a person reads when no AI key could answer (BL-442). The messages are the ones the
 *          real key pool and the real platform route throw (llm-failover.ts), wrapped as fix-worker
 *          wraps them, and both copies of the text are asked: the server's and the console's. A
 *          spent key of the app's own is the person's to act on; Mushi's own keys never are.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { humanizeFixError as server } from '../../supabase/functions/_shared/humanize-error.ts'
import { humanizeFixError as admin } from '../../../../apps/admin/src/lib/humanizeFixError.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/hosted-llm-billing.ts', () => ({
  hostedLlmPreflight: async () => ({ allowed: true }),
  scheduleHostedLlmCharge: () => {},
  providerFromModel: () => 'openai',
  WalletDeniedError: class WalletDeniedError extends Error {},
}))
vi.mock('../../supabase/functions/_shared/ai-sdk.ts', () => ({ NoObjectGeneratedError: { isInstance: () => false } }))

const env: Record<string, string> = {
  ANTHROPIC_API_KEY: 'sk-ant-platform', OPENAI_API_KEY: 'sk-openai-platform', OPENROUTER_API_KEY: 'sk-or-platform',
  KENSAURUS_ROUTES_TOKEN: 'routes-token', MUSHI_LLM_TRANSIENT_MAX_RETRIES: '0',
}
vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } })
const failover = await import('../../supabase/functions/_shared/llm-failover.ts')
const { resetRoutesClient } = await import('../../supabase/functions/_shared/kensaurus-ai-routes-client.ts')
afterAll(() => vi.unstubAllGlobals())

const P = '542b34e0-019e-41fe-b900-7b637717bb86'
const vendor = (status: number, text: string) => Object.assign(new Error(`${status} ${text}`), { status })
const BUSY = vendor(429, 'Too Many Requests')
const LOW_CREDIT = vendor(400, failover.ANTHROPIC_LOW_CREDIT_BODY)
const NO_CREDITS = Object.assign(new Error('Insufficient credits. Add more using https://openrouter.ai/credits'), { status: 402 })
const PAYMENT = vendor(402, 'Payment Required')
const REFUSED = vendor(401, 'invalid x-api-key')
const DOWN = vendor(503, 'upstream connect error')

/** `own` Claude keys of the app; the key pool reads them from byok_keys. */
function fakeDb(own: number) {
  const keys = Array.from({ length: own }, (_, i) => ({
    id: `own-${i}`, provider_slug: 'anthropic', project_id: P, organization_id: null, vault_secret_id: `own-${i}`,
    label: null, priority: i, status: 'active', cooldown_until: null, test_status: 'ok', base_url: null,
  }))
  return {
    from(table: string) {
      const slugs: unknown[] = []
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b: any = {
        select: () => b, eq: () => b, order: () => b, or: () => b, is: () => b, update: () => b,
        in: (col: string, v: unknown[]) => (col === 'provider_slug' && slugs.push(...v), b),
        insert: () => Promise.resolve({ error: null }),
        single: () => Promise.resolve({ data: null, error: null }),
        maybeSingle: () => Promise.resolve({ data: ({ projects: { organization_id: 'org' }, organizations: { ai_provider: 'anthropic' } } as Record<string, unknown>)[table] ?? null, error: null }),
        then: (done: (v: unknown) => void) => done({ data: table === 'byok_keys' ? keys.filter((k) => slugs.includes(k.provider_slug)) : [], error: null }),
      }
      return b
    },
    rpc: (_fn: string, args: { secret_id: string }) => Promise.resolve({ data: `secret-${args.secret_id}`, error: null }),
  } as never
}

/** The text fix-worker stores when every vendor call fails, one error per key in turn. */
async function stored(errors: Error[], own: number, opts: { platform?: boolean } = {}): Promise<string> {
  const left = [...errors]
  const call = async () => { throw left.shift() ?? new Error('asked once more than expected') }
  const err = await failover.withAnthropicOrOpenAi(fakeDb(own), P, call, call, { feature: 'fix', tier: 'fast' }, opts).then(() => null, (e: Error) => e)
  expect(err, String(err?.stack)).toBeInstanceOf(failover.LlmFailoverError)
  expect(left, 'every key was asked').toEqual([])
  return `LLM call failed: ${err!.message}`
}

const QUOTA = 'All configured API keys have hit their quota.'
/** Both copies, with every category fix-worker's categorizeFailure can store beside these texts. */
function read(text: string) {
  const answers = [undefined, 'llm_other_error', ...(/429|rate limit/i.test(text) ? ['llm_rate_limit'] : [])].flatMap((category) =>
    [server, admin].map((h) => {
      const { raw, ...said } = h(text, { category })!
      expect(raw).toBe(text)
      return said
    }))
  for (const a of answers) expect(a).toEqual(answers[0])
  return answers[0]!
}

beforeEach(() => {
  resetRoutesClient()
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    Response.json(String(url).includes('kensaurus-ai-routes')
      ? { candidates: [
          { priority: 1, provider: 'openrouter', model: 'openai/gpt-oss-120b:free', params: {}, provider_state: 'ok' },
          { priority: 2, provider: 'anthropic', model: 'claude-haiku-5-5', params: {}, provider_state: 'ok' },
        ] }
      : {})))
})

describe("the app's own keys", () => {
  it.each([['busy', BUSY], ['Claude credit spent', LOW_CREDIT], ['OpenRouter credit spent', NO_CREDITS], ['402', PAYMENT]])('%s: says the quota is hit and asks for a backup key', async (_what, last) => {
    const text = await stored([REFUSED, last], 2, { platform: false })
    expect(text).toContain('ALL_KEYS_EXHAUSTED')
    expect(read(text)).toMatchObject({ title: QUOTA, action: { label: 'Add backup key' } })
  })

  it.each([['refused', REFUSED], ['vendor down', DOWN]])('the last one %s: not called a quota, although the first was', async (_what, last) => {
    expect(read(await stored([BUSY, last], 2, { platform: false }))).toMatchObject({ title: 'The fix attempt failed.', action: { label: 'Retry' } })
  })
})

describe("Mushi's own keys", () => {
  it.each([
    ['spent, then the vendor is down', [BUSY, DOWN], 0],
    ['spent, then refused', [BUSY, REFUSED], 0],
    ['all spent', [NO_CREDITS, LOW_CREDIT], 0],
    ['all busy', [BUSY, BUSY], 0],
    ["after the app's own key was spent", [LOW_CREDIT, BUSY, DOWN], 1],
  ] as Array<[string, Error[], number]>)('%s: says it is on our side, with Retry and nothing to set up', async (_what, errors, own) => {
    const said = read(await stored(errors, own))
    expect(said).toMatchObject({ title: "Mushi Mushi's own AI could not answer.", severity: 'soft', action: { label: 'Retry', target: { kind: 'retry' } } })
    expect(`${said.title} ${said.hint}`).not.toMatch(/quota|backup|add |your .*keys?\b/i)
  })
})

it('one rate-limited call is still only that', () => {
  expect(read('429 Too Many Requests').title).toBe('The LLM provider rate-limited this request.')
})
