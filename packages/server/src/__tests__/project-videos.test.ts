/**
 * App videos (ADR 0074, 2026-12-22; routes/project-videos.ts): who may read and send them, the limits, the same
 * file sent twice, a finished upload checked by size and hash, and a delete that takes the file with it.
 */
import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (f: unknown) => f, ensureSentry: () => {} }))

import { defaultProjectVideoRouteDeps, registerProjectVideoRoutes, type ProjectVideoRouteDeps } from '../../supabase/functions/api/routes/project-videos.ts'
import { MAX_PROJECT_VIDEOS, MAX_UNFINISHED, UNFINISHED_MS } from '../../supabase/functions/_shared/project-videos.ts'

const P = '1000000a-0000-4000-8000-000000000001'
const OTHER = '1000000b-0000-4000-8000-000000000002'
const NOW = new Date('2026-12-22T09:00:00.000Z')
const BYTES = new TextEncoder().encode('a small file standing in for an MP4')
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const uuid = (n: number) => `2000000a-0000-4000-8000-${String(n).padStart(12, '0')}`

let files: Map<string, Uint8Array>
let removeFails: boolean
let role: string
let db: ReturnType<typeof makeFakeDb>
let app: Hono

function row(n: number, over: Row = {}): Row {
  return {
    id: uuid(n), project_id: P, title: `Video ${n}`, app: 'Cheezu', format: 'tall', source: 'lazycow', ref: 'cheezu/social-9x16', take: null,
    storage_path: `${P}/videos/${uuid(n)}.mp4`, bytes: 10, sha256: sha(new Uint8Array([n])), width: 1080, height: 1920, duration_ms: 24000,
    status: 'ready', created_at: new Date(NOW.getTime() - n * 60_000).toISOString(), ...over,
  }
}

let read: number
/** A stored file as Storage streams it: a few bytes at a time, and only when asked for. */
function pieces(bytes: Uint8Array, size = 7): ReadableStream<Uint8Array> {
  let at = 0
  return new ReadableStream({
    pull(c) {
      if (cut !== null && at >= cut) return c.error(new Error('connection lost'))
      if (at >= bytes.length) return c.close()
      c.enqueue(bytes.slice(at, at + size))
      read = at += size
    },
  }, { highWaterMark: 0 })
}
let cut: number | null

function setup(rows: Row[] = [], opts: Parameters<typeof makeFakeDb>[1] = {}, over: Partial<ProjectVideoRouteDeps> = {}) {
  files = new Map(rows.map((r) => [r.storage_path as string, new Uint8Array([1])]))
  db = makeFakeDb({ project_videos: rows }, { uniques: { project_videos: ['project_id', 'sha256'] }, ...opts })
  ;(db as unknown as { storage: unknown }).storage = {
    from: (bucket: string) => {
      expect(bucket).toBe('release-kits')
      return {
        createSignedUploadUrl: async (path: string) => ({ data: { signedUrl: `http://internal/upload/${path}?token=t`, path }, error: null }),
        createSignedUrls: async (paths: string[], ttl: number) => ({ data: paths.map((path) => ({ path, signedUrl: `http://internal/read/${path}?ttl=${ttl}` })), error: null }),
        // Only as a stream: a whole video in memory ends the function (546).
        download: (path: string) => ({
          asStream: async () => (files.has(path) ? { data: pieces(files.get(path)!), error: null } : { data: null, error: { message: 'Object not found' } }),
        }),
        remove: async (paths: string[]) => {
          if (removeFails) return { data: null, error: { message: 'storage is down' } }
          paths.forEach((p) => files.delete(p))
          return { data: paths.map((name) => ({ name })), error: null }
        },
      }
    },
  }
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'u1')
    await next()
  }
  app = new Hono()
  registerProjectVideoRoutes(app as never, {
    getServiceClient: () => db as never,
    readAuth: pass as never,
    writeAuth: pass as never,
    callerCanAccessProject: (async (_c: unknown, _d: unknown, _u: string, id: string) => (id === P ? { allowed: true, role } : { allowed: false, role: null })) as never,
    publicUrl: (u) => u.replace('http://internal', 'https://files.test'),
    now: () => NOW,
    ...over,
  })
}

