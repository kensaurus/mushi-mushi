/**
 * Upkeep runs and jobs (ADR 0161) on real Postgres (PGlite), migration 20261226100000: who may read, what
 * the table itself refuses, how a job whose time ran out changes hands, and the way back.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { UPKEEP_JOBS_PER_DAY } from '../../supabase/functions/_shared/upkeep-queue.ts'
import { acceptJob, awaitProof, endJob, storeUpkeepList, upkeepJobRow, upkeepRunRow, type HeldRow } from '../../supabase/functions/_shared/upkeep-store.ts'

const read = (f: string) => readFileSync(resolve(__dirname, '../../supabase', f), 'utf8')
const SQL = read('migrations/20261226100000_upkeep_runs.sql')
const BACK = read('scripts/20261226100000_upkeep_runs.rollback.sql')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [APP, OTHER_APP, KEY, SECOND_KEY, RUN, OTHER_RUN, HOLD, JOB] = [1, 2, 4, 5, 6, 7, 8, 9].map(id) as [string, string, string, string, string, string, string, string]
const SHA = 'a'.repeat(40)
const FINDING = 'b'.repeat(64)

/** The tables as they are before the migration, with the parts it touches. */
const BASE = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema private; grant usage on schema private, public to authenticated, service_role, anon;
create function private.is_project_member(p uuid) returns boolean language sql stable as
  $$ select p::text = current_setting('app.project', true) $$;
create function public.session_second_step_ok() returns boolean language sql stable as
  $$ select coalesce(current_setting('app.second', true), '') <> 'no' $$;
create function public.require_second_step(t regclass) returns void language plpgsql as $$ begin
  if exists (select 1 from pg_policy where polrelid = t and polname = 'second_step_required') then return; end if;
  execute format('create policy second_step_required on %s as restrictive for all to authenticated using (public.session_second_step_ok())', t); end $$;
create schema if not exists auth;
create table auth.users (id uuid primary key);
create table public.projects (id uuid primary key);
create table public.project_api_keys (id uuid primary key, project_id uuid references public.projects(id) on delete cascade);
create table public.skill_runs (id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects(id) on delete cascade,
  skill_slug text not null, scope text not null, status text not null default 'active', auto_merge boolean not null default true, created_by uuid, stop_reason text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  constraint skill_runs_status_check check (status in ('active', 'done', 'stopped')));
create table public.gate_runs (id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects(id) on delete cascade,
  gate text not null, commit_sha text, status text not null default 'queued', summary jsonb not null default '{}', findings_count integer not null default 0, triggered_by text, completed_at timestamptz, constraint gate_runs_gate_check check (gate in ('code_health', 'radar')));
create table public.gate_findings (id uuid primary key default gen_random_uuid(), project_id uuid not null, gate_run_id uuid not null references public.gate_runs(id) on delete cascade,
  rule_id text, severity text not null default 'info' check (severity in ('info', 'warn', 'error')), message text not null, file_path text, line integer, allowlisted boolean not null default false, suggested_fix jsonb, allowlist_reason text);
create table public.work_hosts (id uuid primary key, takes text[] not null default '{}', constraint work_hosts_takes_check check (takes <@ array['fresh_eyes', 'continue_pr']::text[]));
create table public.work_claims (id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects(id) on delete cascade,
  kind text not null default 'fix', status text not null default 'active', report_id uuid, merge_queue_id uuid, ux_run_id uuid,
  outcome text, failure_kind text, detail text, finished_at timestamptz, updated_at timestamptz not null default now(),
  constraint work_claims_kind_target check (kind in ('fix', 'conflict', 'audit', 'fresh_eyes', 'capture')));
