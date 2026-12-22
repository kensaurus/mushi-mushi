/**
 * Report 7e8b054a, on real Postgres (PGlite): the server's review of a dropped folder. The driver's
 * own queries run here: a small client turns each filter it sends into the SQL PostgREST would run,
 * and answers rows as PostgREST does (row_to_json, so times read +00:00). What must hold:
 *   - of two drivers that read the same row, one gets the check;
 *   - the grouping moves updated_at in the middle of a step, and the step still owns the check;
 *   - a stop during a step wins, and the step's late save changes nothing;
 *   - the minute tick (20261222120000) wakes for a review, and for an upload only once it is 15 minutes old.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { newUploadReview, type UploadReviewProgress } from '../../supabase/functions/_shared/upload-review.ts'

vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: null }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({ callerCanAccessProject: null, dbError: null, jsonError: null }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})

const sql = (file: string) => readFileSync(resolve(__dirname, '../../supabase/migrations', file), 'utf8')
const P = '1a000000-0000-4000-8000-000000000000'
const RUN = '00000000-0000-4000-8000-000000000001'

let pg: PGlite
let driver: typeof import('../../supabase/functions/api/routes/ux-upload-review.ts')

/** `current_progress->>token` as PostgREST reads it: a key, not SQL. */
const column = (path: string) => {
  const m = /^(\w+)(?:->>(\w+))?$/.exec(path)
  if (!m) throw new Error(`unexpected column ${path}`)
  return m[2] ? `${m[1]}->>'${m[2]}'` : m[1]!
}