const body = (over: Record<string, unknown> = {}, file: Record<string, unknown> = {}) => ({
  title: 'Cheezu in 24 seconds', app: 'Cheezu', format: 'tall', source: 'lazycow', ref: 'cheezu/social-9x16', take: 2,
  file: { name: 'cheezu.mp4', mime: 'video/mp4', bytes: BYTES.length, sha256: sha(BYTES), width: 1080, height: 1920, durationMs: 24000, ...file },
  ...over,
})
type Answer = { status: number; json: { ok: boolean; data?: any; error?: { code: string; message: string } } }
async function call(method: string, path: string, payload?: unknown): Promise<Answer> {
  const res = await app.request(path, { method, ...(payload === undefined ? {} : { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } }) })
  return { status: res.status, json: (await res.json()) as Answer['json'] }
}
const at = (project = P) => `/v1/admin/projects/${project}/videos`
const rows = () => db.tables.project_videos as Row[]

beforeEach(() => {
  removeFails = false
  cut = null
  read = 0
  role = 'member'
  setup()
})

describe('app videos: send, check, show', () => {
  it('reserves, takes the file, checks it and lists it with a signed link', async () => {
    const sent = await call('POST', at(), body())
    expect(sent.status).toBe(201)
    const { video, upload } = sent.json.data
    expect(upload).toEqual({ url: `https://files.test/upload/${P}/videos/${video.id}.mp4?token=t`, method: 'PUT', headers: { 'Content-Type': 'video/mp4' } })
    expect(video).toMatchObject({ status: 'pending', url: null, take: 2 })
    // Not in the list until its file is checked.
    expect((await call('GET', at())).json.data).toEqual({ videos: [] })

    files.set(`${P}/videos/${video.id}.mp4`, BYTES)
    const done = await call('POST', `${at()}/${video.id}/finalize`)
    expect(done.status).toBe(200)
    const list = (await call('GET', at())).json.data.videos
    expect(list).toEqual([{
      id: video.id, title: 'Cheezu in 24 seconds', app: 'Cheezu', format: 'tall', ref: 'cheezu/social-9x16', take: 2, source: 'lazycow',
      width: 1080, height: 1920, durationMs: 24000, bytes: BYTES.length, status: 'ready', createdAt: NOW.toISOString(),
      url: `https://files.test/read/${P}/videos/${video.id}.mp4?ttl=3600`,
    }])
    expect(done.json.data.video).toEqual(list[0])
  })

  it('the same file again: a ready one comes back with nothing to upload, an unfinished one gets a new link', async () => {
    const first = (await call('POST', at(), body())).json.data
    const again = await call('POST', at(), body({ title: 'A better title' }))
    expect(again.status).toBe(201)
    expect(again.json.data.video).toMatchObject({ id: first.video.id, title: 'A better title' })
    expect(again.json.data.upload.url).toContain(first.video.id)

    files.set(`${P}/videos/${first.video.id}.mp4`, BYTES)
    await call('POST', `${at()}/${first.video.id}/finalize`)
    const third = await call('POST', at(), body())
    expect(third.status).toBe(200)
    expect(third.json.data).toMatchObject({ video: { id: first.video.id, status: 'ready' }, upload: null })
    expect(rows()).toHaveLength(1)
    // Finalizing a ready video again changes nothing.
    expect((await call('POST', `${at()}/${first.video.id}/finalize`)).json.data.video.id).toBe(first.video.id)
  })

  it('refuses a file that is missing, another size or another hash, and does not keep the wrong file', async () => {
    const { video } = (await call('POST', at(), body())).json.data
    const path = `${P}/videos/${video.id}.mp4`
    const finalize = () => call('POST', `${at()}/${video.id}/finalize`)
    expect(await finalize()).toMatchObject({ status: 409, json: { error: { code: 'ASSET_REFUSED', message: 'The file is not uploaded yet.' } } })
    files.set(path, BYTES.slice(1))
    expect(await finalize()).toMatchObject({ status: 409, json: { error: { message: `The uploaded file is ${BYTES.length - 1} bytes, not the ${BYTES.length} declared.` } } })
    expect(files.has(path)).toBe(false)
    files.set(path, Uint8Array.from(BYTES, (b) => b ^ 1))
    expect(await finalize()).toMatchObject({ status: 409, json: { error: { code: 'ASSET_REFUSED' } } })
    expect(files.has(path)).toBe(false)
    expect((await call('GET', at())).json.data.videos).toEqual([])
    // The right file still finishes it.
    files.set(path, BYTES)
    expect((await finalize()).status).toBe(200)
  })

  it('takes the new name Lazycow has for a video that is here, and nothing else', async () => {
    const mine = row(1, { sha256: sha(BYTES), title: 'Cheezu' })
    const byHand = row(2, { sha256: 'd'.repeat(64), title: 'My cut', source: 'upload' })
    setup([mine, byHand])
    const again = await call('POST', at(), body({ title: 'One roll, start to finish', format: 'wide' }))
    expect(again.json.data).toMatchObject({ upload: null, video: { id: uuid(1), title: 'One roll, start to finish', format: 'tall', createdAt: mine.created_at } })
    // A file added by hand keeps its name, and adding Lazycow's file by hand does not rename it.
    await call('POST', at(), body({ title: 'Lazycow says' }, { sha256: 'd'.repeat(64) }))
    await call('POST', at(), body({ title: 'video-final-2', source: 'upload' }))
    expect((await call('GET', at())).json.data.videos.map((x: { title: string }) => x.title)).toEqual(['One roll, start to finish', 'My cut'])
  })

  it('stops reading a file that is longer than declared', async () => {
    const { video } = (await call('POST', at(), body())).json.data
    const path = `${P}/videos/${video.id}.mp4`
    files.set(path, new Uint8Array(BYTES.length * 100))
    expect(await call('POST', `${at()}/${video.id}/finalize`)).toMatchObject({ status: 409, json: { error: { message: `The uploaded file is longer than the ${BYTES.length} bytes declared.` } } })
    expect(read).toBeLessThan(BYTES.length * 2)
    expect(files.has(path)).toBe(false)
  })

  it('keeps the file when reading it breaks off, so asking again finishes it', async () => {
    const { video } = (await call('POST', at(), body())).json.data
    const path = `${P}/videos/${video.id}.mp4`
    files.set(path, BYTES)
    cut = 14
    expect((await call('POST', `${at()}/${video.id}/finalize`)).status).toBeGreaterThanOrEqual(500)
    expect(files.has(path)).toBe(true)
    cut = null
    expect((await call('POST', `${at()}/${video.id}/finalize`)).status).toBe(200)
  })

  it('lists newest first', async () => {
    setup([row(3), row(1), row(2), row(4, { status: 'pending' })])
    expect((await call('GET', at())).json.data.videos.map((v: { title: string }) => v.title)).toEqual(['Video 1', 'Video 2', 'Video 3'])
  })

  it('deletes the file with the row, and keeps the row when the file would not go', async () => {
    setup([row(1)])
    removeFails = true
    expect((await call('DELETE', `${at()}/${uuid(1)}`)).status).toBe(500)
    expect(rows()).toHaveLength(1)
    removeFails = false
    expect(await call('DELETE', `${at()}/${uuid(1)}`)).toMatchObject({ status: 200, json: { data: { removed: true } } })
    expect(rows()).toHaveLength(0)
    expect(files.size).toBe(0)
    expect((await call('DELETE', `${at()}/${uuid(1)}`)).status).toBe(404)
  })
})

