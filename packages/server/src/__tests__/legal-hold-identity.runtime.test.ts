/**
 * Legal hold and the organization-wide identity: the real runSubjectErasure on
 * real Postgres (PGlite) with the real migration 20261212600000. Two apps of one
 * organization, one stored file per report. After every run, the files that are
 * left are exactly those of the rows that are left.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', () => ({ loadIdentitySecret: async () => 's', verifyHs256: async () => null }))
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({ getStorageAdapter: async () => ({}), getStorageSettings: async () => null }))
vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } })
const { runSubjectErasure } = await import('../../supabase/functions/_shared/run-subject-erasure.ts')
const { finishWaitingErasures, holdEndedText } = await import('../../supabase/functions/_shared/legal-hold-finish.ts')

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const SQL = readFileSync(join(MIGRATIONS, '20261212600000_legal_hold_before_erasure.sql'), 'utf8')
const ERASE_SQL = readFileSync(join(MIGRATIONS, '20261006120000_erase_subject.sql'), 'utf8')
const SCOPE = ERASE_SQL.slice(ERASE_SQL.indexOf('create or replace function public.erase_subject_scope'), ERASE_SQL.indexOf('$fn$;', ERASE_SQL.indexOf('create or replace function public.erase_subject_scope')) + 5)
const TRACES_SQL = readFileSync(join(MIGRATIONS, '20261218230000_trace_deletions.sql'), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ORG = id(1), A = id(11), B = id(12), EU = id(21), OWNER = id(31)
const KEPT = 'kept: legal hold on another app'

let pg: PGlite
let files: Set<string>

/** The few supabase-js calls the erasure makes, as SQL. */
function client() {
  const run = async (sql: string, params: unknown[] = []) => {
    try {
      return { data: (await pg.query<Record<string, unknown>>(sql, params)).rows, error: null }
    } catch (e) {
      return { data: null, error: { message: e instanceof Error ? e.message : String(e) } }
    }
  }
  return {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      const k = Object.keys(args)
      const r = await run(`select public.${fn}(${k.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, Object.values(args))
      return { data: r.data?.[0]?.r ?? null, error: r.error }
    },
    storage: { from: () => ({ remove: async () => ({ error: null }) }) },
    from: (table: string) => {
      const where: string[] = []
      const params: unknown[] = []
      let patch: Record<string, unknown> | null = null
      const exec = () => {
        const w = where.length ? ` where ${where.join(' and ')}` : ''
        if (!patch) return run(`select * from public.${table}${w}`, params)
        const n = params.length
        return run(`update public.${table} set ${Object.keys(patch).map((c, i) => `${c} = $${n + i + 1}`).join(', ')}${w}`, [...params, ...Object.values(patch)])
      }
      const q = {
        select: () => q,
        limit: () => q,
        order: () => q,
        eq: (c: string, v: unknown) => (where.push(`${c} = $${params.push(v)}`), q),
        in: (c: string, v: unknown[]) => (where.push(`${c} = any($${params.push(v)})`), q),
        update: (p: Record<string, unknown>) => ((patch = p), q),
        maybeSingle: async () => exec().then((r) => ({ data: r.data?.[0] ?? null, error: r.error })),
        insert: (row: Record<string, unknown>) =>
          run(`insert into public.${table} (${Object.keys(row).join(', ')}) values (${Object.keys(row).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row)),
        then: (ok: (v: unknown) => unknown) => exec().then(ok),
      }
      return q
    },
  } as never
}

const deps = { deleteObject: async (_d: unknown, _p: string, path: string) => void files.delete(path), deleteTraces: async () => ({ submitted: 0, status: 'nothing_to_delete' as const }) }
const hold = (p: string) =>
  pg.exec(`insert into public.project_retention_policies (project_id, legal_hold, legal_hold_reason, legal_hold_review_at) values ('${p}', true, 'claim', current_date + 30)
    on conflict (project_id) do update set legal_hold = true, legal_hold_reason = 'claim', legal_hold_review_at = current_date + 30`)
const rows = async (sql: string) => (await pg.query<Record<string, unknown>>(sql)).rows
const identityLeft = async () => (await rows('select id from public.end_users')).length === 1
const filesMatchRows = async () =>
  expect([...files].sort()).toEqual((await rows('select file from public.reports order by file')).map((r) => r.file))

