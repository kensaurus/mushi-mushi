/**
 * FILE: packages/server/src/__tests__/migration-safety.test.ts
 * PURPOSE: The Migrations item of Mushi check (release flag
 *          pr_check_migration_safety): each rule on added SQL, positive and
 *          negative; removed lines, comments, case and split statements; the
 *          waiver; holds against notes. Fixtures are synthetic.
 */

import { describe, expect, it } from 'vitest'
import { HOLD_RULES, isMigrationFile, migrationSafetyHits, migrationSafetyItem, type MigrationRuleId } from '../../supabase/functions/_shared/migration-safety.ts'

const FILE = 'supabase/migrations/20990101000000_example.sql'
/** A new migration file: every line added. */
const added = (sql: string, filename = FILE) => {
  const lines = sql.split('\n')
  return { filename, patch: [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n') }
}
const rules = (sql: string): MigrationRuleId[] => migrationSafetyHits([added(sql)]).hits.map((h) => h.rule)
/** Hold rules only (the notes are asserted on their own). */
const holds = (sql: string): MigrationRuleId[] => rules(sql).filter((r) => HOLD_RULES.has(r))

describe('migration files', () => {
  it('reads migrations folders and top-level supabase SQL, not other SQL', () => {
    expect(isMigrationFile('supabase/migrations/1_a.sql')).toBe(true)
    expect(isMigrationFile('db/migrate/2_b.sql')).toBe(true)
    expect(isMigrationFile('supabase/seed.sql')).toBe(true)
    expect(isMigrationFile('docs/queries/report.sql')).toBe(false)
    expect(isMigrationFile('supabase/migrations/readme.md')).toBe(false)
  })
})

describe('each rule, positive and negative', () => {
  it('drop-policy: a dropped policy holds; dropped and created again under the same name does not', () => {
    expect(holds('drop policy owner_reads on public.items;')).toEqual(['drop-policy'])
    expect(holds('drop policy if exists owner_reads on items;\ncreate policy owner_reads on items for select using (true);')).toEqual([])
    expect(holds('drop policy if exists "Owner reads" on public.items;\ncreate policy "Owner reads" on public.items for select using (owner_id = auth.uid());')).toEqual([])
    // Created again on another table is not the same policy.
    expect(holds('drop policy owner_reads on items;\ncreate policy owner_reads on other_items for select using (true);')).toEqual(['drop-policy'])
  })

  it('alter-policy: a changed policy holds; a rename does not', () => {
    expect(holds('alter policy owner_reads on items using (owner_id = auth.uid());')).toEqual(['alter-policy'])
    expect(holds('alter policy owner_reads on items rename to owner_can_read;')).toEqual([])
  })

  it('rls-disabled: disable and no force hold; enable does not', () => {
    expect(holds('set lock_timeout = \'5s\';\nalter table items disable row level security;')).toEqual(['rls-disabled'])
    expect(holds('set lock_timeout = \'5s\';\nalter table items no force row level security;')).toEqual(['rls-disabled'])
    expect(holds('set lock_timeout = \'5s\';\nalter table items enable row level security;')).toEqual([])
  })

  it('revoke: on an existing object it holds; on something this file creates it does not', () => {
    expect(holds('revoke select on public.items from anon;')).toEqual(['revoke'])
    expect(holds('revoke execute on function public.count_items() from anon;')).toEqual(['revoke'])
    expect(holds('create or replace function public.count_items() returns int language sql as $$ select 1 $$;\nrevoke all on function public.count_items() from public, anon;')).toEqual([])
    expect(holds('create table public.notes (id uuid primary key);\nrevoke all on table public.notes from anon, authenticated;')).toEqual([])
    // Schema-wide revokes always hold: nothing in the file creates "every table".
    expect(holds('revoke select on all tables in schema public from anon;')).toEqual(['revoke'])
    expect(holds('grant select on items to authenticated;')).toEqual([])
  })

  it('drop-column: holds; adding a column does not', () => {
    expect(holds('set lock_timeout = \'5s\';\nalter table items drop column legacy_note;')).toEqual(['drop-column'])
    expect(holds('set lock_timeout = \'5s\';\nalter table items add column note text;')).toEqual([])
  })

  it('drop-table: an existing table holds; a table this file created does not', () => {
    expect(holds('drop table if exists public.old_items;')).toEqual(['drop-table'])
    expect(holds('create table tmp_items (id int);\ndrop table tmp_items;')).toEqual([])
  })

  it('add-not-null-without-default: holds; with a default, nullable, or on a new table it does not', () => {
    expect(holds('set lock_timeout = \'5s\';\nalter table items add column tier text not null;')).toEqual(['add-not-null-without-default'])
    expect(holds('set lock_timeout = \'5s\';\nalter table items add column tier text not null default \'free\';')).toEqual([])
    expect(holds('set lock_timeout = \'5s\';\nalter table items add column tier text;')).toEqual([])
    expect(holds('create table items (id int);\nalter table items add column tier text not null;')).toEqual([])
    // A constraint clause is not a column.
    expect(holds('set lock_timeout = \'5s\';\nalter table items add constraint tier_ok check (tier is not null);')).toEqual([])
  })

  it('alter-column-type: holds; other column changes do not', () => {
    expect(holds('set lock_timeout = \'5s\';\nalter table items alter column price type numeric(12,2);')).toEqual(['alter-column-type'])
    expect(holds('set lock_timeout = \'5s\';\nalter table items alter column price set data type bigint;')).toEqual(['alter-column-type'])
    expect(holds('set lock_timeout = \'5s\';\nalter table items alter column price set default 0;')).toEqual([])
  })

  it('index-not-concurrent is a note: a plain index on an existing table, never concurrently or on a new table', () => {
    expect(rules('create index items_owner_idx on items (owner_id);')).toEqual(['index-not-concurrent'])
    expect(rules('create index concurrently items_owner_idx on items (owner_id);')).toEqual([])
    expect(rules('create table items (id int, owner_id uuid);\ncreate index items_owner_idx on items (owner_id);')).toEqual([])
    expect(HOLD_RULES.has('index-not-concurrent')).toBe(false)
  })

  it('no-lock-timeout is a note, once per file, and not after set lock_timeout', () => {
    expect(rules('alter table items add column a text;\nalter table items add column b text;')).toEqual(['no-lock-timeout'])
    expect(rules("set lock_timeout = '5s';\nalter table items add column a text;")).toEqual([])
    expect(rules("set local lock_timeout to '3s';\nalter table items add column a text;")).toEqual([])
    expect(HOLD_RULES.has('no-lock-timeout')).toBe(false)
  })
})

describe('what counts as added SQL', () => {
  it('a removed DROP POLICY line is not a hit', () => {
    const patch = ['@@ -1,2 +1,1 @@', '-drop policy owner_reads on items;', ' select 1;'].join('\n')
    expect(migrationSafetyHits([{ filename: FILE, patch }]).hits).toEqual([])
  })

  it('a rule inside a line or block comment is not a hit', () => {
    expect(rules('-- drop policy owner_reads on items;\nselect 1;')).toEqual([])
    expect(rules('-- old note; drop policy owner_reads on items\nselect 1;')).toEqual([])
    expect(rules('/* revoke select on items from anon; */\nselect 1;')).toEqual([])
    expect(rules('/* step 2; revoke select on items from anon */ select 1;')).toEqual([])
  })

  it('a comment above a statement does not hide it', () => {
    expect(holds('-- the screen reads items through an RPC now\nrevoke select on items from anon;')).toEqual(['revoke'])
  })

  it('upper and mixed case hit the same rules', () => {
    expect(holds('DROP POLICY owner_reads ON public.items;')).toEqual(['drop-policy'])
    expect(holds('Revoke Select On Items From Anon;')).toEqual(['revoke'])
  })

  it('a statement split over three lines is read as one', () => {
    expect(holds("set lock_timeout = '5s';\nalter table items\n  add column tier text\n  not null;")).toEqual(['add-not-null-without-default'])
    const hits = migrationSafetyHits([added('select 1;\nrevoke select\n  on public.items\n  from anon;')]).hits
    expect(hits.map((h) => h.rule)).toEqual(['revoke'])
    expect(hits[0]!.line).toBe(2)
  })

  it('text in a function body or a string is never a statement', () => {
    expect(holds("create or replace function f() returns void language plpgsql as $$ begin execute 'drop policy p on items'; end $$;")).toEqual([])
    expect(holds("create or replace function g() returns void language plpgsql as $body$\nbegin\n  revoke select on items from anon;\nend\n$body$;")).toEqual([])
    expect(holds("insert into notes (body) values ('revoke select on items from anon; drop table items;');")).toEqual([])
  })

  it('a statement only partly in the diff counts when one of its lines was added', () => {
    const patch = ['@@ -1,3 +1,3 @@', ' revoke select', '-  on public.items_old', '+  on public.items', ' from anon;'].join('\n')
    expect(migrationSafetyHits([{ filename: FILE, patch }]).hits.map((h) => h.rule)).toEqual(['revoke'])
  })

  it('a migration file GitHub sent no diff for is not checked, never a pass', () => {
    const item = migrationSafetyItem([{ filename: FILE, patch: null }])
    expect(item.status).toBe('not_checked')
  })

  it('a deleted migration file is not read', () => {
    expect(migrationSafetyItem([{ filename: FILE, patch: null, status: 'removed' }]).status).toBe('not_needed')
  })
})

describe('the waiver', () => {
  it('a waiver with a reason clears that rule for that statement only', () => {
    expect(holds('-- mushi:allow revoke anon never read items; the screen uses an RPC\nrevoke select on items from anon;')).toEqual([])
    expect(holds('-- mushi:allow revoke anon never read items\nrevoke select on items from anon;\nrevoke select on orders from anon;')).toEqual(['revoke'])
  })

  it('a waiver with no reason is itself a hit, and does not clear the rule', () => {
    expect(holds('-- mushi:allow revoke\nrevoke select on items from anon;').sort()).toEqual(['bare-waiver', 'revoke'])
  })

  it('a waiver for another rule does not clear this one', () => {
    expect(holds('-- mushi:allow drop-column moved to items_archive\nrevoke select on items from anon;')).toEqual(['revoke'])
  })
})

describe('the Mushi check item', () => {
  it('no migration: nothing to check', () => {
    expect(migrationSafetyItem([{ filename: 'src/app.ts', patch: '@@ -0,0 +1 @@\n+x' }]).status).toBe('not_needed')
  })

  it('a hold: Needs you, with the first problem, its line and the waiver to use', () => {
    const item = migrationSafetyItem([added('select 1;\nrevoke select on items from anon;')])
    expect(item.status).toBe('fail')
    expect(item.label).toBe('Migrations: 1 risky statement')
    expect(item.detail).toContain(`${FILE}:2`)
    expect(item.detail).toContain('-- mushi:allow revoke <why>')
  })

  it('notes only: OK with the notes kept aside, never a hold and never listed as problems', () => {
    const item = migrationSafetyItem([added('create index items_owner_idx on items (owner_id);')])
    expect(item.status).toBe('pass')
    expect(item.label).toBe('Migrations: nothing risky, 1 note')
    expect(item.hits).toBeUndefined()
    expect(item.evidence?.notes.map((h) => h.rule)).toEqual(['index-not-concurrent'])
  })

  it('a hold with notes lists only the hold as a problem', () => {
    const item = migrationSafetyItem([added('revoke select on items from anon;\ncreate index items_owner_idx on items (owner_id);')])
    expect(item.hits?.map((h) => h.rule)).toEqual(['revoke'])
    expect(item.evidence?.notes.map((h) => h.rule)).toEqual(['index-not-concurrent'])
  })

  it('clean SQL: OK', () => {
    const item = migrationSafetyItem([added("set lock_timeout = '5s';\nalter table items add column note text;")])
    expect(item).toMatchObject({ status: 'pass', label: 'Migrations: nothing risky' })
  })
})
