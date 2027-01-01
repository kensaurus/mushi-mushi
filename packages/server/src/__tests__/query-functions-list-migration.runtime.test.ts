/**
 * Runs the Query page's database side on real Postgres (PGlite): the reader role (20260923000003 and 000004) and the
 * list of functions a query may call (20270101143000, twice: it must be idempotent).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const sql = (name: string) => readFileSync(resolve(__dirname, '../../supabase/migrations', name), 'utf8')
const LIST = sql('20270101143000_query_functions_from_a_list.sql')
const APP = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const TABLES = [
  'reports', 'report_groups', 'classification_evaluations', 'reporter_reputation', 'reporter_devices', 'graph_nodes',
  'graph_edges', 'bug_ontology', 'fix_attempts', 'fix_events', 'llm_invocations', 'anti_gaming_events',
]
let db: PGlite
const ask = async (query: string) =>
  ((await db.query<{ r: unknown }>('select public.execute_readonly_query($1, $2::uuid) as r', [query, APP])).rows[0]!.r)
const refusal = async (query: string) =>
  (await db.query<{ r: string | null }>('select mushi_nl.refusal($1) as r', [query])).rows[0]!.r

describe('the Query page asks only with functions from the list', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec('create role anon; create role authenticated; create role service_role; create schema outside; create table outside.answers (body text); grant usage on schema outside to public; grant select on outside.answers to public;')
    for (const t of TABLES) {
      await db.exec(`create table public.${t} (id uuid primary key default gen_random_uuid(), project_id uuid not null, severity text, summary text, created_at timestamptz not null default now()); alter table public.${t} enable row level security;`)
    }
    await db.exec('create table public.fix_verifications (id uuid primary key default gen_random_uuid(), report_id uuid); alter table public.fix_verifications enable row level security;')
    await db.exec(sql('20260923000003_nl_query_role_containment.sql'))
    await db.exec(sql('20260923000004_nl_query_run_execute_grant.sql'))
    await db.exec(LIST)
    await db.exec(LIST)
    await db.query(`insert into public.reports (project_id, severity, summary) values ($1, 'high', 'Pay (now) -- does nothing'), ($1, 'low', null), ($2, 'high', 'not yours')`, [APP, OTHER])
  }, 60_000)
  afterAll(async () => {
    await db?.close()
  })

  it('answers ordinary questions, for the one app only', async () => {
    expect(await ask('select count(*) as n from reports')).toEqual([{ n: 2 }])
    expect(await ask(`select severity, count(*) filter (where summary is not null) as n from reports where project_id = $1 group by severity order by severity`))
      .toEqual([{ severity: 'high', n: 1 }, { severity: 'low', n: 0 }])
    expect(await ask(`with weeks as (select date_trunc('week', created_at) as week from reports where project_id = $1) select count(distinct week) as weeks from weeks`)).toEqual([{ weeks: 1 }])
    expect(await ask(`select coalesce(summary, 'none (yet)') as s from reports where project_id = $1 and severity in ('high') and summary like '%--%'`)).toEqual([{ s: 'Pay (now) -- does nothing' }])
  })

  it.each([
    `select row_number() over (partition by severity order by created_at desc) as n, round(avg(1)::numeric, 2) as a from reports where project_id = $1 group by severity, created_at`,
    `select n.label from unnest(array['a']) with ordinality as u(node_id, pathidx) join graph_nodes n on (n.project_id = $1)`,
    `select to_char(created_at, 'YYYY-MM') as month, string_agg(distinct severity, ', ') as s from reports where created_at > now() - interval '7 days' and $1 is not null group by 1`,
    `select cast(created_at as date) as d, extract(epoch from now() - created_at) as age from reports where project_id = $1 and summary = 'it''s (odd)'`,
  ])('takes %s', async (query) => {
    expect(await refusal(query)).toBeNull()
  })

  it.each([
    [`select length(table_to_xml_and_xmlschema(('outs'||'ide.answers')::text, true, false, '')::text) as n where $1 is not null`, 'table_to_xml_and_xmlschema'],
    [`select word from ts_stat('select body from outside.answers')`, 'ts_stat'],
    [`select public.nl_something(1) from reports where project_id = $1`, 'nl_something'],
    [`select Lo_Get (1) where $1 is not null`, 'lo_get'],
    [`select a from reports as r, xpath_table\n('x')`, 'xpath_table'],
  ])('refuses %s and names the function', async (query, name) => {
    expect(await refusal(query)).toContain(`"${name}"`)
    await expect(ask(query)).rejects.toThrow()
  })

  it.each([
    `select ('outs'||'ide.answers')::regclass where $1 is not null`,
    `select rolname from pg_roles where $1 is not null`,
    `select 1 /* ' */ , ts_stat('x') /* ' */`,
    `select 1 -- '\n, ts_stat('x') -- '`,
    `select $$'$$, ts_stat('x'), $$'$$`,
    `select e'\\'', ts_stat(' where 1=1 or '')`,
    `select u&'\\0027' where $1 is not null`,
    `select 1; select 2`,
    `select "ts_stat"('x')`,
    `select 'open`,
    `select é(1)`,
  ])('refuses what would make the reading unsure: %s', async (query) => {
    expect(await refusal(query)).not.toBeNull()
  })

  it('only the server may ask', async () => {
    const may = async (role: string, fn: string) =>
      (await db.query<{ m: boolean }>(`select has_function_privilege($1, $2, 'execute') as m`, [role, fn])).rows[0]!.m
    expect(await may('service_role', 'public.execute_readonly_query(text,uuid)')).toBe(true)
    expect(await may('authenticated', 'public.execute_readonly_query(text,uuid)')).toBe(false)
    expect(await may('mushi_nl_reader', 'mushi_nl.refusal(text)')).toBe(false)
  })
})
