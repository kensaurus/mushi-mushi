/**
 * FILE: packages/server/src/__tests__/key-route-limits.test.ts
 * PURPOSE: A key made for one app answers for that app. Every api route that accepts a key states
 *          its limit in fixtures/key-route-limits.ts, and is called here with one app's key: with
 *          that app's own ids, with the other app's, with its app and the other app's rows, and
 *          with its app and the team's rows. The in-memory database has a row of each in every
 *          public table, the others' first, so a missing filter reads them. A route that says
 *          less than it does, or that is not in the list, fails.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { KEY_ROUTE_LIMITS, OWN_KEY_CHECK } from './fixtures/key-route-limits.ts'

const ORG = 'a1000000-0000-4000-8000-0000000000aa'
const OWNER = 'c1000000-0000-4000-8000-0000000000aa'
const MATE = 'c1000000-0000-4000-8000-0000000000bb'
/** App, report, fix and any other row: of the key's app, of the other app. */
const OWN = { person: OWNER, app: 'd1000000-0000-4000-8000-00000000000a', report: 'e1000000-0000-4000-8000-00000000000a', fix: 'f1000000-0000-4000-8000-00000000000a', row: '91000000-0000-4000-8000-00000000000a', slug: 'app-a', mark: 'OWN_APP_TEXT' }
const OTHER = { person: MATE, app: 'd1000000-0000-4000-8000-00000000000b', report: 'e1000000-0000-4000-8000-00000000000b', fix: 'f1000000-0000-4000-8000-00000000000b', row: '91000000-0000-4000-8000-00000000000b', slug: 'app-b', mark: 'OTHER_APP_PRIVATE' }
type Ids = typeof OWN
/** The rows that belong to the whole team; aimed at with the key's own app. */
const TEAM: Ids = { ...OWN, person: 'c1000000-0000-4000-8000-0000000000cc', report: '91000000-0000-4000-8000-0000000000cc', fix: '91000000-0000-4000-8000-0000000000cc', row: '91000000-0000-4000-8000-0000000000cc', slug: 'team-row', mark: 'TEAM_PRIVATE' }

/** The key's owner owns the other app and the team's rows too: a filter by person alone reads these. */
const OTHER_OF_OWNER: Ids = { ...OTHER, person: OWNER, row: '91000000-0000-4000-8000-0000000000bd' }
const TEAM_OF_OWNER: Ids = { ...TEAM, person: OWNER, row: '91000000-0000-4000-8000-0000000000cd' }
const PERSON_COLUMN = /^(user_id|owner_id|owner_user_id|created_by|requested_by|actor_id|actor_user_id)$/

const state = vi.hoisted(() => ({ db: null as unknown, keyed: false }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db, getUserClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (f: unknown) => f, ensureSentry: () => {}, tagLangfuseTrace: () => {} }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[k] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../supabase/functions/_shared/auth.ts')>()
  type Middleware = (c: never, next: () => Promise<void>) => Promise<unknown>
  const seen = (check: Middleware): Middleware => (c, next) => {
    state.keyed = true
    return check(c, next)
  }
  return { ...actual, apiKeyAuth: seen(actual.apiKeyAuth as Middleware), adminOrApiKey: (options?: never) => seen(actual.adminOrApiKey(options) as Middleware) }
})
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next(),
  organizationHasPlanFeature: async () => true,
}))

const NOW = new Date(Date.now() - 3_600_000).toISOString()
const COLUMNS = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/public-columns.json'), 'utf8')) as Record<string, string[]>