describe('app videos: limits', () => {
  it.each([
    ['no title', body({ title: '  ' })],
    ['a long title', body({ title: 'x'.repeat(121) })],
    ['a long app name', body({ app: 'x'.repeat(81) })],
    ['an unknown format', body({ format: 'round' })],
    ['an unknown source', body({ source: 'elsewhere' })],
    ['a long ref', body({ ref: 'x'.repeat(121) })],
    ['a negative take', body({ take: -1 })],
    ['another file type', body({}, { mime: 'video/webm' })],
    ['over 100 MB', body({}, { bytes: 100 * 1024 * 1024 + 1 })],
    ['over two minutes', body({}, { durationMs: 120_001 })],
    ['a hash that is not one', body({}, { sha256: 'abc' })],
    ['no body', null],
  ])('refuses %s', async (_name, payload) => {
    expect(await call('POST', at(), payload)).toMatchObject({ status: 400, json: { error: { code: 'VALIDATION_ERROR' } } })
    expect(rows()).toHaveLength(0)
  })

  it('takes 100 MB, two minutes and no take number', async () => {
    const r = await call('POST', at(), body({ take: undefined }, { bytes: 100 * 1024 * 1024, durationMs: 120_000 }))
    expect(r.status).toBe(201)
    expect(r.json.data.video.take).toBeNull()
  })

  it('keeps 60 ready videos and says to delete one, at the start and at the end of an upload', async () => {
    const full = Array.from({ length: MAX_PROJECT_VIDEOS }, (_, i) => row(i + 1))
    setup([...full, row(99, { status: 'pending', sha256: sha(BYTES), bytes: BYTES.length })])
    files.set(`${P}/videos/${uuid(99)}.mp4`, BYTES)
    const finish = await call('POST', `${at()}/${uuid(99)}/finalize`)
    expect(finish).toMatchObject({ status: 400, json: { error: { code: 'TOO_MANY' } } })
    const start = await call('POST', at(), body({}, { sha256: 'c'.repeat(64) }))
    expect(start).toMatchObject({ status: 400, json: { error: { code: 'TOO_MANY' } } })
    expect(start.json.error!.message).toMatch(/already has 60 videos.*Delete one/)
    // A file it already has is not one more.
    expect((await call('POST', at(), body({}, { sha256: full[0].sha256 }))).json.data.upload).toBeNull()
  })

  it('clears uploads that were never finished after a day, and holds at most 20 open ones', async () => {
    const stale = row(1, { status: 'pending', created_at: new Date(NOW.getTime() - UNFINISHED_MS - 1).toISOString() })
    const open = Array.from({ length: MAX_UNFINISHED }, (_, i) => row(i + 2, { status: 'pending' }))
    setup([stale, ...open])
    expect(await call('POST', at(), body())).toMatchObject({ status: 400, json: { error: { code: 'TOO_MANY' } } })
    expect(rows().some((r) => r.id === stale.id)).toBe(false)
    expect(files.has(stale.storage_path as string)).toBe(false)
    expect(rows()).toHaveLength(MAX_UNFINISHED)
  })
})

