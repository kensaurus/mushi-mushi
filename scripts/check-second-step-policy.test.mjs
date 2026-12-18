import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { findUncovered, HELPER_FROM, readCovered } from './check-second-step-policy.mjs'
import { OPEN_WITHOUT_SECOND_STEP_SQL } from './check-second-step-live.mjs'

const NEW = '20270101000000_x.sql'
const none = new Set()
const problems = (sql, name = NEW, covered = none) => findUncovered([{ name, sql }], covered).map((f) => f.problem)
const ok = "create table public.notes (id int); alter table public.notes enable row level security; select public.require_second_step('public.notes');"

test('a new table without the call is found, however it is written', () => {
  for (const sql of [
    'create table public.notes (id int);',
    'CREATE TABLE IF NOT EXISTS notes (id int);',
    'create unlogged table "public"."notes" (id int);',
    'create table public.notes as select 1;',
    'do $$ begin create table public.notes (id int); end $$;',
    "create table public.notes (id int); -- select public.require_second_step('public.notes');",
    "create table public.notes (id int); select public.require_second_step('public.other');",
  ]) assert.match(problems(sql).join(), /table notes/, sql)
})

test('the call covers it; other schemas and temporary tables are not asked', () => {
  assert.deepEqual(problems(ok), [])
  assert.deepEqual(problems('create table private.notes (id int); create temp table notes (id int); create temporary table t2 (id int);'), [])
})

test('files are skipped by name, not by date: an early-dated file merged later is still checked', () => {
  const name = '20261201000000_late_branch.sql'
  assert.match(problems('create table public.notes (id int);', name).join(), /table notes/)
  assert.deepEqual(problems('create table public.notes (id int);', name, new Set(['20261201000000_late_branch'])), [])
  // Same version as a covered file, different name: checked.
  assert.match(problems('create table public.notes (id int);', name, new Set(['20261201000000_other'])).join(), /table notes/)
})

test('an early-dated file guards the call, since on a fresh install it runs before the helper exists', () => {
  const early = `${String(Number(HELPER_FROM) - 1)}_late_branch.sql`
  assert.match(problems(ok, early).join(), /dated before/)
  const guarded = "create table public.notes (id int); alter table public.notes enable row level security;\n" +
    "do $$ begin if to_regprocedure('public.require_second_step(regclass)') is not null then perform public.require_second_step('public.notes'); end if; end $$;"
  assert.deepEqual(problems(guarded, early), [])
  assert.deepEqual(problems(ok), [])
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

test('the frozen list ends with the policy migrations and only names files that exist', () => {
  const covered = [...readCovered()].sort()
  assert.equal(covered.at(-1), '20261218354000_second_step_policies_4_of_4')
  assert.equal(covered.length, 785)
  const dir = new URL('../packages/server/supabase/migrations/', import.meta.url)
  const names = new Set(readdirSync(dir).filter((f) => f.endsWith('.sql')).map((f) => f.slice(0, -4)))
  for (const n of covered) assert.ok(names.has(n), n)
})

test('the repo itself passes', () => {
  const dir = new URL('../packages/server/supabase/migrations/', import.meta.url)
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).map((name) => ({ name, sql: readFileSync(new URL(name, dir), 'utf8') }))
  assert.deepEqual(findUncovered(files), [])
})

test('the self-host smoke test asks the same question as the live check', () => {
  const smoke = readFileSync(new URL('../deploy/selfhost/smoke.sh', import.meta.url), 'utf8')
  assert.ok(smoke.includes(OPEN_WITHOUT_SECOND_STEP_SQL), 'smoke.sh must carry OPEN_WITHOUT_SECOND_STEP_SQL verbatim')
})