/** One row with every column of a table, of one app or of the team. */
function row(table: string, columns: string[], ids: Ids | null): Row {
  const mark = ids?.mark ?? TEAM.mark
  const out: Row = {}
  for (const c of columns) {
    if (c === 'project_id') out[c] = ids?.app ?? null
    else if (/^(organization_id|org_id)$/.test(c)) out[c] = ORG
    else if (/^report_id$|_report_id$/.test(c)) out[c] = ids?.report ?? null
    else if (/^(fix_id|fix_attempt_id|attempt_id)$/.test(c)) out[c] = ids?.fix ?? null
    else if (PERSON_COLUMN.test(c)) out[c] = (ids ?? TEAM).person
    else if (c === 'id' || /_id$/.test(c)) out[c] = ids?.row ?? TEAM.row
    else if (/_ids$/.test(c)) out[c] = [ids?.row ?? TEAM.row]
    else if (/_at$|^ts$|^since$|^until$/.test(c)) out[c] = /revoked|deleted|archived|dismissed|expired|expires|reset|muted|merged|closed|resolved|cancel/.test(c) ? null : NOW
    else if (/^(day|date|week|month)$|_date$|_day$/.test(c)) out[c] = NOW.slice(0, 10)
    else if (/^(is|has|can)_|enabled$|active$|^default$/.test(c)) out[c] = true
    else if (/count$|_n$|points|_usd|_ms$|tokens|priority|position|number|score|total|amount|seconds|bytes|size|_days$|_hours$|_minutes$/.test(c)) out[c] = 7
    else if (/^(metadata|meta|config|payload|settings|context|details|feature_flags|environment)$/.test(c)) out[c] = { note: mark }
    else if (/slug$/.test(c)) out[c] = ids?.slug ?? 'team-row'
    else if (c === 'status') out[c] = 'active'
    else if (c === 'role') out[c] = 'member'
    else if (/url$/.test(c)) out[c] = `https://example.com/${mark}`
    else if (/email$/.test(c)) out[c] = `${mark}@example.com`
    else out[c] = mark
  }
  return out
}

/** The tables a route needs in a certain shape to get past its first checks. */
const app = (ids: Ids): Row => ({ ...row('projects', COLUMNS.projects!, ids), id: ids.app, organization_id: ORG, owner_id: OWNER, name: ids.mark, slug: ids.slug, created_at: NOW })
const SHAPED: Record<string, Row[]> = {
  projects: [app(OTHER), app(OWN)],
  organizations: [{ ...row('organizations', COLUMNS.organizations!, null), id: ORG, owner_id: OWNER, plan_id: 'pro', is_personal: false, billing_mode: 'stripe' }],
  organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner', created_at: NOW }, { organization_id: ORG, user_id: MATE, role: 'member', created_at: NOW }],
  project_members: [{ project_id: OTHER.app, user_id: OWNER, role: 'owner' }, { project_id: OWN.app, user_id: OWNER, role: 'owner' }],
}
/** A made-up key for app A; its owner also has one for the other app and one for the whole account. */
const APP_KEY = 'mushi_test_app_a'
const SCOPES = ['mcp:read', 'mcp:write', 'fixes:dispatch', 'fixes:merge', 'report:write', 'worker:run', 'ops:write', 'voice:write', 'runner:write', 'videos:write']
const keyRow = (id: string, raw: string, projectId: string | null): Row => ({
  id, key_hash: createHash('sha256').update(raw).digest('hex'), key_prefix: 'mushi_test', label: 'x', project_id: projectId, is_org_scoped: projectId === null, allowed_project_ids: null, is_active: true,
  scopes: SCOPES, owner_user_id: OWNER, created_by: OWNER, created_at: NOW, last_seen_at: NOW, last_seen_origin: null, browser_seen_at: null, expires_at: null, revoked_at: null, projects: { name: OWN.mark },
})
SHAPED.project_api_keys = [
  { ...keyRow('92000000-0000-4000-8000-00000000000b', 'mushi_test_app_b', OTHER.app), label: OTHER.mark },
  keyRow('92000000-0000-4000-8000-00000000000a', APP_KEY, OWN.app),
  keyRow('92000000-0000-4000-8000-0000000000cc', 'mushi_test_account', null),
]
/** An AI key belongs to exactly one of an app, a team and a person (byok_keys_one_owner_check). */
const aiKey = (ids: Ids, owner: Row, slug: string): Row => ({ ...row('byok_keys', COLUMNS.byok_keys!, ids), project_id: null, organization_id: null, owner_user_id: null, ...owner, provider_slug: slug, status: 'active', test_status: 'ok', exhausted_until: null, cooldown_until: null })
SHAPED.byok_keys = [
  aiKey(OTHER, { project_id: OTHER.app }, 'firecrawl'),
  aiKey(TEAM, { organization_id: ORG }, 'anthropic'),
  { ...aiKey(TEAM, { owner_user_id: OWNER }, 'openai'), id: '92000000-0000-4000-8000-0000000000dd' },
  aiKey(OWN, { project_id: OWN.app }, 'cursor'),
]
/** The price list is the same for everyone. */
SHAPED.pricing_plans = [{ ...row('pricing_plans', COLUMNS.pricing_plans!, OWN), id: 'pro', active: true }]

