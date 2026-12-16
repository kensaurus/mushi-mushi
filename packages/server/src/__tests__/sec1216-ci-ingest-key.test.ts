/**
 * FILE: packages/server/src/__tests__/sec1216-ci-ingest-key.test.ts
 * PURPOSE: The CI write routes take a project key, and the console's CI key is
 *          a report:write key, the same kind an app ships to its users.
 *          requireCiIngestKey (_shared/ci-ingest-key.ts) refuses a key that is
 *          public: sent by a browser now, ever seen from a browser, or checked
 *          in from an app or web page. A key only CI has used passes; a failed
 *          read of the key's check-ins refuses.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

let requireCiIngestKey: typeof import('../../supabase/functions/_shared/ci-ingest-key.ts').requireCiIngestKey

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  ;({ requireCiIngestKey } = await import('../../supabase/functions/_shared/ci-ingest-key.ts'))
})

type KeyVars = { apiKeyId?: string; browserSeen?: string | null; lastOrigin?: string | null }

function appWith(db: FakeDb, key: KeyVars) {
  const app = new Hono()
  let stored = 0
  app.post(
    '/v1/ingest/metrics',
    async (c, next) => {
      // What apiKeyAuth sets for the key that sent the request.
      c.set('apiKeyId' as never, key.apiKeyId as never)
      c.set('apiKeyBrowserSignals' as never, { browser_seen_at: key.browserSeen ?? null, last_seen_origin: key.lastOrigin ?? null } as never)
      await next()
    },
    requireCiIngestKey(() => db),
    (c) => {
      stored += 1
      return c.json({ ok: true })
    },
  )
  return { app, stored: () => stored }
}

const push = (app: Hono, headers: Record<string, string> = {}) =>
  app.request('/v1/ingest/metrics', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' })

describe('requireCiIngestKey', () => {
  it('lets a key only CI has used push', async () => {
    const db = makeFakeDb({ project_api_key_origins: [{ key_id: 'ci-key', origin_kind: 'server' }] })
    const { app, stored } = appWith(db, { apiKeyId: 'ci-key' })
    expect((await push(app)).status).toBe(200)
    expect(stored()).toBe(1)
  })

  it('refuses the key a web app ships (seen in a browser), even sent from curl', async () => {
    const db = makeFakeDb({ project_api_key_origins: [] })
    const { app, stored } = appWith(db, { apiKeyId: 'web-key', browserSeen: '2026-11-13T04:28:29Z' })
    const res = await push(app)
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('CI_KEY_REQUIRED')
    expect(stored()).toBe(0)
  })

  it('refuses the key a native app ships (an app check-in, no browser signal)', async () => {
    const db = makeFakeDb({ project_api_key_origins: [{ key_id: 'app-key', origin_kind: 'native' }, { key_id: 'app-key', origin_kind: 'server' }] })
    const { app, stored } = appWith(db, { apiKeyId: 'app-key' })
    expect((await push(app)).status).toBe(403)
    expect(stored()).toBe(0)
  })

  it('refuses a request a browser sends, whatever the key', async () => {
    const db = makeFakeDb({ project_api_key_origins: [] })
    const { app, stored } = appWith(db, { apiKeyId: 'ci-key' })
    expect((await push(app, { Origin: 'https://evil.example' })).status).toBe(403)
    expect(stored()).toBe(0)
  })

  describe('time-boxed exemption (project_api_keys.ci_browser_exempt_until)', () => {
    const NOW = Date.parse('2026-12-16T12:00:00Z')
    const appAt = (db: FakeDb, key: KeyVars) => {
      const app = new Hono()
      let stored = 0
      app.post(
        '/v1/ingest/metrics',
        async (c, next) => {
          c.set('apiKeyId' as never, key.apiKeyId as never)
          c.set('apiKeyBrowserSignals' as never, { browser_seen_at: key.browserSeen ?? null, last_seen_origin: null } as never)
          await next()
        },
        requireCiIngestKey(() => db, () => new Date(NOW)),
        (c) => {
          stored += 1
          return c.json({ ok: true })
        },
      )
      return { app, stored: () => stored }
    }
    const keyRow = (until: string | null) => ({ id: 'web-key', ci_browser_exempt_until: until })

    it('lets an exempt browser-seen key push while its window is open', async () => {
      const db = makeFakeDb({ project_api_keys: [keyRow('2026-12-23T12:00:00Z')], project_api_key_origins: [] })
      const { app, stored } = appAt(db, { apiKeyId: 'web-key', browserSeen: '2026-11-13T04:28:29Z' })
      expect((await push(app)).status).toBe(200)
      expect(stored()).toBe(1)
    })

    it('lets an exempt app key push while its window is open', async () => {
      const db = makeFakeDb({ project_api_keys: [keyRow('2026-12-23T12:00:00Z')], project_api_key_origins: [{ key_id: 'web-key', origin_kind: 'native' }] })
      const { app } = appAt(db, { apiKeyId: 'web-key' })
      expect((await push(app)).status).toBe(200)
    })

    it('refuses once the window has passed', async () => {
      const db = makeFakeDb({ project_api_keys: [keyRow('2026-12-16T11:59:59Z')], project_api_key_origins: [] })
      const { app, stored } = appAt(db, { apiKeyId: 'web-key', browserSeen: '2026-11-13T04:28:29Z' })
      expect((await push(app)).status).toBe(403)
      expect(stored()).toBe(0)
    })

    it('refuses a browser-seen key that has no exemption', async () => {
      const db = makeFakeDb({ project_api_keys: [keyRow(null)], project_api_key_origins: [] })
      const { app } = appAt(db, { apiKeyId: 'web-key', browserSeen: '2026-11-13T04:28:29Z' })
      expect((await push(app)).status).toBe(403)
    })

    it('never covers a request a browser sends', async () => {
      const db = makeFakeDb({ project_api_keys: [keyRow('2026-12-23T12:00:00Z')], project_api_key_origins: [] })
      const { app, stored } = appAt(db, { apiKeyId: 'web-key' })
      expect((await push(app, { Origin: 'https://evil.example' })).status).toBe(403)
      expect(stored()).toBe(0)
    })

    it('refuses when the exemption cannot be read', async () => {
      const db = makeFakeDb({ project_api_key_origins: [] }, { failRead: (t) => (t === 'project_api_keys' ? 'pooler reset' : null) })
      const { app, stored } = appAt(db, { apiKeyId: 'web-key', browserSeen: '2026-11-13T04:28:29Z' })
      expect((await push(app)).status).toBe(503)
      expect(stored()).toBe(0)
    })
  })

  it('refuses when the check-ins cannot be read', async () => {
    const db = makeFakeDb({}, { failRead: (t) => (t === 'project_api_key_origins' ? 'pooler reset' : null) })
    const { app, stored } = appWith(db, { apiKeyId: 'ci-key' })
    expect((await push(app)).status).toBe(503)
    expect(stored()).toBe(0)
  })
})

describe('CI write routes', () => {
  const routes = join(__dirname, '../../supabase/functions/api/routes')
  const cases: Array<[string, RegExp]> = [
    ['public.ts', /app\.post\('\/v1\/ingest\/metrics', apiKeyAuth, requireCiIngestKey\(/],
    ['public.ts', /app\.get\('\/v1\/sourcemaps', apiKeyAuth, requireCiIngestKey\(/],
    ['public.ts', /app\.post\('\/v1\/sourcemaps', apiKeyAuth, requireCiIngestKey\(/],
    ['radar.ts', /app\.post\('\/v1\/ingest\/radar', deps\.apiKeyAuth, requireCiIngestKey\(/],
    ['recipe-ingest.ts', /app\.post\('\/v1\/ingest\/recipe', deps\.apiKeyAuth, requireCiIngestKey\(/],
    ['recipe-ingest.ts', /app\.post\('\/v1\/ingest\/recipe\/events', deps\.apiKeyAuth, requireCiIngestKey\(/],
  ]
  for (const [file, pattern] of cases) {
    it(`${file} gates ${pattern.source.match(/v1\\\/[^']+/)?.[0]?.replace(/\\/g, '')}`, () => {
      expect(readFileSync(join(routes, file), 'utf8')).toMatch(pattern)
    })
  }
})
