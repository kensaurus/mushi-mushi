/**
 * A legacy BYOK ref that is not vault://<id> is a raw key in the row. It is used
 * only when the deployment opts in with MUSHI_ALLOW_RAW_KEY_REFS=1 (security pass
 * 2026-12-14). Before, it was used whenever SUPABASE_ENV / NODE_ENV did not say
 * production, so a deployment that set neither ran on raw keys (fail open).
 */
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const env = new Map<string, string>()
;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { env: { get: (k: string) => env.get(k) } }

const byok = await import('../../supabase/functions/_shared/byok.ts')

const ORG = '7a7b7991-0000-4000-8000-000000000002'
const P = '10000000-0000-4000-8000-000000000002'
const RAW = 'sk-ant-raw-key-in-the-row'

const db = () =>
  makeFakeDb(
    {
      projects: [{ id: P, organization_id: ORG }],
      organization_members: [],
      byok_keys: [],
      project_settings: [{ project_id: P, byok_anthropic_key_ref: RAW, byok_anthropic_test_status: 'ok' }],
      byok_audit_log: [],
    },
    { rpc: () => null },
  ) as never

describe('raw BYOK key refs', () => {
  it('are refused by default, whatever NODE_ENV / SUPABASE_ENV say', async () => {
    env.clear()
    env.set('NODE_ENV', 'development')
    const keys = await byok.resolveLlmKeys(db(), P, 'anthropic')
    expect(keys.some((k) => k.key === RAW)).toBe(false)
  })

  it('are used only with MUSHI_ALLOW_RAW_KEY_REFS=1', async () => {
    env.clear()
    env.set('MUSHI_ALLOW_RAW_KEY_REFS', 'true')
    expect((await byok.resolveLlmKeys(db(), P, 'anthropic')).some((k) => k.key === RAW)).toBe(false)
    env.set('MUSHI_ALLOW_RAW_KEY_REFS', '1')
    expect((await byok.resolveLlmKeys(db(), P, 'anthropic')).some((k) => k.key === RAW)).toBe(true)
  })
})
