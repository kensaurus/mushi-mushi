/**
 * The key "Connect Lazycow" makes (scope videos:write; ADR 0074, 2026-12-22), through the real auth.ts and the real
 * project access check: it sends, checks, lists and deletes the videos of its own app, reaches no other app (not even
 * another app of the same owner), and opens no other key route.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/setup-funnel.ts', () => ({ emitFunnelEvent: async () => {} }))
;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }

const OWNER = 'c0000000-0000-4000-8000-000000000001'
const ORG = 'a0000000-0000-4000-8000-000000000001'
const A = '1000000a-0000-4000-8000-000000000001'
const B = '1000000b-0000-4000-8000-000000000002'
const VIDEO_B = '2000000b-0000-4000-8000-000000000002'
const BYTES = new TextEncoder().encode('a small file standing in for an MP4')
const sha256 = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex')
const SEND = {
  title: 'Cheezu', app: 'Cheezu', format: 'tall', source: 'lazycow', ref: 'cheezu/social-9x16', take: 1,
  file: { name: 'cheezu.mp4', mime: 'video/mp4', bytes: BYTES.length, sha256: sha256(BYTES), width: 1080, height: 1920, durationMs: 24000 },
}
const voice = (id: string) => ({ id, name: id, group: 'Engine', paid: false, audio: Buffer.from('ID3 a sample').toString('base64') })
const VOICES = { ref: 'x', app: 'Cheezu', lang: 'en', line: 'Hello', current: 'a', options: [voice('a'), voice('b')] }

let app: Hono
let adminOrApiKey: typeof import('../../supabase/functions/_shared/auth.ts').adminOrApiKey
let files: Map<string, Uint8Array>
let n = 0
let raw = ''

/** A fresh key each time: auth.ts remembers a key's row for a moment. */
function seed(scopes: string[]) {
  raw = `mushi_test${n++}` // gitleaks:allow
  const at = '2026-12-22T00:00:00Z'
  files = new Map([[`${B}/videos/${VIDEO_B}.mp4`, BYTES]])
  const keyRow: Row = {
    id: `k${n}`, project_id: A, key_hash: sha256(raw), key_prefix: raw.slice(0, 12), is_active: true, is_org_scoped: false, scopes,
    owner_user_id: OWNER, projects: { name: 'App A' }, last_seen_origin: null, browser_seen_at: null, expires_at: null,
  }
  const video: Row = {
    id: VIDEO_B, project_id: B, title: 'Not yours', app: 'B', format: 'tall', source: 'lazycow', ref: 'b/x', take: 1, storage_path: `${B}/videos/${VIDEO_B}.mp4`,
    bytes: BYTES.length, sha256: sha256('b'), width: 1080, height: 1920, duration_ms: 1000, status: 'ready', created_at: at,
  }
  db = makeFakeDb({
    organizations: [{ id: ORG, name: 'Team', owner_id: OWNER, is_personal: false, created_at: at }],
    organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner', created_at: at }],
    projects: [A, B].map((id) => ({ id, name: id, owner_id: OWNER, organization_id: ORG, created_at: at })),
    project_members: [A, B].map((project_id) => ({ project_id, user_id: OWNER, role: 'owner' })),
    project_api_keys: [keyRow],
    project_videos: [video],
    project_video_voices: [],
  })
  ;(db as unknown as { storage: unknown }).storage = {
    from: () => ({
      createSignedUploadUrl: async (path: string) => ({ data: { signedUrl: `https://files.test/up/${path}` }, error: null }),
      createSignedUrls: async (paths: string[]) => ({ data: paths.map((path) => ({ path, signedUrl: `https://files.test/${path}` })), error: null }),
      download: (path: string) => ({ asStream: async () => (files.has(path) ? { data: new Blob([files.get(path)! as BlobPart]).stream(), error: null } : { data: null, error: { message: 'missing' } }) }),
      remove: async (paths: string[]) => (paths.forEach((p) => files.delete(p)), { data: [], error: null }),
    }),
  }
}

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await app.request(path, { method, headers: { 'X-Mushi-Api-Key': raw, 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: (await res.json()) as { data?: Record<string, never>; error?: { code: string } } }
}
const at = (project: string) => `/v1/admin/projects/${project}/videos`

beforeAll(async () => {
  adminOrApiKey = (await import('../../supabase/functions/_shared/auth.ts')).adminOrApiKey
  const { registerProjectVideoRoutes } = await import('../../supabase/functions/api/routes/project-videos.ts')
  app = new Hono()
  registerProjectVideoRoutes(app as never)
})
beforeEach(() => seed(['videos:write']))

describe('a videos:write key', () => {
  it('sends, checks, lists and deletes a video of its own app', async () => {
    const sent = await call('POST', at(A), SEND)
    expect(sent.status).toBe(201)
    const id = (sent.json.data as unknown as { video: { id: string } }).video.id
    files.set(`${A}/videos/${id}.mp4`, BYTES)
    expect((await call('POST', `${at(A)}/${id}/finalize`)).status).toBe(200)
    const list = await call('GET', at(A))
    expect((list.json.data as unknown as { videos: Array<{ id: string }> }).videos.map((v) => v.id)).toEqual([id])
    expect((await call('DELETE', `${at(A)}/${id}`)).status).toBe(200)
    expect([...files.keys()]).toEqual([`${B}/videos/${VIDEO_B}.mp4`])
  })

  it('sends voices to compare, reads them, picks one and reads the pick back', async () => {
    expect((await call('PUT', `${at(A)}/voices`, VOICES)).status).toBe(200)
    expect((await call('GET', `${at(A)}/voices?ref=x`)).json.data).toMatchObject({ voices: { ref: 'x', pick: null } })
    expect((await call('POST', `${at(A)}/voices/pick`, { ref: 'x', id: 'b' })).status).toBe(200)
    expect((await call('GET', `${at(A)}/voices/picks`)).json.data).toMatchObject({ picks: [{ ref: 'x', pick: 'b' }] })
  })

  it('cannot read, send, finish or delete a video of another app of the same owner', async () => {
    for (const [method, path, body] of [
      ['GET', at(B)],
      ['POST', at(B), SEND],
      ['POST', `${at(B)}/${VIDEO_B}/finalize`],
      ['DELETE', `${at(B)}/${VIDEO_B}`],
      ['PUT', `${at(B)}/voices`, VOICES],
      ['GET', `${at(B)}/voices?ref=x`],
      ['GET', `${at(B)}/voices/picks`],
      ['POST', `${at(B)}/voices/pick`, { ref: 'x', id: 'b' }],
    ] as const) {
      expect(await call(method, path, body), `${method} ${path}`).toMatchObject({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
    }
    // Nor by naming the other app's video under its own.
    expect((await call('POST', `${at(A)}/${VIDEO_B}/finalize`)).status).toBe(404)
    expect((await call('DELETE', `${at(A)}/${VIDEO_B}`)).status).toBe(404)
    expect(db.tables.project_videos).toHaveLength(1)
    expect(files.size).toBe(1)
  })

  it('is refused once revoked, and from a web page', async () => {
    expect((await call('GET', at(A), undefined, { Origin: 'https://app.test' })).status).toBe(403)
    seed(['videos:write'])
    ;(db.tables.project_api_keys as Row[])[0].is_active = false
    expect((await call('GET', at(A))).status).toBe(401)
  })

  it('opens no route that asks for another scope', async () => {
    const other = new Hono()
    const ok = (c: { json: (v: unknown) => Response }) => c.json({ ok: true })
    other.get('/reports', adminOrApiKey() as never, ok as never)
    for (const scope of ['mcp:read', 'mcp:write', 'voice:write', 'runner:write', 'worker:run', 'ops:write', 'fixes:merge', 'fixes:dispatch'] as const) other.get(`/${scope}`, adminOrApiKey({ scope }) as never, ok as never)
    for (const r of other.routes) {
      const res = await other.request(r.path, { headers: { 'X-Mushi-Api-Key': raw } })
      expect(res.status, r.path).toBe(403)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INSUFFICIENT_SCOPE')
    }
  })
})

describe('other keys on the app video routes', () => {
  it('an agent key reads with mcp:read and sends with mcp:write; the SDK key does neither', async () => {
    seed(['mcp:read'])
    expect((await call('GET', at(A))).status).toBe(200)
    expect((await call('POST', at(A), SEND)).status).toBe(403)
    expect((await call('GET', `${at(A)}/voices/picks`)).status).toBe(200)
    expect((await call('PUT', `${at(A)}/voices`, VOICES)).status).toBe(403)
    seed(['mcp:write'])
    expect((await call('POST', at(A), SEND)).status).toBe(201)
    expect((await call('PUT', `${at(A)}/voices`, VOICES)).status).toBe(200)
    seed(['report:write'])
    expect((await call('GET', at(A))).status).toBe(403)
    expect((await call('POST', at(A), SEND)).status).toBe(403)
  })

  it('videos:write can be put on a key in the console', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/project-keys.ts'), 'utf8')
    expect(src).toMatch(/ALLOWED_KEY_SCOPES = \[[^\]]*'videos:write'[^\]]*\]/)
  })
})
