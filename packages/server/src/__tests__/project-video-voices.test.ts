/**
 * "Compare voices" for an app video (ADR 0074, second note of 2026-12-22; the /videos/voices routes): what a set may
 * hold, a new set replacing the old one and its pick, picking, who may, and the 60 sets an app keeps.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'

const logged = vi.hoisted(() => [] as unknown[])
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (f: unknown) => f, ensureSentry: () => {} }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const log: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal']) log[level] = (...args: unknown[]) => logged.push(args)
  log.child = () => log
  return { log }
})

import { defaultProjectVideoRouteDeps, registerProjectVideoRoutes } from '../../supabase/functions/api/routes/project-videos.ts'
import { MAX_VOICE_BYTES, MAX_VOICE_SETS } from '../../supabase/functions/_shared/project-video-voices.ts'

const P = '1000000a-0000-4000-8000-000000000001'
const OTHER = '1000000b-0000-4000-8000-000000000002'
const REF = 'cheezu/social-9x16'
const NOW = new Date('2026-12-22T09:00:00.000Z')
const b64 = (...bytes: number[]) => Buffer.from(bytes).toString('base64')
const sized = (n: number) => Buffer.concat([Buffer.from('ID3'), Buffer.alloc(n - 3)]).toString('base64')
const ID3 = b64(0x49, 0x44, 0x33, 4, 0, 0, 0)
const FRAME = b64(0xff, 0xfb, 0x90, 0x64, 0)

let role: string
let now: Date
let db: ReturnType<typeof makeFakeDb>
let app: Hono

function setup(rows: Row[] = [], videos: Row[] = [], opts: Parameters<typeof makeFakeDb>[1] = {}) {
  db = makeFakeDb({ project_video_voices: rows, project_videos: videos }, { uniques: { project_video_voices: ['project_id', 'ref'] }, ...opts })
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
    publicUrl: (u) => u,
    now: () => now,
  })
}

const option = (id: string, over: Record<string, unknown> = {}) => ({ id, name: `Voice ${id}`, group: 'Supertonic', paid: false, audio: ID3, ...over })
const set = (over: Record<string, unknown> = {}) => ({
  ref: REF, app: 'Cheezu', lang: 'ja', line: 'レシートを、ひとつに。', current: 'a',
  options: [option('a'), option('b', { group: 'ElevenLabs', paid: true, audio: FRAME })], ...over,
})
type Answer = { status: number; json: { ok: boolean; data?: any; error?: { code: string; message: string; issues?: unknown } } }
async function call(method: string, path: string, payload?: unknown): Promise<Answer> {
  const res = await app.request(path, { method, ...(payload === undefined ? {} : { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } }) })
  return { status: res.status, json: (await res.json()) as Answer['json'] }
}
const at = (project = P) => `/v1/admin/projects/${project}/videos/voices`
const read = async (ref = REF) => (await call('GET', `${at()}?ref=${encodeURIComponent(ref)}`)).json.data.voices
const rows = () => db.tables.project_video_voices as Row[]

beforeEach(() => {
  role = 'member'
  now = NOW
  logged.length = 0
  setup()
})

describe('voices to compare: send, listen, pick', () => {
  it('keeps a set and gives it back with its audio, and null for a video with none', async () => {
    expect(await call('PUT', at(), set())).toEqual({ status: 200, json: { ok: true, data: { voices: { ref: REF, count: 2, updatedAt: NOW.toISOString() } } } })
    expect(await read()).toEqual({ ...set(), pick: null, pickedAt: null, updatedAt: NOW.toISOString() })
    expect(await read('cheezu/youtube')).toBeNull()
  })

  it('picks a voice, lists the picks without audio, and clears one with null', async () => {
    await call('PUT', at(), set())
    await call('PUT', at(), set({ ref: 'cheezu/youtube', current: null }))
    now = new Date(NOW.getTime() + 60_000)
    expect(await call('POST', `${at()}/pick`, { ref: REF, id: 'b' })).toEqual({ status: 200, json: { ok: true, data: { ref: REF, pick: 'b', pickedAt: now.toISOString() } } })
    const picks = await call('GET', `${at()}/picks`)
    expect(picks.json.data.picks).toHaveLength(2)
    expect(picks.json.data.picks).toEqual(expect.arrayContaining([
      { ref: REF, pick: 'b', pickedAt: now.toISOString(), updatedAt: NOW.toISOString() },
      { ref: 'cheezu/youtube', pick: null, pickedAt: null, updatedAt: NOW.toISOString() },
    ]))
    expect((await read()).pick).toBe('b')
    expect((await call('POST', `${at()}/pick`, { ref: REF, id: null })).json.data).toEqual({ ref: REF, pick: null, pickedAt: null })
    expect((await read()).pick).toBeNull()
  })

  it('a new set takes the place of the old one and clears its pick', async () => {
    await call('PUT', at(), set())
    await call('POST', `${at()}/pick`, { ref: REF, id: 'b' })
    now = new Date(NOW.getTime() + 60_000)
    await call('PUT', at(), set({ options: [option('a'), option('c'), option('d')] }))
    expect(rows()).toHaveLength(1)
    const kept = await read()
    expect(kept).toMatchObject({ pick: null, pickedAt: null, updatedAt: now.toISOString() })
    expect(kept.options.map((o: { id: string }) => o.id)).toEqual(['a', 'c', 'd'])
    // The voice it had is not one of these.
    expect((await call('POST', `${at()}/pick`, { ref: REF, id: 'b' })).status).toBe(400)
  })

  it('refuses a voice that is not in the set (400) and a video without one (404), and changes nothing', async () => {
    await call('PUT', at(), set())
    await call('POST', `${at()}/pick`, { ref: REF, id: 'a' })
    expect(await call('POST', `${at()}/pick`, { ref: REF, id: 'nobody' })).toMatchObject({ status: 400, json: { error: { code: 'VALIDATION_ERROR' } } })
    for (const id of ['a', null]) expect(await call('POST', `${at()}/pick`, { ref: 'cheezu/none', id })).toMatchObject({ status: 404, json: { error: { code: 'NOT_FOUND' } } })
    for (const body of [null, { ref: REF }, { id: 'a' }, { ref: REF, id: '' }]) expect((await call('POST', `${at()}/pick`, body)).status).toBe(400)
    expect((await read()).pick).toBe('a')
  })
})

describe('voices to compare: what a set may hold', () => {
  const one = (over: Record<string, unknown>) => set({ options: [option('a', over), option('b')] })
  it.each([
    ['no ref', set({ ref: ' ' })],
    ['a long ref', set({ ref: 'x'.repeat(121) })],
    ['a long app name', set({ app: 'x'.repeat(81) })],
    ['another language', set({ lang: 'fr' })],
    ['no line', set({ line: '' })],
    ['a long line', set({ line: 'x'.repeat(301) })],
    ['no word on the current voice', set({ current: undefined })],
    ['one voice', set({ options: [option('a')] })],
    ['seventeen voices', set({ options: Array.from({ length: 17 }, (_, i) => option(`v${i}`)) })],
    ['two voices with one id', set({ options: [option('a'), option('a')] })],
    ['a long id', one({ id: 'x'.repeat(301) })],
    ['a long name', one({ name: 'x'.repeat(81) })],
    ['a long group', one({ group: 'x'.repeat(61) })],
    ['no word on the price', one({ paid: undefined })],
    ['no audio', one({ audio: '' })],
    ['audio that is not base64', one({ audio: 'SUQz*AAA' })],
    ['a data link', one({ audio: `data:audio/mpeg;base64,${ID3}` })],
    ['a WAV', one({ audio: Buffer.from('RIFF....WAVE').toString('base64') })],
    ['an AAC', one({ audio: b64(0xff, 0xf1, 0x50, 0x80) })],
    ['a web page', one({ audio: Buffer.from('<html></html>').toString('base64') })],
    ['audio over 90,000 bytes', one({ audio: sized(MAX_VOICE_BYTES + 1) })],
    ['no body', null],
  ])('refuses %s', async (_name, payload) => {
    expect(await call('PUT', at(), payload)).toMatchObject({ status: 400, json: { error: { code: 'VALIDATION_ERROR' } } })
    expect(rows()).toHaveLength(0)
  })

  it('takes 16 voices of exactly 90,000 bytes, and refuses a body far over that', async () => {
    const audio = sized(MAX_VOICE_BYTES)
    const options = Array.from({ length: 16 }, (_, i) => option(`v${i}`, { audio }))
    expect((await call('PUT', at(), set({ options }))).status).toBe(200)
    expect(await call('PUT', at(), set({ ref: 'big', line: 'x'.repeat(2_600_000) }))).toMatchObject({ status: 413, json: { error: { code: 'PAYLOAD_TOO_LARGE' } } })
    expect(rows()).toHaveLength(1)
  })

  it('keeps the audio out of the log and out of the error', async () => {
    const audio = Buffer.from('RIFF secret words in here').toString('base64')
    expect(JSON.stringify((await call('PUT', at(), one({ audio }))).json)).not.toContain(audio)
    setup([], [], { failWrite: () => 'the database is down' })
    const down = await call('PUT', at(), set())
    expect(down).toMatchObject({ status: 500, json: { error: { code: 'DB_ERROR' } } })
    expect(logged.length).toBeGreaterThan(0)
    expect(JSON.stringify(logged)).not.toContain(ID3)
    expect(JSON.stringify(logged)).not.toContain(FRAME)
  })

  it('asks which video', async () => {
    expect((await call('GET', at())).status).toBe(400)
    expect((await call('GET', `${at()}?ref=${'x'.repeat(121)}`)).status).toBe(400)
  })

  it('keeps 60 sets: a video that is gone makes room, else it says to delete one', async () => {
    const kept = (i: number): Row => ({ project_id: P, ...set({ ref: `r${i}` }), pick: null, picked_at: null, updated_at: new Date(NOW.getTime() + i).toISOString() })
    const full = Array.from({ length: MAX_VOICE_SETS }, (_, i) => kept(i))
    const videos = full.map((s) => ({ project_id: P, ref: s.ref }))
    setup([...full], videos)
    expect(await call('PUT', at(), set())).toMatchObject({ status: 400, json: { error: { code: 'TOO_MANY' } } })
    // One it already has is not one more.
    expect((await call('PUT', at(), set({ ref: 'r5' }))).status).toBe(200)
    setup([...full], videos.filter((v) => v.ref !== 'r7' && v.ref !== 'r9'))
    expect((await call('PUT', at(), set())).status).toBe(200)
    expect(rows()).toHaveLength(MAX_VOICE_SETS)
    expect(rows().map((r) => r.ref)).toEqual(expect.arrayContaining([REF, 'r9']))
    expect(rows().some((r) => r.ref === 'r7')).toBe(false)
  })
})

describe('voices to compare: who may', () => {
  const every: Array<[string, string, unknown?]> = [
    ['GET', `?ref=${encodeURIComponent(REF)}`],
    ['GET', '/picks'],
    ['PUT', '', set()],
    ['POST', '/pick', { ref: REF, id: 'a' }],
  ]

  it('asks for a sign-in or a key on every route', async () => {
    app = new Hono()
    registerProjectVideoRoutes(app as never, { ...defaultProjectVideoRouteDeps, getServiceClient: () => db as never })
    for (const [method, path, payload] of every) expect((await call(method, at() + path, payload)).status, `${method} ${path}`).toBe(401)
  })

  it('refuses another team’s app', async () => {
    for (const [method, path, payload] of every) expect((await call(method, at(OTHER) + path, payload)).status, `${method} ${path}`).toBe(403)
    expect(rows()).toHaveLength(0)
  })

  it('lets a viewer listen and pick nothing', async () => {
    await call('PUT', at(), set())
    role = 'viewer'
    expect((await read()).options).toHaveLength(2)
    expect((await call('GET', `${at()}/picks`)).status).toBe(200)
    for (const [method, path, payload] of every.slice(2)) {
      expect(await call(method, at() + path, payload), `${method} ${path}`).toMatchObject({ status: 403, json: { error: { message: expect.stringContaining('Viewers have read-only access') } } })
    }
    expect(rows()[0].pick).toBeNull()
  })

  it('answers an unapplied migration with 409 and its name', async () => {
    const missing = { code: 'PGRST205', message: 'no such table' }
    setup([], [], { failRead: (t) => (t === 'project_video_voices' ? missing : null), failWrite: (t) => (t === 'project_video_voices' ? missing : null) })
    for (const [method, path, payload] of every) {
      expect(await call(method, at() + path, payload), `${method} ${path}`).toMatchObject({ status: 409, json: { error: { code: 'MIGRATION_PENDING', message: expect.stringContaining('20261222140000_project_video_voices') } } })
    }
  })
})
