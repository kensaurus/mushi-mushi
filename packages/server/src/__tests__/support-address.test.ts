/**
 * FILE: packages/server/src/__tests__/support-address.test.ts
 * PURPOSE: Where a server sends its people for help (_shared/support.ts): Mushi
 *          Mushi Cloud to its own inbox, a self-hosted server to its
 *          SUPPORT_EMAIL, and without one to whoever runs it or to the public
 *          discussions. Never from somebody else's server to our inbox.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { askSupport, ownSupportEmail, supportHref } from '../../supabase/functions/_shared/support.ts'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const DEPLOY = resolve(__dirname, '../../../../deploy')
const read = (dir: string, path: string) => readFileSync(resolve(dir, path), 'utf8')
const server = (env: Record<string, string>) => vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the support address', () => {
  it('Mushi Mushi Cloud: the product inbox, by its mode or by its project address', () => {
    for (const env of [{ MUSHI_INSTANCE_MODE: 'hosted' }, { SUPABASE_URL: 'https://dxptnwrhwsqckaftyymj.supabase.co' }]) {
      server(env)
      expect(ownSupportEmail()).toBe('kensaurus@gmail.com')
      expect(askSupport()).toBe('email kensaurus@gmail.com')
    }
  })

  it('a server with its own SUPPORT_EMAIL names that one, spaces cut', () => {
    server({ MUSHI_INSTANCE_MODE: 'self-hosted', SUPPORT_EMAIL: ' help@example.test ' })
    expect(askSupport()).toBe('email help@example.test')
    expect(supportHref('Two words')).toBe('mailto:help@example.test?subject=Two%20words')
  })

  it('a self-hosted server without one: whoever runs it, or the public discussions', () => {
    for (const env of [{ MUSHI_INSTANCE_MODE: 'self-hosted' }, { SUPABASE_URL: 'https://abc.supabase.co', SUPPORT_EMAIL: '  ' }, {}]) {
      server(env as Record<string, string>)
      expect(ownSupportEmail()).toBeNull()
      expect(askSupport()).toBe('ask the person who runs this server')
      expect(supportHref('x')).toBe('https://github.com/kensaurus/mushi-mushi/discussions')
    }
  })

  it('every surface asks support.ts, and none names our inbox itself', () => {
    for (const path of [
      'lifecycle-emails/index.ts',
      '_shared/stripe.ts',
      '_shared/billing-rules.ts',
      '_shared/entitlements.ts',
      '_shared/public-diagram-page.ts',
      'api/routes/admin-ops.ts',
      'api/routes/billing-change-plan.ts',
      'api/routes/discovery.ts',
      'api/routes/account-close.ts',
    ]) {
      const src = read(FUNCTIONS, path)
      expect(src, path).toMatch(/ownSupportEmail|askSupport|salesLedStep/)
      expect(src.replace(/^\s*(\/\/|\*).*$/gm, ''), path).not.toContain("kensaurus@gmail.com'")
    }
  })

  it('both Compose files hand SUPPORT_EMAIL to the functions', () => {
    for (const path of ['docker-compose.yml', 'selfhost/docker-compose.mushi.yml']) {
      expect(read(DEPLOY, path), path).toContain('SUPPORT_EMAIL: ${SUPPORT_EMAIL:-}')
    }
  })
})
