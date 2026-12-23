/**
 * GET /v1/admin/projects/:id/pr-checks/:checkId/screens: the before and after
 * pictures behind a Mushi check (ADR 0116). Read by members of the check's own
 * app, with links that stop working soon, never a storage path, and in words'
 * place a code for why a page was not compared.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown, members: new Set<string>(), signed: [] as Array<{ paths: string[]; ttl: number }>, gone: new Set<string>() }))
const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {} }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) => c.json({ ok: false, error: { code, message } }, status),
  dbError: (c: { json: (b: unknown, s: number) => unknown }) => c.json({ ok: false, error: { code: 'DB_ERROR' } }, 500),
  userCanAccessProject: async (_db: unknown, _user: string, projectId: string) => ({ allowed: state.members.has(projectId), role: 'member' }),
}))

type Handler = (c: unknown) => Promise<{ status: number; body: { ok: boolean; data?: { headSha: string; pages: Array<Record<string, unknown>> }; error?: { code: string } } }>
const PATH = '/v1/admin/projects/:id/pr-checks/:checkId/screens'
const P = '10000000-0000-4000-8000-000000000001'
const OTHER = '10000000-0000-4000-8000-000000000002'
const CHECK = '20000000-0000-4000-8000-000000000001'
const RUN = '30000000-0000-4000-8000-000000000001'

let handler: Handler
let listHandler: Handler
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const routes = await import('../../supabase/functions/api/routes/pr-checks.ts')
  const noop = () => {}
  routes.registerPrCheckRoutes({ post: noop, put: noop, get: (path: string, ...h: Handler[]) => { if (path === PATH) handler = h.at(-1)!; else if (path.endsWith('/pr-checks')) listHandler = h.at(-1)! } } as never)
})

const surface = (path: string, name: string | null, run_id = RUN) => ({ run_id, project_id: P, path, thumbs: name ? { scorecard: [`${name}/settled.png`, `${name}/early.png`] } : {} })
const screens = (evidence: unknown, more: Record<string, unknown> = {}) => ({ id: 'screens', status: 'not_checked', label: 'Screens', detail: '', evidence, ...more })
const checkRow = (o: Record<string, unknown> = {}) => ({ id: CHECK, project_id: P, head_sha: 'a'.repeat(40), screens_run_id: RUN, checks: [screens({ compared: 1, worst: null, notChecked: [] })], ...o })

function setup(tables: { check?: Record<string, unknown>; surfaces?: unknown[]; runProject?: string }, opts: Parameters<typeof makeFakeDb>[1] = {}) {
  const db = makeFakeDb({ pr_checks: [checkRow(tables.check)], ux_runs: [{ id: RUN, project_id: tables.runProject ?? P }], ux_surfaces: (tables.surfaces ?? []) as never }, opts)
  ;(db as unknown as { storage: unknown }).storage = {
    from: () => ({
      createSignedUrls: async (paths: string[], ttl: number) => {
        state.signed.push({ paths, ttl })
        return { data: paths.map((path) => (state.gone.has(path) ? { path, error: 'Object not found', signedUrl: null } : { path, error: null, signedUrl: `https://storage.test/sig-${paths.indexOf(path)}` })), error: null }
      },
    }),
  }
  state.db = db
}
async function call(id = P, checkId = CHECK) {
  const headers: Record<string, string> = {}
  const c = {
    req: { param: (k: string) => ({ id, checkId } as Record<string, string>)[k] },
    get: () => 'u1',
    header: (k: string, v: string) => { headers[k] = v },
    json: (body: unknown, status = 200) => ({ body, status }),
  }
  return { ...(await handler(c)), headers }
}
const pages = async () => (await call()).body.data!.pages

beforeEach(() => {
  state.members = new Set([P, OTHER])
  state.signed = []
  state.gone = new Set()
})

describe('who may see the pictures', () => {
  it('another app\'s check id is not found, also for a member of both apps', async () => {
    setup({ surfaces: [surface('/__base__/', 'base')] })
    expect(await call(OTHER)).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } })
    expect(state.signed).toEqual([])
  })

  it('a person who is not a member is refused before anything is read', async () => {
    setup({ surfaces: [surface('/__base__/', 'base')] })
    state.members = new Set()
    expect((await call()).status).toBe(404)
    expect(state.signed).toEqual([])
  })

  it('a check that points at another app\'s run shows none of its pictures', async () => {
    setup({ runProject: OTHER, surfaces: [surface('/__base__/', 'base')] })
    expect(await pages()).toEqual([])
    expect(state.signed).toEqual([])
  })

  it('refuses an id that is not one', async () => {
    setup({})
    expect((await call(P, 'x')).status).toBe(400)
  })
})

describe('the list of checks', () => {
  it('says which of the newest checks still have pictures', async () => {
    setup({ surfaces: [surface('/__base__/', 'base')] })
    const read = async () => ((await listHandler({ req: { param: () => P, query: () => undefined }, get: () => 'u1', json: (body: unknown, status = 200) => ({ body, status }) })).body.data as unknown as { checks: Array<{ hasScreens?: boolean }> }).checks
    expect((await read()).map((c) => c.hasScreens)).toEqual([true])
    setup({ surfaces: [surface('/__base__/', null)] })
    expect((await read()).map((c) => c.hasScreens)).toEqual([false])
  })
})

describe('the pages of a check', () => {
  it('a check without a screens run gives an empty list', async () => {
    setup({ check: { screens_run_id: null } })
    expect(await call()).toMatchObject({ status: 200, body: { data: { headSha: 'a'.repeat(40), pages: [] } } })
  })

  it('gives each page before and after, with short links and no storage path', async () => {
    setup({ surfaces: [surface('/__base__/', 'base'), surface('/__head__/', 'head')] })
    const res = await call()
    expect(res.body.data!.pages).toEqual([{ path: '/', before: { url: 'https://storage.test/sig-0' }, after: { url: 'https://storage.test/sig-1' }, worse: false, notCompared: null }])
    expect(state.signed).toEqual([{ paths: [`${P}/${RUN}/scorecard/base/settled.png`, `${P}/${RUN}/scorecard/head/settled.png`], ttl: 900 }])
    expect(JSON.stringify(res.body)).not.toContain('scorecard')
    expect(JSON.stringify(res.body)).not.toContain(RUN)
    expect(res.headers['Cache-Control']).toBe('private, no-store')
  })

  it('puts the pages that got worse first, then the ones not compared, with the reason', async () => {
    const both = (p: string) => [surface(`/__base__${p}`, `b${p.slice(1)}`), surface(`/__head__${p}`, `h${p.slice(1)}`)]
    setup({
      check: { checks: [screens({ compared: 3, worst: { path: '/privacy' }, notChecked: [{ path: '/auth', why: 'side_by_side_disagrees' }] }, { status: 'fail', detail: 'On /privacy, x. Also worse: /terms (9 → 6). 1 not checked: …' })] },
      surfaces: ['/a', '/auth', '/privacy', '/terms'].flatMap(both),
    })
    expect((await pages()).map((p) => [p.path, p.worse, p.notCompared])).toEqual([['/privacy', true, null], ['/terms', true, null], ['/auth', false, 'side_by_side_disagrees'], ['/a', false, null]])
  })

  it('says why each page got worse: every page of a new check, the first one of an older check', async () => {
    const both = (p: string) => [surface(`/__base__${p}`, `b${p.slice(1)}`), surface(`/__head__${p}`, `h${p.slice(1)}`)]
    const surfaces = ['/', '/faq', '/ok'].flatMap(both)
    const whys = async () => Object.fromEntries((await pages()).map((p) => [p.path as string, [p.worse, p.worseWhy]]))
    setup({ surfaces, check: { checks: [screens({ compared: 3, worst: { path: '/' }, worse: [{ path: '/', why: '2 more console errors' }, { path: '/faq', why: 'The score fell from 8 to 5 of 10' }] }, { status: 'fail' })] } })
    expect(await whys()).toEqual({ '/': [true, '2 more console errors'], '/faq': [true, 'The score fell from 8 to 5 of 10'], '/ok': [false, undefined] })
    setup({ surfaces, check: { checks: [screens({ compared: 3, worst: { path: '/', signals: ['2 more console errors', 'it scrolls sideways now'] } }, { status: 'fail', detail: 'On /, x. Also worse: /faq (8 → 5).' })] } })
    expect(await whys()).toEqual({ '/': [true, '2 more console errors; it scrolls sideways now'], '/faq': [true, undefined], '/ok': [false, undefined] })
  })

  it('says when one side was never captured, and when its picture is no longer stored', async () => {
    setup({ surfaces: [surface('/__head__/new', 'n'), surface('/__base__/old', null), surface('/__head__/old', 'o'), surface('/__base__/gone', 'g'), surface('/__head__/gone', 'g2')] })
    state.gone.add(`${P}/${RUN}/scorecard/g/settled.png`)
    const by = Object.fromEntries((await pages()).map((p) => [p.path as string, p]))
    expect(by['/new']).toMatchObject({ before: { missing: 'not_captured' }, notCompared: 'no_base' })
    expect(by['/old']).toMatchObject({ before: { missing: 'not_stored' }, after: { url: expect.any(String) }, notCompared: null })
    expect(by['/gone']).toMatchObject({ before: { missing: 'not_stored' } })
  })

  it('never calls a page compared before the check read it, and a look that ran out of time no longer waits', async () => {
    const surfaces = [surface('/__base__/', 'b'), surface('/__head__/', 'h')]
    setup({ check: { checks: [screens(undefined)] }, surfaces })
    expect((await pages())[0]!.notCompared).toBe('unscored')
    setup({ check: { checks: [screens({ compared: 0, notChecked: [{ path: '/', why: 'comparing' }] }, { advisory: true })] }, surfaces })
    expect((await pages())[0]!.notCompared).toBe('side_by_side_timed_out')
  })

  it('a failed read is an error, never "no pictures"', async () => {
    setup({}, { failRead: (t) => (t === 'ux_surfaces' ? 'boom' : null) })
    expect((await call()).status).toBe(500)
  })
})
