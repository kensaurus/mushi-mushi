/**
 * FILE: apps/admin/src/lib/keepCode.test.ts
 * PURPOSE: The installed app keeps one whole version of its code: only files named after their content,
 *          never a page in place of a missing file, and the older version until the new one is complete.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installApp, type FakeCaches } from './__fixtures__/fakeCaches'
import { codeFilesOf, entryOf, keepCode } from './keepCode'

const HOST = 'https://console.example'
const frame = (entry: string) => `<!doctype html><script src="/runtime-config.js"></script><script type="module" crossorigin src="${entry}"></script>`
let caches: FakeCaches
let served: Record<string, { type: string; body: string } | undefined>

beforeEach(() => {
  caches = installApp()
  served = {}
  vi.stubGlobal('fetch', async (input: string) => {
    const hit = served[new URL(input, HOST).pathname] ?? { type: 'text/html', body: served['/']?.body ?? '' }
    return new Response(hit.body, { headers: { 'content-type': hit.type } })
  })
})
afterEach(() => vi.unstubAllGlobals())

const js = (body = 'x') => ({ type: 'text/javascript; charset=utf-8', body })
const page = (entry: string) => ({ type: 'text/html', body: frame(entry) })
const kept = async () => (await (await caches.open('mushi-admin-code-v1')).keys()).map((r) => new URL(r.url).pathname).sort()

describe('the code on the phone', () => {
  it('is this site\'s built files, each once', () => {
    expect(codeFilesOf([`${HOST}/assets/a-1.js`, '/assets/a-1.js', `${HOST}/admin/assets/b-2.css`, `${HOST}/assets/f.woff2`, `${HOST}/v1/admin/reports`, 'https://cdn.example/assets/c.js', `${HOST}/runtime-config.js`], HOST)).toEqual(['/assets/a-1.js', '/admin/assets/b-2.css', '/assets/f.woff2'])
    expect(entryOf(frame('/assets/index-1.js'))).toBe('/assets/index-1.js')
    expect(entryOf('<p>Down</p>')).toBeNull()
  })

  it('is kept whole, and replaced whole by the next version', async () => {
    served = { '/': page('/assets/index-1.js'), '/assets/index-1.js': js(), '/assets/bugs-1.js': js() }
    await keepCode(`${HOST}/`, ['/assets/index-1.js', '/assets/bugs-1.js'], '/assets/index-1.js')
    expect(await kept()).toEqual(['/__mushi_frame', '/assets/bugs-1.js', '/assets/index-1.js'])

    // A file of the new version is missing, and the server answers with the page: the old one stays.
    served = { '/': page('/assets/index-2.js'), '/assets/index-2.js': js() }
    await keepCode(`${HOST}/`, ['/assets/index-2.js', '/assets/bugs-2.js'], '/assets/index-2.js')
    const cache = await caches.open('mushi-admin-code-v1')
    expect(entryOf(await (await cache.match('/__mushi_frame'))!.text())).toBe('/assets/index-1.js')
    expect(await kept()).toContain('/assets/bugs-1.js')
    expect(await kept()).not.toContain('/assets/bugs-2.js')

    served['/assets/bugs-2.js'] = js()
    await keepCode(`${HOST}/`, ['/assets/index-2.js', '/assets/bugs-2.js'], '/assets/index-2.js')
    expect(await kept()).toEqual(['/__mushi_frame', '/assets/bugs-2.js', '/assets/index-2.js'])
  })

  it('is left alone when a newer version is out than the one that runs', async () => {
    served = { '/': page('/assets/index-2.js'), '/assets/index-1.js': js() }
    await keepCode(`${HOST}/`, ['/assets/index-1.js'], '/assets/index-1.js')
    expect(caches.stores.size).toBe(0)
  })
})