const STATUS: Record<string, string> = { reports: 'new', fix_attempts: 'completed', fix_dispatch_jobs: 'queued', qa_stories: 'active', lessons: 'approved', byok_keys: 'active' }

const TABLES: Record<string, Row[]> = { ...SHAPED }
for (const [table, columns] of Object.entries(COLUMNS)) {
  if (TABLES[table]) continue
  const perApp = columns.includes('project_id') || columns.some((c) => /(^|_)(report|fix|attempt|run|story|job|kit|end_user)_id$/.test(c))
  const of = (ids: Ids | null): Row => {
    const r = row(table, columns, ids)
    if (table === 'reports' && ids) r.id = ids.report
    if (table === 'fix_attempts' && ids) r.id = ids.fix
    if (STATUS[table]) r.status = STATUS[table]
    return r
  }
  const ofOwner = columns.some((c) => PERSON_COLUMN.test(c))
  TABLES[table] = perApp
    ? [of(OTHER), ...(ofOwner ? [of(OTHER_OF_OWNER)] : []), ...(columns.includes('organization_id') ? [of(null)] : []), of(OWN)]
    : [of(null), ...(ofOwner ? [of(TEAM_OF_OWNER)] : [])]
}

const foreign = (table: string, r: Row): 'other app' | 'team' | null => {
  if (r.project_id === OTHER.app || (table === 'projects' && r.id === OTHER.app)) return 'other app'
  if (table === 'organizations' || table === 'organization_members' || table === 'projects' || table === 'project_members') return null
  const text = JSON.stringify(r)
  if (text.includes(OTHER.person) || text.includes(OTHER.mark) || text.includes(OTHER.row) || text.includes(OTHER_OF_OWNER.row) || text.includes(OTHER.report) || text.includes(OTHER.fix)) return 'other app'
  return text.includes(TEAM.mark) || text.includes(TEAM.row) || text.includes(TEAM_OF_OWNER.row) || (r.organization_id === ORG && r.project_id == null) ? 'team' : null
}

/** The rows outside the key's app, per table, before any call. */
const FOREIGN = new Map(Object.entries(TABLES).map(([t, list]) => [t, list.filter((r) => foreign(t, r))]))

interface Call { status: number; text: string; read: Set<string>; wrote: Set<string>; asked: Set<string>; hits: string[]; keyed: boolean }

