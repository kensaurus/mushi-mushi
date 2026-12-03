/**
 * FILE: packages/server/src/__tests__/integration-probe-kinds.test.ts
 * PURPOSE: Every routing and ticket card on /integrations/config has a kind
 *          the manual probe route accepts.
 *
 * Why (2026-10-04, QA entry 36): ALL_INTEGRATION_KINDS left out 'linear' and
 * 'vercel', so Test on those cards always got a bare BAD_KIND and no health
 * row was ever written. Vercel had no probe at all.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb } from './__stubs__/fake-query-recorder.ts'

async function load() {
  vi.resetModules()
  vi.stubGlobal('Deno', { env: { get: () => undefined } })
  return import('../../supabase/functions/_shared/integration-probes.ts')
}

afterEach(() => vi.unstubAllGlobals())

describe('ALL_INTEGRATION_KINDS', () => {
  it('includes the console card kinds: platform, fix agent, Linear, routing, Vercel', async () => {
    const { ALL_INTEGRATION_KINDS } = await load()
    for (const kind of [
      'sentry',
      'langfuse',
      'github',
      'cursor_cloud',
      'claude_code_agent',
      'linear',
      'jira',
      'github_issues',
      'pagerduty',
      'vercel',
      'slack',
    ]) {
      expect(ALL_INTEGRATION_KINDS).toContain(kind)
    }
  })
})

describe('vercel probe', () => {
  it('says what is missing instead of failing when no token is saved', async () => {
    const { probeIntegration } = await load()
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const r = await probeIntegration('vercel', {} as never, {}, { project_slug: 'shop' })
    expect(r.status).toBe('unknown')
    expect(r.detail).toMatch(/access token/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('reads a valid token as ok and a rejected one as down', async () => {
    const { probeIntegration } = await load()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
    expect((await probeIntegration('vercel', {} as never, {}, { project_slug: 'shop', access_token: 't' })).status).toBe('ok')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 403 })))
    expect((await probeIntegration('vercel', {} as never, {}, { project_slug: 'shop', access_token: 't' })).status).toBe('down')
  })

  it('names the project when Vercel cannot find it', async () => {
    const { probeIntegration } = await load()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
    const r = await probeIntegration('vercel', {} as never, {}, { project_slug: 'shop', team_slug: 'acme', access_token: 't' })
    expect(r.status).toBe('degraded')
    expect(r.detail).toMatch(/"shop"/)
  })
})

describe('anthropic probe', () => {
  /** projects → organization_id, organizations → ai_provider (ai-provider.ts reads them with two plain selects). */
  function orgDb(aiProvider: 'anthropic' | 'openai') {
    return {
      from: (table: string) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const b: any = {
          select: () => b,
          eq: () => b,
          maybeSingle: async () => ({
            data: table === 'projects' ? { organization_id: 'org-1' } : { ai_provider: aiProvider },
            error: null,
          }),
        }
        return b
      },
    } as never
  }

  async function loadWithClaudeEnv() {
    vi.resetModules()
    vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'ANTHROPIC_API_KEY' ? 'sk-ant-platform' : undefined) } })
    return import('../../supabase/functions/_shared/integration-probes.ts')
  }

  it('sends nothing to Anthropic for an organization that runs AI on OpenAI', async () => {
    const { probeIntegration } = await loadWithClaudeEnv()
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    const r = await probeIntegration('anthropic', orgDb('openai'), {}, {}, 'project-1')
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(r.status).toBe('unknown')
    expect(r.detail).toMatch(/OpenAI/)
  })

  it('still probes the platform Claude key for an organization on Claude', async () => {
    const { probeIntegration } = await loadWithClaudeEnv()
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    const r = await probeIntegration('anthropic', orgDb('anthropic'), {}, {}, 'project-1')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toContain('api.anthropic.com')
    expect(r.status).toBe('ok')
  })
})

describe('manual probe route', () => {
  // Source-level: the Hono app is not booted under vitest.
  const { readFileSync } = require('node:fs') as typeof import('node:fs')
  const { resolve } = require('node:path') as typeof import('node:path')
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/modernization-health-super.ts'), 'utf8')
  const route = src.slice(src.indexOf("app.post('/v1/admin/health/integration/:kind'"), src.indexOf("app.post('/v1/admin/health/integration/:kind'") + 2500)

  it('probes the project the console names, and refuses one the caller cannot read', () => {
    expect(route).toContain("c.req.header('X-Mushi-Project-Id')")
    expect(route).toContain('requested && !accessibleIds.includes(requested)')
    expect(route).toContain('const projectId = requested || accessibleIds[0]')
  })

  it('refuses to guess between several projects when none is named', () => {
    // accessibleIds is a Set union with no ORDER BY, so [0] is arbitrary.
    const guard = route.indexOf('if (!requested && accessibleIds.length > 1)')
    expect(guard).toBeGreaterThan(0)
    expect(route.slice(guard, guard + 250)).toContain("'PROJECT_REQUIRED'")
    expect(guard).toBeLessThan(route.indexOf('const projectId = requested || accessibleIds[0]'))
  })

  it('reads the Slack token column the Slack probe needs', () => {
    expect(route).toContain('slack_bot_token_ref')
  })
})

