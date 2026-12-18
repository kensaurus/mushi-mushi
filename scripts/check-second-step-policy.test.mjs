import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { COVERED_UP_TO, findUncovered } from './check-second-step-policy.mjs'

const NEW = '20270101000000_x.sql'
const problems = (sql, name = NEW) => findUncovered([{ name, sql }]).map((f) => f.problem)

test('a new table without the call is found, however it is written', () => {
  for (const sql of [
    'create table public.notes (id int);',
    'CREATE TABLE IF NOT EXISTS notes (id int);',
    'create unlogged table "public"."notes" (id int);',
    'create table public.notes as select 1;',
    "do $$ begin create table public.notes (id int); end $$;",
    "create table public.notes (id int); -- select public.require_second_step('public.notes');",
    "create table public.notes (id int); select public.require_second_step('public.other');",
  ]) assert.match(problems(sql).join(), /table notes/, sql)
})

test('the call covers it; other schemas, temporary tables and older files are not asked', () => {
  assert.deepEqual(problems("create table public.notes (id int); alter table public.notes enable row level security; select public.require_second_step('public.notes');"), [])
  assert.deepEqual(problems('create table private.notes (id int); create temp table notes (id int); create temporary table t2 (id int);'), [])
  assert.deepEqual(problems('create table public.notes (id int);', `${COVERED_UP_TO}_x.sql`), [])
})

test('a view runs with the reader\'s rights, or signed-in people cannot read it', () => {
  assert.match(problems('create or replace view public.v as select 1;').join(), /view v/)
  assert.match(problems('create materialized view public.v as select 1;').join(), /view v/)
  assert.match(problems('create view public.v with (security_invoker = false) as select 1;').join(), /view v/)
  assert.deepEqual(problems('create view public.v with (security_invoker = true) as select 1;'), [])
  assert.deepEqual(problems('create materialized view public.v as select 1; revoke all on public.v from public, anon, authenticated;'), [])
})

test('nothing may take the rule off a table', () => {
  for (const sql of ['drop policy if exists second_step_required on public.reports;', 'alter policy second_step_required on public.reports using (true);', 'alter table public.reports disable row level security;']) {
    assert.equal(problems(sql).length, 1, sql)
  }
})

test('the repo itself passes, and the covering migrations are there', () => {
  const dir = new URL('../packages/server/supabase/migrations/', import.meta.url)
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).map((name) => ({ name, sql: readFileSync(new URL(name, dir), 'utf8') }))
  assert.ok(files.some((f) => f.name.startsWith(COVERED_UP_TO)))
  assert.deepEqual(findUncovered(files), [])
})
