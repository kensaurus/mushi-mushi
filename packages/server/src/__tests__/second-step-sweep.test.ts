/**
 * FILE: packages/server/src/__tests__/second-step-sweep.test.ts
 * PURPOSE: A person who needs the second step (ADR 0093) gets nothing from a one-step session, on any
 *          route of any api function: every route the manifest says takes a person's session is called on
 *          the real apps, through the real jwtAuth, and must answer 403 MFA_REQUIRED before its handler
 *          runs. A two-step session, and a person who needs no second step, are not stopped by it. When the
 *          rule cannot be read the answer is 503.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const FUNCTIONS = ['api', 'api-ext', 'api-loop', 'api-more', 'api-repo', 'api-work'] as const
type Fn = (typeof FUNCTIONS)[number]
const USER = 'c1000000-0000-4000-8000-0000000000aa'
const ID = 'd1000000-0000-4000-8000-0000000000aa'

const state = vi.hoisted(() => ({ db: null as unknown, created: [] as Array<{ routes: Array<{ method: string; path: string }> }> }))
vi.mock('hono', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono')>()
  class RecordedHono extends actual.Hono {
    constructor(...args: ConstructorParameters<typeof actual.Hono>) {
      super(...args)
      state.created.push(this as never)
    }
  }
  return { ...actual, Hono: RecordedHono }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db, getUserClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureSentry: () => {},
  reportError: vi.fn(),
  reportMessage: vi.fn(),
}))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[k] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})

interface Entry { method: string; path: string; functions: Fn[]; kind: string; auth: string }
const manifest = JSON.parse(readFileSync(resolve(__dirname, '../../../../docs/api-route-manifest.generated.json'), 'utf8')) as { routes: Entry[] }
/**
 * `mushi login`'s own routes take the CLI token a person's approval minted, never a session (cli-auth.ts
 * cliTokenAuth); approving is /v1/cli/auth/device/approve, which is in the sweep.
 */
const isCliTokenRoute = (r: Entry) => r.path.startsWith('/v1/cli/projects')
/** Routes a person's session opens, where the function itself serves them (api's forwards pass the token on). */
const PERSON = manifest.routes.filter((r) => r.kind === 'route' && (r.auth === 'jwt' || r.auth === 'adminOrApiKey') && !isCliTokenRoute(r))
const servedBy = (r: Entry): Fn => (r.functions.length > 1 ? r.functions.find((f) => f !== 'api') ?? 'api' : r.functions[0]!)

const apps = new Map<Fn, Hono>()
let forget: () => void
beforeAll(async () => {
  const env: Record<string, string> = { SUPABASE_URL: 'https://db.test' }
  ;(globalThis as { Deno?: unknown }).Deno = {
    env: { get: (k: string) => env[k], toObject: () => ({ ...env }), has: (k: string) => k in env },
    serve: () => ({ finished: Promise.resolve(), shutdown: async () => {} }),
  }
  ;(globalThis as { EdgeRuntime?: unknown }).EdgeRuntime = { waitUntil: () => {} }
  // Nothing here may leave the process.
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 599 }))
  for (const fn of FUNCTIONS) {
    const from = state.created.length
    await import(resolve(__dirname, `../../supabase/functions/${fn}/index.ts`))
    const app = state.created
      .slice(from)
      .filter((a) => a.routes.some((r) => r.path.startsWith(`/${fn}/`)))
      .sort((a, b) => b.routes.length - a.routes.length)[0]
    apps.set(fn, app as unknown as Hono)
  }
  forget = (await import('../../supabase/functions/_shared/mfa-policy.ts')).forgetMfaRequirement
}, 300_000)

let rule: { data: unknown; error: unknown }
beforeEach(() => {
  forget()
  rule = { data: true, error: null }
  const db = makeFakeDb({}) as unknown as { rpc: (fn: string, args: unknown) => unknown; auth: unknown }
  const rpc = db.rpc.bind(db)
  db.rpc = (fn, args) => (fn === 'user_requires_mfa' ? Promise.resolve(rule) : rpc(fn, args))
  db.auth = { getClaims: async (token: string) => ({ data: { claims: { sub: USER, email: 'p@example.test', role: 'authenticated', aal: token } }, error: null }) }
  state.db = db
})

async function call(r: Entry, aal: string): Promise<{ status: number; code: string | undefined }> {
  const fn = servedBy(r)
  // A segment like `:id{[^/:]+:cancel}` keeps its `:cancel` (A2A action routes).
  const path = r.path
    .replace(/\/:[A-Za-z]+\{[^}]*?(:[a-z]+)\}/g, (_m, action: string) => `/${ID}${action}`)
    .replace(/\/:[A-Za-z]+(\{[^}]*\})?\??/g, `/${ID}`)
    .replace(/\*/g, 'x')
  const res = await apps.get(fn)!.request(`https://api.test/${fn}${path}`, {
    method: r.method,
    headers: { Authorization: `Bearer ${aal}`, 'content-type': 'application/json' },
    ...(['GET', 'HEAD'].includes(r.method) ? {} : { body: '{}' }),
  })
  // A stream or an odd answer is never the refusal: report it as let in.
  if (!(res instanceof Response)) return { status: 0, code: 'NOT_A_RESPONSE' }
  const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null
  return { status: res.status, code: body?.error?.code }
}

describe('a one-step session of a person who needs the second step', () => {
  it('is refused on every route of every api function that takes a session', async () => {
    const let_in: string[] = []
    const perFn: Record<string, number> = {}
    for (const r of PERSON) {
      const out = await call(r, 'aal1')
      perFn[servedBy(r)] = (perFn[servedBy(r)] ?? 0) + 1
      if (out.status !== 403 || out.code !== 'MFA_REQUIRED') let_in.push(`${servedBy(r)} ${r.method} ${r.path} (${r.auth}) -> ${out.status} ${out.code}`)
    }
    console.info('[second-step-sweep] routes refused per function', JSON.stringify(perFn))
    for (const fn of FUNCTIONS) expect(perFn[fn] ?? 0, fn).toBeGreaterThan(10)
    expect(let_in).toEqual([])
  }, 120_000)

  it('cannot use the CLI routes either: they take only the CLI token', async () => {
    const cli = manifest.routes.filter((r) => r.kind === 'route' && isCliTokenRoute(r))
    expect(cli.length).toBeGreaterThan(2)
    for (const r of cli) expect(await call(r, 'aal1'), r.path).toEqual({ status: 401, code: 'INVALID_CLI_TOKEN' })
  })

  it('answers 503, never the data, when the rule cannot be read', async () => {
    rule = { data: null, error: { code: 'XX000', message: 'down' } }
    for (const fn of FUNCTIONS) {
      const r = PERSON.find((x) => servedBy(x) === fn)!
      expect(await call(r, 'aal1'), `${fn} ${r.path}`).toEqual({ status: 503, code: 'MFA_CHECK_UNAVAILABLE' })
    }
  })
})

describe('everyone else', () => {
  const sample = () => FUNCTIONS.flatMap((fn) => PERSON.filter((r) => servedBy(r) === fn && r.method === 'GET').slice(0, 5))
  it('a two-step session is not stopped by it', async () => {
    for (const r of sample()) expect((await call(r, 'aal2')).code ?? '', r.path).not.toMatch(/^MFA_/)
  })
  it('nor is a one-step session of a person with no factor and no such team', async () => {
    rule = { data: false, error: null }
    for (const r of sample()) expect((await call(r, 'aal1')).code ?? '', r.path).not.toMatch(/^MFA_/)
  })
})
