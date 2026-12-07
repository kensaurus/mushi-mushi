/**
 * A deleted file's link can be served from the storage CDN for up to a minute
 * (adoption-research, live, 2026-12-07). removeStoredFiles deletes, then purges
 * the CDN; a failed purge is retried and never undoes the delete. Every delete
 * of a person's or an app's files goes through it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const env: Record<string, string> = { SUPABASE_URL: 'https://ref.supabase.co/', SUPABASE_SERVICE_ROLE_KEY: 'svc' }
vi.stubGlobal('Deno', { env: { get: (k: string) => env[k], toObject: () => env } })
const warn = vi.fn()
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: (...a: unknown[]) => warn(...a), error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
const { removeStoredFiles, purgeStorageCdn } = await import('../../supabase/functions/_shared/storage-remove.ts')

function storage(error: { message: string } | null = null) {
  const removed: string[][] = []
  const db = { storage: { from: () => ({ remove: async (keys: string[]) => (removed.push(keys), error ? { data: null, error } : { data: keys.map((name) => ({ name })), error: null }) }) } }
  return { db: db as never, removed }
}
afterEach(() => { vi.unstubAllGlobals(); vi.stubGlobal('Deno', { env: { get: (k: string) => env[k], toObject: () => env } }); warn.mockReset() })

describe('delete, then purge the CDN', () => {
  it('purges each deleted file, and answers what remove() answered', async () => {
    const { db, removed } = storage()
    const purge = vi.fn(async () => {})
    const r = await removeStoredFiles(db, 'screenshots', ['p/a.png', 'p/b.png'], purge)
    expect(removed).toEqual([['p/a.png', 'p/b.png']])
    expect(purge.mock.calls).toEqual([['screenshots', 'p/a.png'], ['screenshots', 'p/b.png']])
    expect(r).toEqual({ data: [{ name: 'p/a.png' }, { name: 'p/b.png' }], error: null })
  })

  it('a failed delete purges nothing and passes the error on', async () => {
    const purge = vi.fn(async () => {})
    expect(await removeStoredFiles(storage({ message: 'denied' }).db, 'screenshots', ['p/a.png'], purge)).toEqual({ data: null, error: { message: 'denied' } })
    expect(purge).not.toHaveBeenCalled()
  })

  it('more than 20 files: one purge of the whole bucket', async () => {
    const purge = vi.fn(async () => {})
    await removeStoredFiles(storage().db, 'voice-intake', Array.from({ length: 21 }, (_, i) => `p/${i}.webm`), purge)
    expect(purge.mock.calls).toEqual([['voice-intake', null]])
  })
})

describe('the purge call', () => {
  const answers = (...codes: number[]) => {
    const fetch = vi.fn(async () => new Response(null, { status: codes.shift() ?? 200 }))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it('calls the CDN endpoint with the service key, the path encoded part by part', async () => {
    const fetch = answers(200)
    await purgeStorageCdn('screenshots', 'p/a b.png')
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://ref.supabase.co/storage/v1/cdn/screenshots/p/a%20b.png')
    expect(init).toMatchObject({ method: 'DELETE', headers: { apikey: 'svc', Authorization: 'Bearer svc' } })
  })

  it('a 5xx or 429 is retried, up to 3 times, then logged; it never throws', async () => {
    const ok = answers(500, 429, 200)
    await purgeStorageCdn('screenshots', 'p/a.png')
    expect(ok).toHaveBeenCalledTimes(3)
    expect(warn).not.toHaveBeenCalled()
    const bad = answers(503, 503, 503)
    await expect(purgeStorageCdn('screenshots', 'p/a.png')).resolves.toBeUndefined()
    expect(bad).toHaveBeenCalledTimes(3)
    expect(warn).toHaveBeenCalledWith('storage_cdn_purge_failed', expect.objectContaining({ bucket: 'screenshots', attempts: 3 }))
  }, 10_000)

  it('a 4xx is not retried (no CDN here, or nothing cached), and a network error is', async () => {
    expect(answers(404)).toHaveBeenCalledTimes(0)
    const fetch = answers(404)
    await purgeStorageCdn('screenshots', 'p/a.png')
    expect(fetch).toHaveBeenCalledTimes(1)
    const flaky = vi.fn().mockRejectedValueOnce(new TypeError('network')).mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', flaky)
    await purgeStorageCdn('screenshots', 'p/a.png')
    expect(flaky).toHaveBeenCalledTimes(2)
  })

  it('without the server settings it does nothing', async () => {
    const fetch = answers(200)
    vi.stubGlobal('Deno', { env: { get: () => undefined } })
    await purgeStorageCdn('screenshots', 'p/a.png')
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('every delete of a person\'s or an app\'s files purges the CDN', () => {
  const ROOT = resolve(__dirname, '../../supabase/functions')
  const files: Array<{ rel: string; text: string }> = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p) }
      else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) files.push({ rel: relative(ROOT, p).split('\\').join('/'), text: readFileSync(p, 'utf8') })
    }
  }
  walk(ROOT)
  const DIRECT = /storage\??\.from\([^)]*\)\.remove\(/g
  // Files that still call remove() themselves, how often, and why.
  const OWN_REMOVE: Record<string, [number, string]> = {
    '_shared/storage-remove.ts': [2, 'the helper itself, and its doc comment'],
    'api/routes/radar.ts': [1, "advice text for the customer's own app, not a delete"],
    '_shared/radar/repo-scan-core.ts': [1, "advice text for the customer's own app, not a delete"],
    '_shared/radar/supabase-detectors.ts': [1, "advice text for the customer's own app, not a delete"],
    'retention-sweep/index.ts': [4, 'QA evidence and UX captures past their window: app screens, read through links of at most an hour'],
    '_shared/home-thumbnail.ts': [1, "an app's own home-page thumbnail, replaced by a newer one"],
    '_shared/release-kit-db.ts': [2, 'release kit assets the owner replaced or removed: app screens and clips'],
    '_shared/ux-baseline-pin.ts': [2, 'a pinned UX baseline copy, moved within the same bucket'],
  }
  it('no other file deletes storage files itself', () => {
    const found = Object.fromEntries(files.map((f) => [f.rel, (f.text.match(DIRECT) ?? []).length]).filter(([, n]) => (n as number) > 0))
    expect(found).toEqual(Object.fromEntries(Object.entries(OWN_REMOVE).map(([k, [n]]) => [k, n])))
  })

  it('the project-files sweep, report files, erasure, report delete and voice audio use the helper', () => {
    for (const rel of ['_shared/project-files.ts', '_shared/report-objects.ts', 'api/routes/erase-subject.ts', 'api/routes/report-delete.ts', '_shared/voice-intake.ts', '_shared/storage.ts']) {
      expect(files.find((f) => f.rel === rel)!.text, rel).toMatch(/removeStoredFiles\(/)
    }
  })
})