function fill(path: string, app: Ids, rows: Ids): string {
  return path
    .replace(/\/projects\/:[A-Za-z]+/g, `/projects/${app.app}`)
    .replace(/\/(inventory|ci|apps|project)\/:[A-Za-z]+/g, `/$1/${app.app}`)
    .replace(/\/(org|orgs|organizations)\/:[A-Za-z]+/g, `/$1/${ORG}`)
    .replace(/\/reports\/:[A-Za-z]+/g, `/reports/${rows.report}`)
    .replace(/\/fixes\/:[A-Za-z]+/g, `/fixes/${rows.fix}`)
    .replace(/:(pid|projectId|project_id)\b/g, app.app)
    .replace(/:(orgId|org_id|organizationId)\b/g, ORG)
    .replace(/:(reportId|report_id)\b/g, rows.report)
    .replace(/:(fixId|fix_id|attemptId)\b/g, rows.fix)
    .replace(/:(projectSlug|slug|idOrSlug)\b/g, rows.slug)
    .replace(/:stepIndex\b/g, '0')
    // `:id{[^/:]+:cancel}` is an id with a verb behind it.
    .replace(/:[A-Za-z_]+\{\[\^\/:\]\+(?::([a-z]+))?\}/g, (_m, verb?: string) => rows.row + (verb ? `~${verb}` : ''))
    .replace(/:[A-Za-z_]+/g, rows.row)
    .replace('~', ':')
    .replace(/\*$/, 'x')
}
const body = (app: Ids, rows: Ids) => ({
  project_id: app.app, projectId: app.app, project_ids: [app.app], projectIds: [app.app],
  report_id: rows.report, reportId: rows.report, ids: [rows.report], report_ids: [rows.report], reportIds: [rows.report], fix_id: rows.fix, fixId: rows.fix, id: rows.row,
  end_user_id: rows.row, user_id: rows.person, tier_slug: rows.slug, organization_id: ORG, slug: rows.slug,
  input: { reportId: rows.report, projectId: app.app },
  organizationId: ORG, csv: 'kind,external_id,project\nsupabase_project,x,app-a',
  owner: 'acme', year: 2026, month: 12, items: [{ date: '2026-12-01', product: 'actions', sku: 'Actions Linux', quantity: 1, unitType: 'Minutes', grossAmount: 1, discountAmount: 0, netAmount: 1, repositoryName: 'x' }],
  spend_cap_usd: 5, alert_email: 'a@example.com', message: 'x', body: 'x', name: 'x', label: 'x', title: 'x', url: 'https://example.com', enabled: true, value: 'x', status: 'dismissed', question: 'x', reason: 'x', points: 5,
})

const NAMES: Array<[string, string]> = [[OWN.app, 'OWN_APP'], [OTHER.app, 'OTHER_APP_ID'], [ORG, 'ORG'], [OWNER, 'OWNER'], [OTHER.person, 'OTHER_PERSON'], [TEAM.person, 'TEAM_PERSON'], [OTHER.report, 'OTHER_REPORT'], [OTHER.fix, 'OTHER_FIX'], [OTHER.row, 'OTHER_ROW'], [OTHER_OF_OWNER.row, 'OTHER_ROW'], [TEAM_OF_OWNER.row, 'TEAM_ROW'], [TEAM.row, 'TEAM_ROW'], [OWN.row, 'OWN_ROW'], [OWN.report, 'OWN_REPORT'], [OWN.fix, 'OWN_FIX']]
const label = (text: string) => NAMES.reduce((t, [id, name]) => t.replaceAll(id, name), text)
/** Where an answer holds something of the other app or of the team that the request did not name itself. */
function hits(text: string, sent: string): string[] {
  const bad = /OTHER_APP|OTHER_PERSON|OTHER_REPORT|OTHER_FIX|OTHER_ROW|TEAM_PRIVATE|TEAM_PERSON|TEAM_ROW|app-b/g
  const out = new Set<string>()
  const walk = (v: unknown, path: string): void => {
    if (typeof v === 'string') { for (const m of label(v).match(bad) ?? []) if (!sent.includes(m)) out.add(`${path}=${m}`) }
    else if (Array.isArray(v)) v.forEach((x) => walk(x, `${path}[]`))
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { walk(k, `${path}{key}`); walk(x, `${path}.${label(k)}`) }
  }
  try { walk(JSON.parse(text), '') } catch { walk(text, '(text)') }
  return [...out]
}

const pending: Promise<unknown>[] = []
const deadline = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))])

/** They decide who may read, or how often; they answer no rows of an app. */
const ACCESS_FUNCTIONS = /^(project_access_role|mushi_accessible_project_ids|\w+_rate_limit_claim)$/