describe('app videos: who may', () => {
  const every: Array<[string, string, unknown?]> = [
    ['GET', ''],
    ['POST', '', body()],
    ['POST', `/${uuid(1)}/finalize`],
    ['DELETE', `/${uuid(1)}`],
  ]

  it('asks for a sign-in or a key on every route', async () => {
    app = new Hono()
    registerProjectVideoRoutes(app as never, { ...defaultProjectVideoRouteDeps, getServiceClient: () => db as never })
    for (const [method, path, payload] of every) expect((await call(method, at() + path, payload)).status, `${method} ${path}`).toBe(401)
  })

  it('refuses another team’s app, and never reaches another app’s video through your own', async () => {
    setup([row(1, { project_id: OTHER, storage_path: `${OTHER}/videos/${uuid(1)}.mp4` })])
    for (const [method, path, payload] of every) expect((await call(method, at(OTHER) + path, payload)).status, `${method} ${path}`).toBe(403)
    expect((await call('GET', at())).json.data.videos).toEqual([])
    expect((await call('POST', `${at()}/${uuid(1)}/finalize`)).status).toBe(404)
    expect((await call('DELETE', `${at()}/${uuid(1)}`)).status).toBe(404)
    expect(rows()).toHaveLength(1)
    expect(files.size).toBe(1)
  })

  it('lets a viewer watch and change nothing', async () => {
    setup([row(1)])
    role = 'viewer'
    expect((await call('GET', at())).json.data.videos).toHaveLength(1)
    for (const [method, path, payload] of every.slice(1)) {
      expect(await call(method, at() + path, payload), `${method} ${path}`).toMatchObject({ status: 403, json: { error: { message: expect.stringContaining('Viewers have read-only access') } } })
    }
    expect(rows()).toHaveLength(1)
  })

  it('answers bad ids with 400 and an unapplied migration with 409, not a 500', async () => {
    expect((await call('GET', at('not-an-id'))).status).toBe(400)
    expect((await call('DELETE', `${at()}/nope`)).status).toBe(400)
    setup([], { failRead: () => ({ code: 'PGRST205', message: 'no such table' }) })
    expect(await call('GET', at())).toMatchObject({ status: 409, json: { error: { code: 'MIGRATION_PENDING' } } })
    expect(await call('POST', at(), body())).toMatchObject({ status: 409, json: { error: { code: 'MIGRATION_PENDING' } } })
    setup([], { failRead: () => 'the database is down' })
    const down = await call('GET', at())
    expect(down).toMatchObject({ status: 500, json: { error: { code: 'DB_ERROR' } } })
    expect(down.json.error!.message).not.toContain('database is down')
  })
})
