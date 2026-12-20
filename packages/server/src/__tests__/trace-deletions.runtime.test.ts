/**
 * Deleting when the trace store refuses or does not answer: the real
 * runSubjectErasure, trace list and migration 20261218230000 on real Postgres
 * (PGlite), with the real Langfuse client over a fake fetch. The rows and files
 * go anyway, the trace ids wait in a list that is retried, and nothing is
 * called complete while one waits.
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
vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } })
const { runSubjectErasure } = await import('../../supabase/functions/_shared/run-subject-erasure.ts')
const { deleteLangfuseTraces } = await import('../../supabase/functions/_shared/langfuse-delete.ts')
const { sweepTraceDeletions, tracesPending } = await import('../../supabase/functions/_shared/trace-deletions.ts')

const { auditFinishedErasures } = await import('../../supabase/functions/_shared/erasure-audit.ts')

const read = (f: string) => readFileSync(join(resolve(__dirname, '../../supabase/migrations'), f), 'utf8')
const ERASE_SQL = read('20261006120000_erase_subject.sql')
const scopeAt = ERASE_SQL.indexOf('create or replace function public.erase_subject_scope')
const SCOPE = ERASE_SQL.slice(scopeAt, ERASE_SQL.indexOf('$fn$;', scopeAt) + 5)
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ORG = id(1), A = id(11), B = id(12), EU = id(21), R1 = id(41), R2 = id(42), REQ = id(51)

let pg: PGlite
let files: Set<string>
let langfuse: 'ok' | 'refuses' | 'silent'
let sent: string[]

const SETS = ['trace_deletions_due', 'trace_deletions_pending']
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
      const call = `public.${fn}(${Object.keys(args).map((n, i) => `${n} => $${i + 1}`).join(', ')})`
      const r = await run(SETS.includes(fn) ? `select to_jsonb(x) as r from ${call} x` : `select ${call} as r`, Object.values(args))
      return { data: SETS.includes(fn) ? (r.data?.map((x) => x.r) ?? null) : (r.data?.[0]?.r ?? null), error: r.error }
    },
    storage: { from: () => ({ remove: async () => ({ error: null }) }) },
    from: (table: string) => {
      const where: string[] = []
      const params: unknown[] = []
      let tail = ''
      const q = {
        select: () => q,
        limit: () => q,
        eq: (c: string, v: unknown) => (where.push(`${c} = $${params.push(v)}`), q),
        in: (c: string, v: unknown[]) => (where.push(`${c} = any($${params.push(v)})`), q),
        gte: (c: string, v: unknown) => (where.push(`${c} >= $${params.push(v)}`), q),
        not: (c: string) => (where.push(`${c} is not null`), q),
        order: (c: string) => ((tail += `${tail ? ',' : ' order by'} ${c}`), q),
        range: (a: number, b: number) => ((tail += ` limit ${b - a + 1} offset ${a}`), q),
        maybeSingle: async () => q.exec().then((r) => ({ data: r.data?.[0] ?? null, error: r.error })),
        insert: (row: Record<string, unknown>) =>
          run(`insert into public.${table} (${Object.keys(row).join(', ')}) values (${Object.keys(row).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row)),
        exec: () => run(`select * from public.${table}${where.length ? ` where ${where.join(' and ')}` : ''}${tail}`, params),
        then: (ok: (v: unknown) => unknown) => q.exec().then(ok),
      }
      return q
    },
  } as never
}

const deleteTraces = (ids: readonly string[]) =>
  deleteLangfuseTraces(ids, {
    get: (k) => ({ LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk' })[k],
    timeoutMs: 30,
    fetchImpl: (async (_url: string, init: RequestInit) => {
      if (langfuse === 'refuses') return new Response('{"message":"missing scope"}', { status: 403 })
      if (langfuse === 'silent') return await new Promise((_ok, no) => init.signal?.addEventListener('abort', () => no(init.signal!.reason)))
      sent.push(...(JSON.parse(String(init.body)).traceIds as string[]))
      return new Response('{}', { status: 200 })
    }) as never,
  })
const deps = { deleteObject: async (_d: unknown, _p: string, path: string) => void files.delete(path), deleteTraces }
const erase = (opts?: Parameters<typeof runSubjectErasure>[5]) => runSubjectErasure(client(), A, 'u1', false, deps, opts)
const rows = async (sql: string) => (await pg.query<Record<string, unknown>>(sql)).rows
const waiting = async () => (await rows('select trace_id from public.trace_deletions order by trace_id')).map((r) => r.trace_id)
const status = async () => (await rows('select status from public.data_subject_requests'))[0]?.status
const hold = (p: string, on = true) =>
  pg.exec(`insert into public.project_retention_policies (project_id, legal_hold, legal_hold_reason, legal_hold_review_at) values ('${p}', ${on}, 'claim', current_date + 30)
    on conflict (project_id) do update set legal_hold = ${on}, legal_hold_reason = 'claim', legal_hold_review_at = current_date + 30`)

beforeEach(async () => {
  files = new Set(['a.png'])
  langfuse = 'ok'
  sent = []
  pg = new PGlite()
  await pg.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create role supabase_auth_admin nologin;
    create schema private; create schema auth;
    create table auth.users (id uuid primary key);
    create table public.organizations (id uuid primary key);
    create table public.projects (id uuid primary key, name text, organization_id uuid, owner_id uuid);
    create table public.project_retention_policies (project_id uuid primary key references public.projects(id) on delete cascade, legal_hold boolean not null default false, legal_hold_reason text);
    create table public.end_users (id uuid primary key, organization_id uuid not null, external_user_id text);
    create table public.reports (id uuid primary key, project_id uuid references public.projects(id) on delete cascade, file text, end_user_id uuid, reporter_user_id text, reporter_token_hash text, status text not null default 'new', processing_attempts int default 0, created_at timestamptz not null default now());
    create table public.voice_intake_sessions (id int primary key, project_id uuid, report_id uuid references public.reports(id) on delete set null);
    create table public.llm_invocations (project_id uuid, report_id uuid, langfuse_trace_id text);
    create table public.end_user_sessions (project_id uuid, end_user_id uuid, reporter_token_hash text);
    ${SCOPE}
    create table public.data_subject_requests (id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects(id) on delete cascade, request_type text not null, subject_email text, subject_id text, status text not null default 'pending', fulfilled_at timestamptz);
    create function public.erase_subject_targets(p_project_id uuid, p_external_user_id text) returns jsonb language sql as
      $$ select coalesce(jsonb_agg(jsonb_build_object('screenshot_path', file)), '[]') from public.reports where project_id = p_project_id and reporter_user_id = p_external_user_id $$;
    create function public.erase_subject_extras(p_project_id uuid, p_external_user_id text) returns jsonb language sql as
      $$ select jsonb_build_object('langfuse_trace_ids', coalesce(jsonb_agg(distinct l.langfuse_trace_id), '[]')) from public.llm_invocations l
         join public.reports r on r.id = l.report_id where r.project_id = p_project_id and r.reporter_user_id = p_external_user_id and l.langfuse_trace_id is not null $$;
    create function public.erase_end_user(p_end_user_id uuid) returns jsonb language sql as $$ select '{}'::jsonb $$;
    create function public.erase_subject(p_project_id uuid, p_external_user_id text, p_erase_identity boolean default false) returns jsonb
      language plpgsql security definer set search_path = public as $$ begin
        delete from public.reports where project_id = p_project_id and reporter_user_id = p_external_user_id;
        return '{"reports": 1}'; end $$;
    create table public.audit_logs (id uuid primary key, project_id uuid, actor_id uuid, actor_email text, actor_type text, action text, resource_type text, resource_id text, metadata jsonb, ip_address text, user_agent text, created_at timestamptz not null default now());
    insert into public.projects values ('${A}', 'A', '${ORG}'), ('${B}', 'B', '${ORG}');
    insert into public.end_users values ('${EU}', '${ORG}', 'u1');
    insert into public.reports (id, project_id, file, end_user_id, reporter_user_id) values ('${R1}', '${A}', 'a.png', '${EU}', 'u1'), ('${R2}', '${A}', null, null, 'u2');
    insert into public.voice_intake_sessions values (1, '${A}', '${R1}'), (2, '${A}', '${R2}');
    insert into public.llm_invocations values ('${A}', '${R1}', 't1'), ('${A}', '${R1}', 't1'), ('${A}', '${R1}', 't2'), ('${A}', '${R1}', null), ('${A}', '${R2}', 't3');
    insert into public.data_subject_requests (id, project_id, request_type, subject_id) values ('${REQ}', '${A}', 'deletion', 'u1');
  `)
  await pg.exec(read('20261212600000_legal_hold_before_erasure.sql'))
  await pg.exec(read('20261218230000_trace_deletions.sql'))
}, 60_000)
afterEach(() => pg.close())

describe('erasing a person', () => {
  it('Langfuse answers: rows, file and traces go, and it is complete', async () => {
    expect(await erase()).toMatchObject({ status: 200, body: { data: { complete: true, traces: { submitted: 2, pending: 0, status: 'deleted' } } } })
    expect(sent).toEqual(['t1', 't2'])
    expect(await waiting()).toEqual([])
    expect(files.size).toBe(0)
    expect(await rows('select id from public.reports')).toEqual([{ id: R2 }])
  })

  it.each(['refuses', 'silent'] as const)('Langfuse %s: the rest goes, the traces wait, and no answer says complete until they are gone', async (how) => {
    langfuse = how
    const first = await erase()
    expect(first).toMatchObject({
      status: 200,
      body: { data: { complete: false, message: 'Deleted; 2 AI traces are still waiting to be deleted', traces: { submitted: 0, pending: 2, status: 'pending' } } },
    })
    expect(files.size).toBe(0)
    expect(await rows('select id from public.reports')).toEqual([{ id: R2 }])
    expect(await waiting()).toEqual(['t1', 't2'])
    // Asked again: the reports are gone, the traces are not, and the answer still says so.
    expect(await erase()).toMatchObject({ body: { data: { complete: false, traces: { pending: 2 } } } })
    expect((await tracesPending(client(), [REQ])).get(REQ)).toBe(2)
    langfuse = 'ok'
    expect(await erase()).toMatchObject({ body: { data: { complete: true, traces: { pending: 0 } } } })
    expect(await waiting()).toEqual([])
  })

  it('a refusal by the database queues nothing and calls nobody', async () => {
    await pg.exec(`create or replace function public.erase_subject(p_project_id uuid, p_external_user_id text, p_erase_identity boolean default false) returns jsonb
      language plpgsql as $$ begin raise exception 'LEGAL_HOLD: held'; end $$`)
    expect((await erase()).status).toBe(409)
    expect(await waiting()).toEqual([])
    expect(sent).toEqual([])
  })

  it('without the list nothing is deleted at all', async () => {
    await pg.exec('drop function public.trace_deletions_due(integer)')
    expect((await erase()).status).toBe(500)
    expect(files.size).toBe(1)
    expect(await rows('select id from public.reports')).toHaveLength(2)
  })
})

describe('the daily retry', () => {
  const erased = async () => {
    langfuse = 'refuses'
    await erase()
    await pg.exec(`update public.data_subject_requests set status = 'in_progress', erased_at = now()`)
  }

  it('completes the request only when its last trace is gone', async () => {
    await erased()
    expect(await sweepTraceDeletions(client(), deleteTraces)).toEqual({ deleted: 0, failed: 2 })
    expect(await status()).toBe('in_progress')
    expect((await rows('select last_error from public.trace_deletions'))[0]!.last_error).toContain('403')
    langfuse = 'ok'
    expect(await sweepTraceDeletions(client(), deleteTraces)).toEqual({ deleted: 2, failed: 0 })
    expect(await rows('select status, fulfilled_at is not null as at from public.data_subject_requests')).toEqual([{ status: 'completed', at: true }])
  })

  it('writes one audit row when it completes a request, and the next run writes a missed one', async () => {
    await erased()
    expect(await auditFinishedErasures(client(), new Date())).toEqual({ written: 0, failed: 0 })
    langfuse = 'ok'
    await sweepTraceDeletions(client(), deleteTraces)
    await pg.exec("alter table public.audit_logs add constraint down check (action <> 'compliance.dsar.completed')")
    expect(await auditFinishedErasures(client(), new Date())).toEqual({ written: 0, failed: 1 })
    await pg.exec('alter table public.audit_logs drop constraint down')
    expect(await auditFinishedErasures(client(), new Date())).toEqual({ written: 1, failed: 0 })
    expect(await auditFinishedErasures(client(), new Date())).toEqual({ written: 0, failed: 0 })
    expect(await rows('select action, actor_type, project_id, resource_id from public.audit_logs')).toEqual([
      { action: 'compliance.dsar.completed', actor_type: 'system', project_id: A, resource_id: REQ },
    ])
  })

  it('a request a person completed, with no trace that waited, gets no such row', async () => {
    await pg.exec("update public.data_subject_requests set status = 'completed', fulfilled_at = now()")
    expect(await auditFinishedErasures(client(), new Date())).toEqual({ written: 0, failed: 0 })
  })

  it('a request that is only being looked at is never completed by it', async () => {
    langfuse = 'refuses'
    await erase()
    await pg.exec(`update public.data_subject_requests set status = 'in_progress'`)
    langfuse = 'ok'
    await sweepTraceDeletions(client(), deleteTraces)
    expect(await status()).toBe('in_progress')
  })

  it('an app put on legal hold waits; one erased despite its hold does not', async () => {
    await erased()
    await hold(A)
    langfuse = 'ok'
    expect(await sweepTraceDeletions(client(), deleteTraces)).toEqual({ deleted: 0, failed: 0 })
    expect(await waiting()).toEqual(['t1', 't2'])
    await pg.exec('update public.trace_deletions set despite_hold = true')
    expect(await sweepTraceDeletions(client(), deleteTraces)).toEqual({ deleted: 2, failed: 0 })
  })

  it('deleting the app keeps the list', async () => {
    await erased()
    await pg.exec(`delete from public.projects where id = '${A}'`)
    expect(await waiting()).toEqual(['t1', 't2'])
  })
})

describe('delete_report_queue_traces', () => {
  const del = (r = R1, p = A) => (client() as { rpc: (f: string, a: unknown) => Promise<{ data: unknown; error: { message: string } | null }> }).rpc('delete_report_queue_traces', { p_project_id: p, p_report_id: r })

  it("takes the report, its voice note and its trace ids, and nothing of another report's", async () => {
    expect([...((await del()).data as string[])].sort()).toEqual(['t1', 't2'])
    expect(await waiting()).toEqual(['t1', 't2'])
    expect(await rows('select id from public.reports')).toEqual([{ id: R2 }])
    expect(await rows('select id from public.voice_intake_sessions')).toEqual([{ id: 2 }])
  })

  it("does nothing under another app's id", async () => {
    expect((await del(R1, B)).data).toEqual([])
    expect(await waiting()).toEqual([])
    expect(await rows('select id from public.reports')).toHaveLength(2)
  })

  it('a hold keeps the report and queues nothing', async () => {
    await hold(A)
    expect((await del()).error?.message).toContain('LEGAL_HOLD')
    expect(await waiting()).toEqual([])
    expect(await rows('select id from public.reports')).toHaveLength(2)
  })

  it('a later erasure of its sender still counts the traces that wait', async () => {
    await del()
    langfuse = 'refuses'
    expect(await erase()).toMatchObject({ body: { data: { complete: false, traces: { pending: 2 } } } })
  })
})

it('only the service role reads the list or calls the functions', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const sql of ['select * from public.trace_deletions', 'select public.trace_deletions_due(1)', `select public.delete_report_queue_traces('${A}', '${R1}')`, `select public.erase_subject_queue_traces('${A}', 'u1', false)`, `select public.trace_deletions_result('{t1}')`, `select * from public.trace_deletions_pending('{}')`]) {
      await expect(pg.exec(`set role ${role}; ${sql}`)).rejects.toThrow(/permission denied/)
      await pg.exec('reset role')
    }
  }
})