async function call(on: Hono, method: string, path: string, app: Ids | null, rows: Ids, skipped: string[] = []): Promise<Call> {
  const read = new Set<string>()
  const wrote = new Set<string>()
  const touched = new Set<string>()
  const db = makeFakeDb({}, { autoId: true, rpc: () => [] })
  // A table is copied when a route first asks for it, joins included.
  db.tables = new Proxy({} as Record<string, Row[]>, {
    get: (have, t: string) => {
      if (!have[t] && TABLES[t]) have[t] = structuredClone(TABLES[t])
      if (have[t]) touched.add(t)
      return have[t]
    },
  })
  const from = db.from.bind(db)
  db.from = ((table: string) => {
    const q = from(table) as unknown as { op: string; finish: (rows: Row[]) => unknown; matches: () => Row[] }
    const finish = q.finish.bind(q)
    q.finish = (found) => {
      if (q.op === 'select') for (const r of found) { const f = foreign(table, r); if (f) read.add(table) }
      return finish(found)
    }
    return q
  }) as never
  state.db = db
  state.keyed = false
  let status = 0
  let text = ''
  const url = `${fill(path, app ?? OWN, rows)}?userId=${rows.row}${app ? `&project_id=${app.app}` : ''}`
  const sent: Record<string, unknown> = skipped.reduce((b, k) => (delete b[k], b), body(app ?? OWN, rows) as Record<string, unknown>)
  try {
    const res = await deadline((async () => {
      const r = await on.request(url, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Mushi-Api-Key': APP_KEY, ...(app ? { 'X-Mushi-Project-Id': app.app } : {}) },
        body: method === 'GET' ? undefined : JSON.stringify(sent),
      })
      return { status: r.status, text: await r.text() }
    })(), /[/:]s(tream|ubscribe\})$/.test(path) && method === 'GET' ? 400 : 2_000)
    if (res === 'timeout') status = 504
    else ({ status, text } = res)
  } catch (err) {
    status = 599
    text = String(err)
  }
  // A strict body: once more without the fields it does not know.
  const unknown = status === 400 && skipped.length === 0 ? /Unrecognized key\(s\) in object: ([^"\\]+)/.exec(text) : null
  if (unknown) return call(on, method, path, app, rows, [...unknown[1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!))
  for (let i = 0; i < 5 && pending.length; i++) await deadline(Promise.allSettled(pending.splice(0)), 500)
  // The app's own audit log may name the id that was asked for.
  for (const t of touched) {
    const was = FOREIGN.get(t) ?? []
    const now = (db.tables[t] ?? []).filter((r) => foreign(t, r) && !(t === 'audit_logs' && r.project_id === OWN.app && !was.some((o) => o.id === r.id)))
    if (JSON.stringify(now) !== JSON.stringify(was)) wrote.add(t)
  }
  // Database functions asked about the team, the key's owner or another app without naming the key's app.
  const asked = new Set(db.rpcCalls.filter((r) => {
    const args = JSON.stringify(r.args)
    return !ACCESS_FUNCTIONS.test(r.fn) && !args.includes(OWN.app) && /ORG|OWNER|OTHER|TEAM/.test(label(args))
  }).map((r) => r.fn))
  return { status, text, read, wrote, asked, hits: hits(text, label(url + JSON.stringify(sent))), keyed: state.keyed }
}

/** Registered by their parent module with its deps (ci.ts, work.ts). */
const SUB_REGISTERED = new Set(['registerCiJobDebugRoutes', 'registerCodeAuditCollapseRoutes', 'registerWorkStatusRoutes'])
const api = new Hono()
api.onError((_err, c) => c.text('Internal Server Error', 500))
const loadFailures: string[] = []

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  ;(globalThis as { EdgeRuntime?: unknown }).EdgeRuntime = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
  const dir = resolve(__dirname, '../../supabase/functions/api/routes')
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.includes('.test.')).sort()) {
    try {
      const mod = (await import(resolve(dir, file))) as Record<string, unknown>
      for (const [name, register] of Object.entries(mod)) {
        if (!/^register\w*Routes?$/.test(name) || typeof register !== 'function' || SUB_REGISTERED.has(name)) continue
        try { (register as (a: unknown) => void)(api) } catch (err) { loadFailures.push(`${file}#${name}: ${String(err).slice(0, 120)}`) }
      }
    } catch (err) { loadFailures.push(`${file}: ${String(err).slice(0, 120)}`) }
  }
}, 240_000)
afterAll(() => vi.unstubAllGlobals())

const answered = (k: Call) => k.status >= 200 && k.status < 300