beforeEach(async () => {
  files = new Set(['a.png', 'b.png'])
  pg = new PGlite()
  await pg.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create role supabase_auth_admin nologin;
    create schema private; create schema auth;
    create table auth.users (id uuid primary key);
    create table public.organizations (id uuid primary key);
    create table public.projects (id uuid primary key, name text not null, organization_id uuid references public.organizations(id), owner_id uuid references auth.users(id) on delete cascade);
    create table public.project_retention_policies (project_id uuid primary key references public.projects(id) on delete cascade, legal_hold boolean not null default false, legal_hold_reason text);
    create table public.end_users (id uuid primary key, organization_id uuid not null, external_user_id text);
    create table public.reports (project_id uuid references public.projects(id) on delete cascade, sub text, file text, end_user_id uuid, reporter_user_id text, reporter_token_hash text, status text not null default 'new', processing_attempts int default 0, created_at timestamptz not null default now());
    create table public.end_user_sessions (project_id uuid, end_user_id uuid, reporter_token_hash text);
    ${SCOPE}
    create table public.data_subject_requests (id uuid primary key default gen_random_uuid(), project_id uuid not null, request_type text not null, subject_email text not null, subject_id text, status text not null default 'pending', fulfilled_at timestamptz);
    create function public.erase_subject_targets(p_project_id uuid, p_external_user_id text) returns jsonb language sql as
      $$ select coalesce(jsonb_agg(jsonb_build_object('screenshot_path', file)), '[]') from public.reports where project_id = p_project_id and sub = p_external_user_id $$;
    create function public.erase_subject_extras(p_project_id uuid, p_external_user_id text) returns jsonb language sql as $$ select '{}'::jsonb $$;
    create function public.erase_end_user(p_end_user_id uuid) returns jsonb language plpgsql security definer set search_path = public as
      $$ begin delete from public.end_users where id = p_end_user_id; return '{"end_users": 1}'; end $$;
    -- Same shape as the live body: rows first, then the identity through public.erase_end_user.
    create function public.erase_subject(p_project_id uuid, p_external_user_id text, p_erase_identity boolean default false) returns jsonb
      language plpgsql security definer set search_path = public as $$
      declare v jsonb := null; begin
        delete from public.reports where project_id = p_project_id and sub = p_external_user_id;
        if p_erase_identity then v := public.erase_end_user((select id from public.end_users where external_user_id = p_external_user_id)); end if;
        return jsonb_build_object('identity', v); end $$;
    create table public.audit_logs (id uuid primary key, project_id uuid, actor_id uuid, actor_email text, actor_type text, action text, resource_type text, resource_id text, metadata jsonb, ip_address text, user_agent text, created_at timestamptz not null default now());
    insert into auth.users values ('${OWNER}'); insert into public.organizations values ('${ORG}');
    insert into public.projects values ('${A}', 'A', '${ORG}', '${OWNER}'), ('${B}', 'B', '${ORG}', '${OWNER}');
    insert into public.end_users values ('${EU}', '${ORG}', 'u1');
    insert into public.reports values ('${A}', 'u1', 'a.png'), ('${B}', 'u1', 'b.png');
  `)
  await pg.exec(SQL)
  await pg.exec(TRACES_SQL)
}, 60_000)
afterEach(() => pg.close())

describe('erasing the identity while an app is on hold', () => {
  it("app A free, app B held: A's files and rows go, the identity stays, the answer says so, and the rest waits", async () => {
    await hold(B)
    const r = await runSubjectErasure(client(), A, 'u1', true, deps)
    expect(r).toMatchObject({ status: 200, body: { data: { erased: { identity: KEPT } } } })
    expect([...files]).toEqual(['b.png'])
    await filesMatchRows()
    expect(await identityLeft()).toBe(true)
    expect(await rows('select project_id, subject_id, status, erase_identity from public.data_subject_requests')).toEqual([
      { project_id: A, subject_id: 'u1', status: 'waiting_legal_hold', erase_identity: true },
    ])
  })

  it("B's hold arrives after the API check: the database keeps the identity too, and files and rows still match", async () => {
    const r = await runSubjectErasure(client(), A, 'u1', true, { ...deps, deleteObject: async (d, p, path) => (await hold(B), deps.deleteObject(d, p, path)) })
    expect(r).toMatchObject({ status: 200, body: { data: { erased: { identity: KEPT } } } })
    await filesMatchRows()
    expect(await identityLeft()).toBe(true)
  })

  it('erase anyway on a held A: with B free the identity goes; with B held it stays', async () => {
    await hold(A)
    const opts = { source: 'console' as const, despiteHold: { reason: 'released by the court' } }
    const free = await runSubjectErasure(client(), A, 'u1', true, deps, opts)
    expect(free).toMatchObject({ status: 200, body: { data: { erased: { identity: { end_users: 1 } } } } })
    await filesMatchRows()
    expect(await identityLeft()).toBe(false)

    await pg.exec(`insert into public.end_users values ('${EU}', '${ORG}', 'u1'); insert into public.reports values ('${A}', 'u1', 'a.png')`)
    files.add('a.png')
    await hold(B)
    const held = await runSubjectErasure(client(), A, 'u1', true, deps, opts)
    expect(held).toMatchObject({ status: 200, body: { data: { erased: { identity: KEPT } } } })
    await filesMatchRows()
    expect(await identityLeft()).toBe(true)
  })

  it('a held A: no file and no row goes, and the waiting request remembers the identity', async () => {
    await hold(A)
    expect((await runSubjectErasure(client(), A, 'u1', true, deps)).status).toBe(409)
    expect(files.size).toBe(2)
    await filesMatchRows()
    expect(await rows('select erase_identity from public.data_subject_requests')).toEqual([{ erase_identity: true }])
  })

  it('no hold: the app data and the identity go', async () => {
    expect((await runSubjectErasure(client(), A, 'u1', true, deps)).status).toBe(200)
    await filesMatchRows()
    expect(await identityLeft()).toBe(false)
  })
})

describe('deleting an account whose apps go with it', () => {
  const del = async (sql: string) => {
    try {
      await pg.exec(`set role supabase_auth_admin; ${sql}`)
      return null
    } catch (e) {
      return e instanceof Error ? e.message : String(e)
    } finally {
      await pg.exec('reset role')
    }
  }
  beforeEach(() =>
    pg.exec('grant usage on schema auth to supabase_auth_admin; grant select, delete on auth.users, public.projects to supabase_auth_admin'))

  it('is refused while an app is on hold, run by a role that cannot read the holds; a direct app delete too', async () => {
    await hold(B)
    expect(await del(`delete from auth.users where id = '${OWNER}'`)).toMatch(/LEGAL_HOLD/)
    expect(await del(`delete from public.projects where id = '${B}'`)).toMatch(/LEGAL_HOLD/)
    expect(await rows('select id from public.projects')).toHaveLength(2)
  })

  it('works when nothing is on hold', async () => {
    expect(await del(`delete from auth.users where id = '${OWNER}'`)).toBeNull()
    expect(await rows('select id from public.projects')).toEqual([])
  })
})

describe('finishing erasures that waited for a hold', () => {
  const lift = (p: string) => pg.exec(`update public.project_retention_policies set legal_hold = false where project_id = '${p}'`)
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000 + 60_000)
  const tellOwner = vi.fn(async () => 'email' as const)
  const run = (days: number, over: Record<string, unknown> = {}) => finishWaitingErasures(client(), inDays(days), { ...deps, tellOwner, ...over } as never)
  const statuses = async () => (await rows('select status from public.data_subject_requests order by project_id')).map((r) => r.status)
  const wait = (project: string, source: string, identity = false) =>
    pg.exec(`insert into public.data_subject_requests (project_id, request_type, subject_id, status, source, erase_identity, hold_waiting_since)
      values ('${project}', 'deletion', 'u1', 'waiting_legal_hold', '${source}', ${identity}, now())`)
  beforeEach(() => void tellOwner.mockClear())

  it('tells the owner once, erases nothing for 7 days, then erases the app data only', async () => {
    await hold(A)
    await wait(A, 'app_backend')
    expect(await run(0)).toMatchObject({ waiting: 1, notices: 0, finished: 0 })
    await lift(A)
    expect(await run(0)).toMatchObject({ notices: 1, finished: 0 })
    expect(await rows("select erase_after > now() + interval '6 days' as shown from public.data_subject_requests")).toEqual([{ shown: true }])
    expect(await run(6)).toMatchObject({ notices: 0, finished: 0 })
    expect(files.size).toBe(2)
    expect(await run(7)).toMatchObject({ notices: 0, finished: 1, failed: 0 })
    expect(tellOwner).toHaveBeenCalledTimes(1)
    expect([...files]).toEqual(['b.png'])
    await filesMatchRows()
    expect(await identityLeft()).toBe(true)
    expect(await statuses()).toEqual(['completed'])
  })

  it('no notice, no erasure: a failed email is tried again', async () => {
    await wait(A, 'console')
    const broken = { tellOwner: async () => Promise.reject(new Error('email down')) }
    expect(await run(0, broken)).toMatchObject({ notices: 0, failed: 1 })
    expect(await run(30, broken)).toMatchObject({ finished: 0, failed: 1 })
    expect(files.size).toBe(2)
  })

  it('a hold put back stops it, and its end needs a new notice', async () => {
    await hold(A)
    await wait(A, 'app_backend')
    await lift(A)
    await run(0)
    await hold(A)
    expect(await run(8)).toMatchObject({ finished: 0 })
    expect(await rows('select erase_after from public.data_subject_requests')).toEqual([{ erase_after: null }])
    await lift(A)
    expect(await run(8)).toMatchObject({ notices: 1, finished: 0 })
    expect(files.size).toBe(2)
  })

  it("an identity request under a free app waits for the other app's hold, then the identity goes", async () => {
    await hold(B)
    await runSubjectErasure(client(), A, 'u1', true, deps)
    expect(await run(30)).toMatchObject({ waiting: 1, notices: 0, finished: 0 })
    await lift(B)
    await run(0)
    expect(await run(7)).toMatchObject({ finished: 1 })
    expect(await identityLeft()).toBe(false)
    expect([...files]).toEqual(['b.png'])
  })

  it("the person's own delete closes all their requests, removes the identity and keeps the reports", async () => {
    await wait(A, 'person')
    await wait(B, 'person')
    await run(0)
    expect(await run(7)).toMatchObject({ finished: 2, failed: 0 })
    expect(await identityLeft()).toBe(false)
    expect(files.size).toBe(2)
    await filesMatchRows()
    expect(await statuses()).toEqual(['completed', 'completed'])
  })

  it('runs at most 10 a day', async () => {
    for (let i = 0; i < 12; i++) await wait(A, 'app_backend')
    await pg.exec("update public.data_subject_requests set hold_waiting_since = '2026-12-01T00:00:00Z'")
    await run(0)
    expect(await run(7)).toMatchObject({ waiting: 12, finished: 10 })
    expect(await run(8)).toMatchObject({ waiting: 2, finished: 2 })
  }, 30_000)

  it('a hold placed during the run stops an erasure that has not started', async () => {
    await wait(A, 'app_backend')
    await run(0)
    const stop = client() as unknown as { from: (t: string) => unknown }
    let holds = 0
    const from = stop.from
    stop.from = (t) => {
      // The batch read is the first look at the holds; the second is the one right before the erasure.
      if (t === 'project_retention_policies' && ++holds === 2) void hold(A)
      return from(t)
    }
    expect(await finishWaitingErasures(stop as never, inDays(8), { ...deps, tellOwner } as never)).toMatchObject({ finished: 0, failed: 0 })
    expect(files.size).toBe(2)
  })

  it('a trace that cannot be deleted: erased, but the request is not completed', async () => {
    await wait(A, 'app_backend')
    await run(0)
    await pg.exec("create or replace function public.erase_subject_extras(p_project_id uuid, p_external_user_id text) returns jsonb language sql as $$ select '{\"langfuse_trace_ids\": [\"t1\"]}'::jsonb $$")
    expect(await run(7, { deleteTraces: async () => Promise.reject(new Error('403')) })).toMatchObject({ finished: 0, failed: 0 })
    expect([...files]).toEqual(['b.png'])
    expect(await rows('select status, erased_at is not null as erased, fulfilled_at from public.data_subject_requests')).toEqual([{ status: 'in_progress', erased: true, fulfilled_at: null }])
  })

  it('a file that cannot be deleted leaves the request waiting', async () => {
    await wait(A, 'app_backend')
    await run(0)
    expect(await run(7, { deleteObject: async () => Promise.reject(new Error('storage down')) })).toMatchObject({ finished: 0, failed: 1 })
    expect(await statuses()).toEqual(['waiting_legal_hold'])
    await filesMatchRows()
  })

  it('no audit row, no erasure', async () => {
    await wait(A, 'app_backend')
    await run(0)
    await pg.exec("alter table public.audit_logs add constraint no_erase check (action <> 'compliance.dsar.erased')")
    expect(await run(7)).toMatchObject({ finished: 0, failed: 1 })
    expect(files.size).toBe(2)
  })

  it("the owner's email says how many, when, and how to stop it", () => {
    const m = holdEndedText('Acme', 2, new Date('2026-12-20T03:00:00Z'), 'https://console.example.com/compliance?tab=dsars')
    expect(m.subject).toBe('Acme: 2 waiting erasures run on 2026-12-20')
    expect(m.text).toContain('place the app on legal hold again before that day')
  })
})