describe('hourly probe cron', () => {
  const { readFileSync } = require('node:fs') as typeof import('node:fs')
  const { resolve } = require('node:path') as typeof import('node:path')
  const cron = readFileSync(resolve(__dirname, '../../supabase/functions/integration-health-probe/index.ts'), 'utf8')

  it('probes Slack for projects with a bot token or a channel', () => {
    expect(cron).toContain("if (hasSlack(s)) tasks.push({ projectId: s.project_id, kind: 'slack'")
    expect(cron).toContain('slack_bot_token_ref, slack_channel_id')
  })

  it('checks the Claude Code card for an organization on OpenAI even with no Claude key saved', () => {
    expect(cron).toContain("db.from('organizations').select('id, ai_provider').eq('ai_provider', 'openai')")
    expect(cron).toContain('return !!s.claude_api_key_ref || orgOnOpenAi')
    expect(cron).toContain("hasClaudeCodeAgent(s, openAiOrgs.has(projectOrgMap.get(s.project_id) ?? ''))")
  })

  it('looks settings up by project from a map, not a scan per routing row', () => {
    expect(cron).toContain('settingsByProject.get(r.project_id)')
    expect(cron).not.toMatch(/allSettings\.find\(\(s\) => s\.project_id === /)
  })
})

describe('fix agent probes test the key a fix would use (2026-10-30)', () => {
  it("Cursor and Claude Code probe the app's pooled key before the old per-app field", async () => {
    vi.resetModules()
    vi.stubGlobal('Deno', { env: { get: () => undefined } })
    vi.doMock('../../supabase/functions/_shared/byok.ts', () => ({
      resolveLlmKey: async (_db: unknown, _p: string, provider: string, opts: { purpose?: string }) => {
        expect(opts.purpose).toBe('probe')
        return provider === 'cursor' ? { key: 'pooled-cursor', source: 'byok', keyId: 'app-1' } : { key: 'pooled-anthropic' }
      },
      resolveLlmKeys: async () => [],
    }))
    vi.doMock('../../supabase/functions/_shared/settings-secrets.ts', () => ({ dereferenceMaybeVault: async () => 'dead-legacy-key' }))
    const { probeIntegration } = await import('../../supabase/functions/_shared/integration-probes.ts')
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers.Authorization ?? init.headers['x-api-key'])
      return new Response('{"userEmail":"k@example.com"}', { status: 200 })
    }))
    const { db } = createFakeDb(() => ({ data: null }))
    const cursor = await probeIntegration('cursor_cloud', db as never, { cursor_api_key_ref: 'vault://old' } as never, {}, 'p1')
    const claude = await probeIntegration('claude_code_agent', {} as never, { claude_api_key_ref: 'vault://old' } as never, {}, 'p1')
    expect(cursor.status).toBe('ok')
    expect(claude.status).toBe('ok')
    expect(seen).toEqual(['Bearer pooled-cursor', 'pooled-anthropic'])
    vi.doUnmock('../../supabase/functions/_shared/byok.ts')
    vi.doUnmock('../../supabase/functions/_shared/settings-secrets.ts')
  })
})