/** The part of supabase-js the driver uses, run as SQL. */
function client(db: PGlite) {
  const from = (table: string) => {
    const args: unknown[] = []
    const where: string[] = []
    const order: string[] = []
    let set: Record<string, unknown> | null = null
    let head = false
    let single = false
    let tail = ''
    const arg = (v: unknown) => `$${args.push(v !== null && typeof v === 'object' ? JSON.stringify(v) : v)}`
    const run = async () => {
      try {
        const filter = where.length ? ` where ${where.join(' and ')}` : ''
        if (set) {
          const cols = Object.entries(set).map(([k, v]) => `${k} = ${arg(v)}`)
          const { rows } = await db.query<{ row: unknown }>(`update public.${table} t set ${cols.join(', ')}${filter} returning row_to_json(t) as row`, args)
          return { data: rows.map((r) => r.row), error: null }
        }
        if (head) {
          const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from public.${table}${filter}`, args)
          return { data: null, count: rows[0]!.n, error: null }
        }
        const { rows } = await db.query<{ row: unknown }>(`select row_to_json(t) as row from public.${table} t${filter}${order.length ? ` order by ${order.join(', ')}` : ''}${tail}`, args)
        return { data: single ? (rows[0]?.row ?? null) : rows.map((r) => r.row), error: null }
      } catch (err) {
        return { data: null, error: { message: String(err) } }
      }
    }
    const q = {
      select: (_c: string, o?: { head?: boolean }) => ((head = !!o?.head), q),
      update: (v: Record<string, unknown>) => ((set = v), q),
      eq: (k: string, v: unknown) => (where.push(`${column(k)} = ${arg(v)}`), q),
      is: (k: string, _v: null) => (where.push(`${column(k)} is null`), q),
      not: (k: string, _op: string, _v: null) => (where.push(`${column(k)} is not null`), q),
      order: (k: string, o?: { ascending?: boolean; nullsFirst?: boolean }) => (order.push(`${column(k)}${o?.ascending === false ? ' desc' : ''}${o?.nullsFirst ? ' nulls first' : ''}`), q),
      limit: (n: number) => ((tail = ` limit ${n}`), q),
      maybeSingle: () => ((single = true), q),
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => run().then(ok, bad),
    }
    return q
  }
  return { from, rpc: async () => ({ data: 0, error: null }) }
}

/** The scorecard's routes, as far as the row goes: a score is saved, the grouping moves updated_at, the close sets the status. */
function scorecard(on: { score?: (key: string) => Promise<void>; group?: () => Promise<void> } = {}) {
  const calls: string[] = []
  const own = async (path: string, body: unknown, method = 'POST') => {
    if (path.endsWith('/score')) {
      const key = (body as { facts: { key: string } }).facts.key
      calls.push(key)
      await on.score?.(key)
      await pg.query(`update public.ux_surfaces set score = 6, status = 'baseline', note = null where surface_key = $1`, [key])
    } else if (path.endsWith('/group')) {
      calls.push('group')
      await pg.query(`update public.ux_runs set findings = '[]', updated_at = now() + interval '1 second'`)
      await on.group?.()
    } else if (method === 'PUT') {
      calls.push(`close ${(body as { status: string }).status}`)
      await pg.query(`update public.ux_runs set status = $1, updated_at = now()`, [(body as { status: string }).status])
    }
    return { ok: true, data: {} }
  }
  return { calls, deps: { ownAs: () => own, background: () => null } }
}

const reviewing = (over: Partial<UploadReviewProgress> = {}) => ({ ...newUploadReview({ app: 'Shop', viewport: '390x844', token: 'first' }), phase: 'reviewing' as const, ...over })
const put = async (screens: number, progress: unknown = reviewing()) => {
  await pg.exec('delete from public.ux_surfaces; delete from public.ux_runs')
  await pg.query(`insert into public.ux_runs (id, project_id, local_run_id, created_by, current_progress, counts) values ($1, $2, '20261222-090000-ab12', $2, $3, $4)`, [RUN, P, JSON.stringify(progress), JSON.stringify({ pages: screens })])
  for (let i = 1; i <= screens; i++) await pg.query(`insert into public.ux_surfaces (run_id, surface_key, label, facts, thumbs) values ($1, $2, $2, $3, '{"scorecard":["s/settled.png"]}')`, [RUN, `s${i}`, JSON.stringify({ key: `s${i}` })])
}
const status = async () => (await pg.query<{ status: string; token: string }>(`select status, current_progress->>'token' as token from public.ux_runs`)).rows[0]!

beforeAll(async () => {
  driver = await import('../../supabase/functions/api/routes/ux-upload-review.ts')
  pg = new PGlite()
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema mushi;
    create table public.ux_runs (id uuid primary key, project_id uuid, local_run_id text, kind text not null default 'scorecard', status text not null default 'running', created_by uuid,
      started_at timestamptz not null default now(), updated_at timestamptz not null default now(), finished_at timestamptz, error text, findings jsonb, counts jsonb, current_progress jsonb);
    create table public.ux_surfaces (id uuid primary key default gen_random_uuid(), run_id uuid, surface_key text, label text, facts jsonb, thumbs jsonb, score smallint, status text not null default 'pending', note text);
    create table public.project_settings (project_id uuid primary key, screens_recheck_after_deploy boolean, screens_recheck_by uuid);
  `)
  await pg.exec(sql('20261222120000_upload_review_tick_gate.sql'))
}, 60_000)
afterAll(() => pg.close())
beforeEach(() => put(4))

describe('who holds a review', () => {
  it('goes to the end over a grouping that moves updated_at', async () => {
    const { calls, deps } = scorecard()
    await driver.driveUploadReview(client(pg) as never, RUN, deps as never)
    expect(calls.sort()).toEqual(['close done', 'group', 's1', 's2', 's3', 's4'])
    expect((await status()).status).toBe('done')
  })

  it('gives each screen to one of two drivers', async () => {
    const { calls, deps } = scorecard()
    await Promise.all([1, 2].map(() => driver.driveUploadReview(client(pg) as never, RUN, deps as never)))
    // The one that lost leaves; the other goes on to the end.
    expect(calls.sort()).toEqual(['close done', 'group', 's1', 's2', 's3', 's4'])
  })

  it('leaves a check somebody else took during a step: the late save changes nothing', async () => {
    const taken = JSON.stringify(reviewing({ phase: 'closing', closeAs: 'stopped', token: 'stopper' }))
    const { calls, deps } = scorecard({ score: async (key) => void (key === 's1' && (await pg.query(`update public.ux_runs set current_progress = $1`, [taken]))) })
    await driver.driveUploadReview(client(pg) as never, RUN, deps as never)
    expect(calls).not.toContain('group')
    expect(await status()).toEqual({ status: 'running', token: 'stopper' })
  })

  it('does not close a check that was stopped while its summary was written', async () => {
    const { calls, deps } = scorecard({ group: async () => void (await pg.query(`update public.ux_runs set status = 'stopped'`)) })
    await driver.driveUploadReview(client(pg) as never, RUN, deps as never)
    expect(calls).toContain('group')
    expect(calls.some((c) => c.startsWith('close'))).toBe(false)
    expect((await status()).status).toBe('stopped')
  })

  it('is picked up by the tick once the lease ran out, not before', async () => {
    const { calls, deps } = scorecard()
    await put(1, reviewing({ leaseUntil: new Date(Date.now() + 60_000).toISOString() }))
    expect(await driver.tickUploadReviews(client(pg) as never, deps as never, new Date())).toEqual({ picked: 0, stopped: 0 })
    expect(await driver.tickUploadReviews(client(pg) as never, deps as never, new Date(Date.now() + 61_000))).toMatchObject({ picked: 1 })
    expect(calls).toEqual([])
    await put(1, reviewing({ leaseUntil: new Date(Date.now() - 1_000).toISOString() }))
    await driver.tickUploadReviews(client(pg) as never, deps as never, new Date())
    expect((await status()).status).toBe('done')
  })
})

describe('20261222120000: the minute tick wakes for a folder', () => {
  const wakes = async () => (await pg.query<{ w: boolean }>('select mushi.ux_site_check_has_work() as w')).rows[0]!.w
  it('while a review runs, and for an upload that is 15 minutes old', async () => {
    expect(await wakes()).toBe(true)
    await put(1, reviewing({ phase: 'closing' }))
    expect(await wakes()).toBe(true)
    await put(1, reviewing({ phase: 'uploading' }))
    expect(await wakes()).toBe(false)
    await pg.exec(`update public.ux_runs set started_at = now() - interval '14 minutes'`)
    expect(await wakes()).toBe(false)
    await pg.exec(`update public.ux_runs set started_at = now() - interval '16 minutes'`)
    expect(await wakes()).toBe(true)
    await pg.exec(`update public.ux_runs set status = 'done'`)
    expect(await wakes()).toBe(false)
  })

  it('still wakes for a website check and for apps checked after each deploy, and only the server may ask', async () => {
    await put(0, { kind: 'site_check' })
    expect(await wakes()).toBe(true)
    await put(0, { kind: 'worker_capture' })
    expect(await wakes()).toBe(false)
    await pg.query(`insert into public.project_settings values ($1, true, $1)`, [P])
    expect(await wakes()).toBe(true)
    for (const role of ['anon', 'authenticated']) {
      expect((await pg.query<{ ok: boolean }>(`select has_function_privilege('${role}', 'mushi.ux_site_check_has_work()', 'execute') as ok`)).rows[0]!.ok).toBe(false)
    }
  })
})