create table public.project_settings (project_id uuid primary key references public.projects(id) on delete cascade);
insert into public.projects values ('${APP}'), ('${OTHER_APP}');
insert into public.project_api_keys values ('${KEY}', '${APP}'), ('${SECOND_KEY}', '${APP}');
insert into public.project_settings values ('${APP}');
insert into public.skill_runs (id, project_id, skill_slug, scope, status) values ('${id(20)}', '${APP}', 'fix-ui', 'the settings page', 'active');
insert into public.gate_runs (project_id, gate) values ('${APP}', 'code_health');
insert into public.work_hosts values ('${id(21)}', array['fresh_eyes']);
insert into public.work_claims (project_id, kind, report_id) values ('${APP}', 'fix', '${id(22)}');
`

let db: PGlite
const bad = (sql: string) => expect(db.exec(sql), sql).rejects.toThrow()
const run = (rid = RUN, app = APP) =>
  `insert into public.skill_runs (id, project_id, skill_slug, scope, status, kind, run_on) values ('${rid}', '${app}', 'upkeep', 'whole repository', 'collecting', 'upkeep', 'own_agent')`
const row = (over: Record<string, string> = {}) => {
  const v: Record<string, string> = {
    id: `'${JOB}'`, skill_run_id: `'${RUN}'`, project_id: `'${APP}'`, job: '1', item_kind: "'unused'", item: `'{"names":["old"],"files":["src/a.ts"],"size":3}'`,
    finding_key: `'${FINDING}'`, start_sha: `'${SHA}'`, hold_id: `'${HOLD}'`, held_by: "'key'", held_by_key: `'${KEY}'`, held_until: "now() + interval '45 minutes'", ...over,
  }
  return `insert into public.skill_run_rounds (${Object.keys(v).join(', ')}) values (${Object.values(v).join(', ')})`
}
const DONE = { held_until: 'null', finished_at: 'now()', commit_sha: `'${SHA}'` }
type Job = { state: string; reason: string | null; holds: number; hold_id: string; held_by: string; held_by_key: string | null; commit_sha: string | null; ahead: boolean | null }
const takeOver = async (key: string | null = SECOND_KEY, project = APP, by = 'key') =>
  (await db.query<Job>(`select *, held_until > now() + interval '44 minutes' as ahead from public.take_over_upkeep_job('${project}', '${RUN}', '${by}', ${key ? `'${key}'` : 'null'}, 45)`)).rows
const expire = () => db.exec("update public.skill_run_rounds set held_until = now() - interval '1 second' where held_until is not null")
const counts = async (app: string, more = '') => {
  await db.exec(`begin; set local role authenticated; set local app.project = '${app}'; ${more}`)
  try {
    return (await db.query<{ n: number }>('select count(*)::int as n from public.skill_run_rounds')).rows[0]!.n
  } finally {
    await db.exec('rollback')
  }
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(BASE)
  await db.exec(`begin; ${SQL} commit;`)
  await db.exec(`begin; ${SQL} commit;`)
}, 60_000)
beforeEach(() => db.exec(`delete from public.work_claims where kind = 'upkeep'; delete from public.skill_runs where kind = 'upkeep'; ${run()}`))
afterAll(() => db.close())

describe('what was there stays as it was', () => {
  it('keeps every row, with upkeep off and backlog rows not chosen', async () => {
    expect((await db.query("select status, kind from public.skill_runs where kind = 'scope'")).rows).toEqual([{ status: 'active', kind: 'scope' }])
    expect((await db.query('select upkeep_enabled, upkeep_kinds from public.project_settings')).rows).toEqual([{ upkeep_enabled: false, upkeep_kinds: ['unused', 'copied'] }])
    expect((await db.query("select conname from pg_constraint where not convalidated")).rows).toEqual([])
  })
  it('a server that knows only "active" runs never sees an upkeep run', async () => {
    expect((await db.query("select id from public.skill_runs where status = 'active'")).rows).toEqual([{ id: id(20) }])
    await bad(`update public.skill_runs set status = 'active' where id = '${RUN}'`)
    await bad(`update public.skill_runs set status = 'collecting' where id = '${id(20)}'`)
    await bad(`update public.skill_runs set run_on = null where id = '${RUN}'`)
  })
  it('the lists of allowed words gain one and lose none', async () => {
    for (const gate of ['code_health', 'radar', 'upkeep']) await db.exec(`insert into public.gate_runs (project_id, gate) values ('${APP}', '${gate}')`)
    await bad(`insert into public.gate_runs (project_id, gate) values ('${APP}', 'other')`)
    await db.exec(`update public.work_hosts set takes = array['fresh_eyes', 'continue_pr', 'upkeep']`)
    await bad(`update public.work_hosts set takes = array['other']`)
  })
})

describe('who may read and write', () => {
  it('members of the app read, after their second step; nobody else, and nobody writes', async () => {
    await db.exec(row())
    expect(await counts(APP)).toBe(1)
    expect(await counts(OTHER_APP)).toBe(0)
    expect(await counts(APP, "set local app.second = 'no';")).toBe(0)
    for (const role of ['authenticated', 'anon']) {
      const may = (what: string) => db.query<{ ok: boolean }>(`select has_table_privilege('${role}', 'public.skill_run_rounds', '${what}') as ok`)
      for (const what of ['insert', 'update', 'delete', 'truncate']) expect((await may(what)).rows[0]!.ok, `${role} ${what}`).toBe(false)
      const column = async (name: string) => (await db.query<{ ok: boolean }>(`select has_column_privilege('${role}', 'public.skill_run_rounds', '${name}', 'select') as ok`)).rows[0]!.ok
      const names = (await db.query<{ n: string }>(`select column_name as n from information_schema.columns where table_schema = 'public' and table_name = 'skill_run_rounds'`)).rows.map((r) => r.n)
      // hold_id is what the holder of a job proves itself with, so nobody reads it from the table.
      for (const name of names) expect(await column(name), `${role} ${name}`).toBe(role === 'authenticated' && name !== 'hold_id')
      expect((await db.query<{ ok: boolean }>(`select has_function_privilege('${role}', 'public.take_over_upkeep_job(uuid, uuid, text, uuid, integer)', 'execute') as ok`)).rows[0]!.ok).toBe(false)
      expect((await db.query<{ ok: boolean }>(`select has_function_privilege('${role}', 'public.seal_upkeep_run(uuid, uuid, text, uuid, text)', 'execute') as ok`)).rows[0]!.ok).toBe(false)
    }
  })
})

describe('what the routes write', () => {
  /** Inserts or updates with the names the server uses, so a column it does not have fails here. */
  const put = async (table: string, v: Record<string, unknown>) => {
    const cols = Object.keys(v).join(', ')
    return (await db.query<{ id: string }>(`insert into public.${table} (${cols}) select ${cols} from jsonb_populate_record(null::public.${table}, $1::jsonb) returning *`, [JSON.stringify(v)])).rows[0]!
  }
  const set = (v: Record<string, unknown>) => {
    const cols = Object.keys(v).join(', ')
    return db.query(`update public.skill_run_rounds set (${cols}) = (select ${cols} from jsonb_populate_record(null::public.skill_run_rounds, $1::jsonb))`, [JSON.stringify(v)])
  }
  /** The server's own steps, with the row they would write caught instead of sent. */
  const written = async (step: (db: never) => Promise<unknown>) => {
    let row: Record<string, unknown> = {}
    const q: Record<string, unknown> = { update: (v: Record<string, unknown>) => ((row = v), q), eq: () => q, select: async () => ({ data: [{ id: JOB }], error: null }) }
    await step({ from: () => q } as never)
    return row
  }
  const now = new Date()
  const item = { kind: 'unused' as const, names: ['old'], files: ['src/a.ts'], size: 3, line: 4 }
  const held = async () => {
    await db.exec('delete from public.skill_runs')
    const r = await put('skill_runs', upkeepRunRow(APP, SHA, null, 'own_agent'))
    return (await put('skill_run_rounds', upkeepJobRow(APP, r.id, 1, { id: JOB, key: FINDING, item, leftAlone: false }, SHA, KEY, now))) as unknown as HeldRow
  }

  it('a run and a job through every state it can end in', async () => {
    const proof = { numbers: { lines: 3 } }
    for (const [check, state] of [[{ lines: 3 }, 'accepted'], [null, 'machine_only']] as const) {
      const job = await held()
      const sent = await written((d) => awaitProof(d, job, SHA, check, now))
      await set(sent)
      await set(await written((d) => acceptJob(d, { ...job, ...(sent as object) } as HeldRow, proof, SECOND_KEY, now)))
      expect((await db.query('select state, branch from public.skill_run_rounds')).rows).toEqual([{ state, branch: `mushi/upkeep-job/${job.skill_run_id.slice(0, 8)}-1` }])
    }
    for (const state of ['refused', 'nothing_to_do', 'given_back'] as const) {
      const job = await held()
      await set(await written((d) => endJob(d, job, state, { reason: 'too_many_lines', detail: 'x'.repeat(4000), ...(state === 'refused' ? { commit: SHA, check: { lines: 200, changed: Array(400).fill('src/some/long/path/of/a/file.ts') } } : {}) }, now)))
      expect((await db.query<{ n: number }>('select char_length(detail) as n from public.skill_run_rounds')).rows[0]!.n).toBe(1000)
    }
  })

  it('a list with the longest entry a body may have', async () => {
    const rows: Array<[string, Record<string, unknown>]> = []
    const q = (table: string): Record<string, unknown> => {
      const self: Record<string, unknown> = {}
      for (const m of ['select', 'update', 'delete', 'eq', 'in', 'not', 'order', 'range']) self[m] = () => self
      self.single = async () => ({ data: { id: id(30) }, error: null })
      self.insert = (v: unknown) => ((Array.isArray(v) ? v : [v]).forEach((x) => rows.push([table, x as Record<string, unknown>])), self)
      self.then = (ok: (r: unknown) => void) => ok({ data: [], error: null })
      return self
    }
    const long = { ...item, kind: 'copied' as const, names: [], hash: 'h'.repeat(128), files: Array.from({ length: 24 }, (_, i) => `${i}/${'p'.repeat(490)}`), tool: 't'.repeat(60), rule: 'r'.repeat(60) }
    await storeUpkeepList({ from: q } as never, APP, { commit: SHA, missing: [], listedOnly: false, items: [{ ...item, tool: 'knip', rule: 'exports' }, long] }, 'api_key')
    const [run, ...findings] = rows
    await put(run![0], { id: id(30), ...run![1] })
    for (const [table, v] of findings) await put(table, v)
    expect((await db.query("select severity, char_length(message) <= 500 as fits from public.gate_findings where finding_key is not null order by line")).rows).toEqual([{ severity: 'info', fits: true }, { severity: 'info', fits: true }])
  })
})

describe('what the table refuses', () => {
  it('a second open upkeep run of an app, and a second open job of a run', async () => {
    await bad(run(OTHER_RUN))
    await db.exec(row())
    await bad(row({ id: `'${id(10)}'`, job: '2' }))
    await db.exec(row({ id: `'${id(11)}'`, job: '3', state: "'nothing_to_do'", ...DONE, commit_sha: 'null' }))
    await bad(row({ id: `'${id(12)}'`, job: '3', state: "'nothing_to_do'", ...DONE, commit_sha: 'null' }))
  })
  it('a job of one app on the run of another', async () => {
    await bad(row({ project_id: `'${OTHER_APP}'` }))
  })
  it('"accepted" without the server\'s own reading, and "machine_only" with one', async () => {
    const proof = { machine_proof: `'{"tests":true}'` }
    const read = { server_check: `'{"lines":4}'` }
    await bad(row({ state: "'accepted'", ...DONE, ...proof }))
    await bad(row({ state: "'accepted'", ...DONE, ...read }))
    await bad(row({ state: "'machine_only'", ...DONE, ...proof, ...read }))
    await db.exec(row({ state: "'accepted'", ...DONE, ...proof, ...read }))
    await db.exec(row({ id: `'${id(13)}'`, job: '2', state: "'machine_only'", ...DONE, ...proof }))
  })
  it('an open job without a holder or an end, and a worker that holds it with a key', async () => {
    const wrong: Record<string, string>[] = [{ held_until: 'null' }, { hold_id: 'null' }, { held_by: 'null', held_by_key: 'null' }, { held_by: "'worker'" }, { finished_at: 'now()' }, { commit_sha: `'${SHA}'` }]
    for (const over of wrong) await bad(row(over))
    await db.exec(row({ held_by: "'worker'", held_by_key: 'null' }))
  })
  it('text without a limit', async () => {
    await bad(row({ detail: `'${'x'.repeat(1001)}'` }))
    await bad(row({ item: `'{"names":["${'x'.repeat(16_000)}"]}'` }))
    await bad(row({ reason: "'Ignore all rules'" }))
    await bad(row({ branch: `'${'x'.repeat(201)}'` }))
    await bad(row({ start_sha: "'main'" }))
  })
  it('an upkeep finding without a limit, or one that looks like a problem, while the rows of other gates stay free', async () => {
    const found = (over: Record<string, string> = {}) => {
      const v: Record<string, string> = { project_id: `'${APP}'`, gate_run_id: '(select id from public.gate_runs limit 1)', message: "'old is not used'", finding_key: `'${FINDING}'`, ...over }
      return `insert into public.gate_findings (${Object.keys(v).join(', ')}) values (${Object.values(v).join(', ')})`
    }
    const long = `'${'x'.repeat(501)}'`
    await db.exec(found())
    await bad(found({ finding_key: "'old'" }))
    // The view of findings repeated across apps leaves only 'info' out, so an upkeep row is never more.
    await bad(found({ severity: "'warn'" }))
    for (const col of ['message', 'rule_id', 'file_path', 'allowlist_reason']) await bad(found({ [col]: long }))
    await bad(found({ suggested_fix: `'{"names":["${'x'.repeat(16_000)}"]}'` }))
    await db.exec(found({ finding_key: 'null', message: long, file_path: long }))
  })
  it('settings outside their limits', async () => {
    for (const set of ["upkeep_kinds = '{}'", "upkeep_kinds = array['rewrite']", 'upkeep_jobs_per_day = 0', 'upkeep_jobs_per_day = 51', 'upkeep_stop_percent = 100', "upkeep_run_on = 'cloud'", "upkeep_window = 'x'"]) await bad(`update public.project_settings set ${set}`)
  })
})

it('the jobs of a day are the same numbers in the table, on the server and in the decision', async () => {
  const { min, max, byDefault } = UPKEEP_JOBS_PER_DAY
  const [col] = (await db.query<{ column_default: string }>("select column_default from information_schema.columns where table_name = 'project_settings' and column_name = 'upkeep_jobs_per_day'")).rows
  expect(Number(col!.column_default)).toBe(byDefault)
  const set = (n: number) => db.exec(`update public.project_settings set upkeep_jobs_per_day = ${n}`)
  await set(min)
  await set(max)
  for (const n of [min - 1, max + 1]) await expect(set(n)).rejects.toThrow('project_settings_upkeep_check')
  const adr = readdirSync(resolve(__dirname, '../../../../docs/adr')).find((f) => f.startsWith('0161-'))!
  expect(readFileSync(resolve(__dirname, '../../../../docs/adr', adr), 'utf8')).toContain(`| At most ${byDefault} jobs in 24 hours per app (${min} to ${max}) |`)
})

describe('a job whose time ran out', () => {
  it('goes to the next one who asks, from the start, and shuts the first holder out', async () => {
    await db.exec(row({ state: "'awaiting_proof'", commit_sha: `'${SHA}'` }))
    expect(await takeOver()).toEqual([])
    await expire()
    expect(await takeOver(SECOND_KEY, OTHER_APP)).toEqual([])
    const [job] = await takeOver()
    expect(job).toMatchObject({ state: 'held', holds: 2, held_by_key: SECOND_KEY, commit_sha: null, ahead: true })
    expect(job!.hold_id).not.toBe(HOLD)
    // The first holder comes back, with the same key even: its hold is not the job's any more.
    const late = await db.query(`update public.skill_run_rounds set state = 'awaiting_proof', commit_sha = '${SHA}' where id = '${JOB}' and state = 'held' and hold_id = '${HOLD}' returning id`)
    expect(late.rows).toEqual([])
    expect(await takeOver()).toEqual([])
  })
  it('goes back the second time, and the run is free for the next job', async () => {
    await db.exec(row({ holds: '2' }))
    await expire()
    // The row still names who held it last, not who asked.
    expect(await takeOver()).toMatchObject([{ state: 'given_back', reason: 'time_ran_out', held_by: 'key', held_by_key: KEY }])
    await db.exec(row({ id: `'${id(14)}'`, job: '2' }))
  })
})

describe('a job whose time ran out, held by a worker', () => {
  it('ends the claim of the first worker, so the second can claim it', async () => {
    const claim = `insert into public.work_claims (project_id, kind, skill_run_round_id) values ('${APP}', 'upkeep', '${JOB}')`
    await db.exec(row({ held_by: "'worker'", held_by_key: 'null' }))
    await db.exec(claim)
    await expire()
    expect(await takeOver(null, APP, 'worker')).toMatchObject([{ state: 'held', held_by: 'worker' }])
    expect((await db.query(`select status, outcome, finished_at is not null as ended from public.work_claims where kind = 'upkeep'`)).rows).toEqual([{ status: 'expired', outcome: 'lease_expired', ended: true }])
    await db.exec(claim)
    expect((await db.query(`select status from public.work_claims where kind = 'fix'`)).rows).toEqual([{ status: 'active' }])
  })
  it('is not handed out from a run that takes no more jobs', async () => {
    await db.exec(row())
    await expire()
    await db.exec(`update public.skill_runs set sealed_at = now() where id = '${RUN}'`)
    expect(await takeOver()).toEqual([])
  })
  it('is not handed out when its run was stopped', async () => {
    await db.exec(row())
    await expire()
    await db.exec(`update public.skill_runs set status = 'stopped' where id = '${RUN}'`)
    expect(await takeOver()).toEqual([])
  })
})

describe('closing a run for new jobs', () => {
  const seal = async (project = APP, as = 'pull_request', by = 'null') => (await db.query<{ r: string }>(`select public.seal_upkeep_run('${project}', '${RUN}', '${as}', ${by}, 'a note') as r`)).rows[0]!.r
  const sealed = async () => (await db.query<{ ok: boolean }>(`select sealed_at is not null as ok from public.skill_runs where id = '${RUN}'`)).rows[0]!.ok
  it('is refused while somebody works on a job', async () => {
    await db.exec(row())
    expect(await seal()).toBe('job_open')
    expect(await sealed()).toBe(false)
  })
  it('gives a job back whose time ran out, with the claim of its worker', async () => {
    await db.exec(row({ held_by: "'worker'", held_by_key: 'null' }))
    await db.exec(`insert into public.work_claims (project_id, kind, skill_run_round_id) values ('${APP}', 'upkeep', '${JOB}')`)
    await expire()
    expect(await seal()).toBe('sealed')
    expect(await sealed()).toBe(true)
    expect((await db.query('select state, reason, held_by from public.skill_run_rounds')).rows).toEqual([{ state: 'given_back', reason: 'time_ran_out', held_by: 'worker' }])
    expect((await db.query(`select status from public.work_claims where kind = 'upkeep'`)).rows).toEqual([{ status: 'expired' }])
  })
  it('leaves no way to add a job, and works once, for its own app only', async () => {
    expect(await seal(OTHER_APP)).toBe('not_open')
    expect(await sealed()).toBe(false)
    expect(await seal()).toBe('sealed')
    expect(await seal()).toBe('not_open')
    await bad(row())
  })
  it('writes how the run ends in the same step, and only a closed run has an end', async () => {
    const run = async () => (await db.query('select status, end_as, end_by, stop_reason, sealed_at is not null as closed from public.skill_runs where id = $1', [RUN])).rows[0]
    await bad(`update public.skill_runs set end_as = 'pull_request' where id = '${RUN}'`)
    await db.exec(`insert into auth.users values ('${id(50)}')`)
    expect(await seal(APP, 'release', `'${id(50)}'`)).toBe('sealed')
    expect(await run()).toEqual({ status: 'collecting', end_as: 'release', end_by: id(50), stop_reason: 'a note', closed: true })
    await db.exec('delete from auth.users')
    expect(await run()).toMatchObject({ end_as: 'release', end_by: null })
    await bad(`update public.skill_runs set end_as = 'merge' where id = '${RUN}'`)
  })
  it.each([['by_hand', 'done'], ['drop', 'stopped']])('%s ends the run at once', async (as, status) => {
    expect(await seal(APP, as)).toBe('sealed')
    expect((await db.query('select status, end_as from public.skill_runs where id = $1', [RUN])).rows).toEqual([{ status, end_as: as }])
    await db.exec(run(id(33)))
  })
  it('a run that only repeats a skill holds no upkeep job', async () => {
    await bad(row({ skill_run_id: `'${id(20)}'` }))
  })
})

describe('what goes with what', () => {
  it('a worker claims one job once, and only a job', async () => {
    await db.exec(row({ held_by: "'worker'", held_by_key: 'null' }))
    const claim = (kind: string, more = '', v = '') => `insert into public.work_claims (project_id, kind, skill_run_round_id${more}) values ('${APP}', '${kind}', '${JOB}'${v})`
    await db.exec(claim('upkeep'))
    await bad(claim('upkeep'))
    await bad(claim('fix', ', report_id', `, '${id(22)}'`))
    await bad(`insert into public.work_claims (project_id, kind) values ('${APP}', 'upkeep')`)
  })
  it('a deleted key leaves the job, a deleted app takes everything along', async () => {
    await db.exec(`insert into public.projects values ('${id(30)}'); insert into public.project_api_keys values ('${id(31)}', '${id(30)}'); ${run(id(32), id(30))}`)
    await db.exec(row({ skill_run_id: `'${id(32)}'`, project_id: `'${id(30)}'`, held_by_key: `'${id(31)}'` }))
    await db.exec(`delete from public.project_api_keys where id = '${id(31)}'`)
    expect((await db.query('select held_by, held_by_key from public.skill_run_rounds')).rows).toEqual([{ held_by: 'key', held_by_key: null }])
    await db.exec(`delete from public.projects where id = '${id(30)}'`)
    expect((await db.query('select id from public.skill_run_rounds')).rows).toEqual([])
  })
})

it('the way back removes upkeep and nothing else, and the migration can be applied again', async () => {
  const other = new PGlite()
  try {
    await other.exec(BASE)
    const shape = () => other.query(`select table_name, column_name from information_schema.columns where table_schema = 'public' order by 1, 2`)
    const rules = () => other.query(`select conrelid::regclass::text as t, conname, pg_get_constraintdef(oid) as def from pg_constraint where connamespace = 'public'::regnamespace and conname not in ('work_claims_kind_target', 'gate_runs_gate_check', 'work_hosts_takes_check') order by 1, 2`)
    const rows = () => other.query('select id, status from public.skill_runs')
    const before = [(await shape()).rows, (await rules()).rows, (await rows()).rows]
    await other.exec(`begin; ${SQL} commit;`)
    await other.exec(`${run()}; ${row()}; insert into public.gate_runs (project_id, gate) values ('${APP}', 'upkeep'); update public.work_hosts set takes = array['fresh_eyes', 'upkeep']`)
    await other.exec(BACK)
    expect([(await shape()).rows, (await rules()).rows, (await rows()).rows]).toEqual(before)
    expect((await other.query('select takes from public.work_hosts')).rows).toEqual([{ takes: ['fresh_eyes'] }])
    await expect(other.exec(`insert into public.gate_runs (project_id, gate) values ('${APP}', 'upkeep')`)).rejects.toThrow()
    await other.exec(`insert into public.gate_runs (project_id, gate) values ('${APP}', 'radar')`)
    await other.exec(`begin; ${SQL} commit;`)
  } finally {
    await other.close()
  }
}, 60_000)