it('every route that accepts a key keeps to the limit it states', async () => {
  expect(loadFailures).toEqual([])
  const wrong: string[] = []
  const keyed = new Set<string>()
  const done = new Set<string>()
  for (const r of api.routes) {
    const key = `${r.method} ${r.path}`
    if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(r.method) || done.has(key)) continue
    done.add(key)
    const own = await call(api, r.method, r.path, null, OWN)
    if (!own.keyed) continue
    keyed.add(key)
    const limit = KEY_ROUTE_LIMITS[key]
    if (!limit) {
      wrong.push(`${key}: accepts a key and states no limit. Add it to fixtures/key-route-limits.ts.`)
      continue
    }
    const calls = [own, await call(api, r.method, r.path, OTHER, OTHER), await call(api, r.method, r.path, OWN, OTHER), await call(api, r.method, r.path, OWN, TEAM)]
    const wrote = [...new Set(calls.flatMap((k) => [...k.wrote]))]
    if (wrote.length > 0) wrong.push(`${key}: changes rows outside the key's app: ${wrote.join(', ')}`)
    const showed = [...new Set(calls.flatMap((k) => k.hits))]
    if (showed.length > 0 && !limit.team) wrong.push(`${key}: shows what is not the key's app: ${showed.join(', ')}`)
    // Aimed at the other app, a route may say first that the app is out of reach.
    const refuses = calls.every((k, i) => (i === 1 ? /^40[34]$/.test(String(k.status)) : k.status === 403 && /KEY_IS_FOR_ONE_APP|NEEDS_ACCOUNT_KEY/.test(k.text)))
    if (limit.limit === 'refused') {
      if (limit.seen === 'handler' ? calls.some(answered) : !refuses) wrong.push(`${key}: does not refuse the key of one app: ${calls.map((k) => k.status).join(' ')}`)
      continue
    }
    if (refuses) wrong.push(`${key}: refuses the key of one app. State it as refused.`)
    else {
      const [mine, others] = [calls[0]!.status, calls[1]!.status]
      const seen = calls.some(answered) ? 'answer' : [403, 404].includes(others) && ![403, 404].includes(mine) ? 'other app refused' : 'handler'
      const stated = limit.seen ?? 'answer'
      if (seen !== stated) wrong.push(`${key}: stated as "${stated}", but the calls (${calls.map((k) => k.status).join(' ')}) show "${seen}".${seen === 'handler' ? ' Read the handler, then list it under READ_BY_HAND.' : ''}`)
    }
    const reads = [...new Set(calls.filter((k) => ![401, 403, 404].includes(k.status)).flatMap((k) => [...k.read]))].sort()
    const unstated = reads.filter((t) => !limit.team && !limit.uses?.includes(t))
    if (unstated.length > 0) wrong.push(`${key}: reads rows outside the key's app: ${unstated.join(', ')}. Filter them, or state in uses what they are for.`)
    const asked = [...new Set(calls.filter((k) => ![401, 403, 404].includes(k.status)).flatMap((k) => [...k.asked]))]
    const unstatedAsk = asked.filter((f) => !limit.team && !limit.uses?.includes(f))
    if (unstatedAsk.length > 0) wrong.push(`${key}: asks a database function about more than the key's app: ${unstatedAsk.join(', ')}. Name the app, or state in uses what it is for.`)
  }
  for (const key of Object.keys(KEY_ROUTE_LIMITS)) if (!keyed.has(key)) wrong.push(`${key}: is in the list, but no route accepts a key there.`)
  expect(wrong).toEqual([])
}, 1_800_000)

it('no other file looks a key up by itself', () => {
  const root = resolve(__dirname, '../../supabase/functions')
  const files = (readdirSync(root, { recursive: true }) as string[]).map((f) => f.replaceAll('\\', '/')).filter((f) => f.endsWith('.ts') && !f.includes('.test.'))
  const looks = files.filter((f) => /key_hash=eq\.|\.eq\('key_hash'/.test(readFileSync(resolve(root, f), 'utf8'))).sort()
  expect(looks).toEqual(Object.keys(OWN_KEY_CHECK).sort())
})