describe('the Cursor probe tests the key dispatch pays with (2026-12-02)', () => {
  type Key = { key: string; source: 'byok'; keyId: string; shared?: boolean; label?: string }
  async function loadWith(first: Key, pool: Key[]) {
    vi.resetModules()
    vi.stubGlobal('Deno', { env: { get: () => undefined } })
    vi.doMock('../../supabase/functions/_shared/byok.ts', () => ({
      resolveLlmKey: async () => first,
      resolveLlmKeys: async () => pool,
    }))
    return import('../../supabase/functions/_shared/integration-probes.ts')
  }
  afterEach(() => vi.doUnmock('../../supabase/functions/_shared/byok.ts'))

  const shared: Key = { key: 'shared-cursor', source: 'byok', keyId: 'shared-1', shared: true, label: 'Team key' }
  /** An app with an Integrations key; `exhausted` = byok_keys ids Cursor refused for usage. */
  const appDb = (exhausted: string[] = [], legacy = true) =>
    createFakeDb((q) => {
      if (q.table === 'project_settings') return { data: legacy ? { cursor_api_key_ref: 'vault://sec-old' } : null }
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'legacy-cursor' }
      if (q.table === 'byok_keys') return { data: exhausted.map((id) => ({ id })) }
      return { data: null }
    }).db
  const meAs = (refused: string[]) => {
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers.Authorization)
      return refused.includes(init.headers.Authorization)
        ? new Response('{}', { status: 401 })
        : new Response('{"userEmail":"k@example.com"}', { status: 200 })
    }))
    return seen
  }

  it("probes the app's Integrations key before an organization's shared key, as dispatch pays", async () => {
    const { probeIntegration } = await loadWith(shared, [shared])
    const seen = meAs([])
    const r = await probeIntegration('cursor_cloud', appDb() as never, { cursor_api_key_ref: 'vault://sec-old' } as never, {}, 'p1')
    expect(seen).toEqual(['Bearer legacy-cursor'])
    expect(r.status).toBe('ok')
    expect(r.detail).toMatch(/Integrations/)
  })

  it('a refused Integrations key: probes the pool key dispatch then uses, and says which key and why', async () => {
    const { probeIntegration } = await loadWith(shared, [shared])
    const seen = meAs(['Bearer legacy-cursor'])
    const r = await probeIntegration('cursor_cloud', appDb() as never, { cursor_api_key_ref: 'vault://sec-old' } as never, {}, 'p1')
    expect(seen).toEqual(['Bearer legacy-cursor', 'Bearer shared-cursor'])
    expect(r.status).toBe('ok')
    expect(r.detail).toMatch(/"Team key"/)
    expect(r.detail).toMatch(/refused/)
    expect(r.httpStatus).toBe(200)
  })

  it('skips a used-up first key the way dispatch does', async () => {
    const own: Key = { key: 'own-cursor', source: 'byok', keyId: 'own-1', label: 'Own key' }
    const spare: Key = { key: 'spare-cursor', source: 'byok', keyId: 'spare-1', label: 'Spare key' }
    const { probeIntegration } = await loadWith(own, [own, spare])
    const seen = meAs([])
    const r = await probeIntegration('cursor_cloud', appDb(['own-1'], false) as never, {} as never, {}, 'p1')
    expect(seen).toEqual(['Bearer spare-cursor'])
    expect(r.detail).toMatch(/"Spare key"/)
  })
})

describe('Claude Code probe for an organization on OpenAI (2026-11-07)', () => {
  // The fix-worker gets no Claude key when the organization runs AI on OpenAI,
  // so the probe must test the OpenAI key, not the leftover legacy Claude field.
  async function loadOnOpenAi(resolved: { key: string; baseUrl?: string } | null) {
    vi.resetModules()
    vi.stubGlobal('Deno', { env: { get: () => 'platform-anthropic' } })
    const asked: string[] = []
    vi.doMock('../../supabase/functions/_shared/ai-provider.ts', () => ({ aiProviderForProject: async () => 'openai' }))
    vi.doMock('../../supabase/functions/_shared/byok.ts', () => ({
      resolveLlmKey: async (_db: unknown, _p: string, provider: string) => {
        asked.push(provider)
        return provider === 'openai' ? resolved : { key: 'should-not-be-used' }
      },
    }))
    vi.doMock('../../supabase/functions/_shared/settings-secrets.ts', () => ({ dereferenceMaybeVault: async () => 'dead-legacy-key' }))
    const mod = await import('../../supabase/functions/_shared/integration-probes.ts')
    return { ...mod, asked }
  }

  afterEach(() => {
    vi.doUnmock('../../supabase/functions/_shared/ai-provider.ts')
    vi.doUnmock('../../supabase/functions/_shared/byok.ts')
    vi.doUnmock('../../supabase/functions/_shared/settings-secrets.ts')
  })

  it('probes the OpenAI key and reads ok, never sending the legacy Claude key', async () => {
    const { probeIntegration, asked } = await loadOnOpenAi({ key: 'pooled-openai' })
    const calls: Array<[string, string | undefined]> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
      calls.push([url, init.headers.Authorization ?? init.headers['x-api-key']])
      return new Response('{}', { status: 200 })
    }))
    const r = await probeIntegration('claude_code_agent', {} as never, { claude_api_key_ref: 'vault://old' } as never, {}, 'p1')
    expect(r.status).toBe('ok')
    expect(r.detail).toMatch(/OpenAI/)
    expect(asked).toEqual(['openai'])
    expect(calls).toEqual([['https://api.openai.com/v1/models', 'Bearer pooled-openai']])
  })

  it('reads a rejected OpenAI key as down, and a missing one as unknown without a request', async () => {
    let probe = await loadOnOpenAi({ key: 'k', baseUrl: 'https://openrouter.ai/api/v1/' })
    const fetchSpy = vi.fn(async (_url: string) => new Response('{}', { status: 401 }))
    vi.stubGlobal('fetch', fetchSpy)
    const down = await probe.probeIntegration('claude_code_agent', {} as never, {} as never, {}, 'p1')
    expect(down.status).toBe('down')
    expect(down.detail).toMatch(/OpenAI key was rejected/)
    expect(fetchSpy.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/models')

    probe = await loadOnOpenAi(null)
    const none = vi.fn()
    vi.stubGlobal('fetch', none)
    const missing = await probe.probeIntegration('claude_code_agent', {} as never, {} as never, {}, 'p1')
    expect(missing.status).toBe('unknown')
    expect(none).not.toHaveBeenCalled()
  })
})
