/**
 * FILE: packages/server/src/__tests__/drop-experiments.runtime.test.ts
 * PURPOSE: MB-118, migration 20261214100000 on a real Postgres (PGlite).
 *          - With no experiment assignment it keeps the rows in a backup table, re-creates the
 *            two functions that named the tables without that code, and drops the tables.
 *          - With an assignment it raises and changes nothing.
 *          - Its function bodies are the repo's own (20261202300000, 20261213100000) minus only
 *            the experiment block: the file states what runs, with no run-time text editing.
 *          Made-up ids.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { describe, expect, it } from 'vitest'

const DIR = resolve(__dirname, '../../supabase/migrations')
const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8').replace(/\r\n/g, '\n')
const DROP = read('20261214100000_drop_experiments.sql')

const EXP = '00000000-0000-4000-8000-0000000000e1'
const VAR = '00000000-0000-4000-8000-0000000000e2'

/** The minimum the migration touches: the three tables, a mushi schema and the client roles. */
async function freshDb(): Promise<PGlite> {
  const db = new PGlite()
  await db.waitReady
  await db.exec(`
    create role anon; create role authenticated;
    create schema mushi;
    create table public.experiments (id uuid primary key, project_id uuid, name text not null);
    create table public.experiment_variants (id uuid primary key, experiment_id uuid not null references public.experiments(id) on delete cascade, name text not null);
    create table public.experiment_assignments (id uuid primary key default gen_random_uuid(), experiment_id uuid not null references public.experiments(id),
      variant_id uuid not null references public.experiment_variants(id), reporter_token text, end_user_id uuid);
    insert into public.experiments values ('${EXP}', null, 'CTA colour');
    insert into public.experiment_variants values ('${VAR}', '${EXP}', 'Control');
  `)
  return db
}

const exists = async (db: PGlite, name: string) =>
  (await db.query<{ ok: boolean }>(`select to_regclass($1) is not null as ok`, [name])).rows[0]!.ok

/** A function's CREATE statement in a migration file, from its header to the end of its body. */
function functionBlock(sql: string, header: string): string {
  const start = sql.indexOf(header)
  expect(start).toBeGreaterThan(-1)
  const tag = /\bas\s+(\$[A-Za-z_]*\$)/.exec(sql.slice(start))!
  const bodyStart = start + tag.index + tag[0].length
  return sql.slice(start, sql.indexOf(tag[1]!, bodyStart) + tag[1]!.length + 1)
}

/** Remove the lines from `first` through `last` and the blank line after them. */
function without(block: string, first: string, last: string): string {
  const a = block.indexOf(first)
  const b = block.indexOf(last, a) + last.length
  expect(a).toBeGreaterThan(-1)
  return block.slice(0, a) + block.slice(b + 2)
}

describe('migration 20261214100000_drop_experiments', () => {
  it('keeps the rows, re-creates both functions without the experiment code, and drops the tables', async () => {
    const db = await freshDb()
    await db.exec(DROP)
    for (const t of ['public.experiments', 'public.experiment_variants', 'public.experiment_assignments']) {
      expect(await exists(db, t), t).toBe(false)
    }
    const backup = await db.query<{ source_table: string; name: string }>(
      `select source_table, row->>'name' as name from mushi.mb118_experiments_backup order by source_table`,
    )
    expect(backup.rows).toEqual([
      { source_table: 'experiment_variants', name: 'Control' },
      { source_table: 'experiments', name: 'CTA colour' },
    ])
    const fns = await db.query<{ name: string; src: string }>(
      `select proname as name, prosrc as src from pg_proc where oid in
         ('public.erase_subject_unchecked(uuid, text, boolean)'::regprocedure, 'mushi.rekey_reporter_tokens()'::regprocedure)`,
    )
    expect(fns.rows.map((r) => r.name).sort()).toEqual(['erase_subject_unchecked', 'rekey_reporter_tokens'])
    for (const f of fns.rows) expect(f.src, f.name).not.toMatch(/experiment/i)
    const acl = await db.query<{ ok: boolean }>(`select has_table_privilege('anon', 'mushi.mb118_experiments_backup', 'select') as ok`)
    expect(acl.rows[0]!.ok).toBe(false)
    await db.close()
  })

  it('stops and changes nothing when an experiment assignment exists', async () => {
    const db = await freshDb()
    await db.exec(`insert into public.experiment_assignments (experiment_id, variant_id, reporter_token) values ('${EXP}', '${VAR}', 'rk1_x')`)
    await expect(db.exec(DROP)).rejects.toThrow(/MB-118: 1 experiment assignments exist/)
    await db.exec('rollback')
    expect(await exists(db, 'public.experiments')).toBe(true)
    expect(await exists(db, 'public.experiment_assignments')).toBe(true)
    expect(await exists(db, 'mushi.mb118_experiments_backup')).toBe(false)
    await db.close()
  })

  it('runs the repo\'s own function bodies, minus only the experiment block', () => {
    expect(DROP).not.toMatch(/pg_get_functiondef|regexp_replace\(|execute\s+d\b/i)
    const erase = without(
      functionBlock(read('20261202300000_subject_rights_and_log_retention.sql'), 'create or replace function public.erase_subject(').replace(
        'create or replace function public.erase_subject(',
        'create or replace function public.erase_subject_unchecked(',
      ),
      '    delete from public.experiment_assignments x',
      "    v_out := v_out || jsonb_build_object('experiment_assignments', v_n); v_total := v_total + v_n;",
    )
    expect(functionBlock(DROP, 'create or replace function public.erase_subject_unchecked(')).toBe(erase)
    const rekey = without(
      functionBlock(read('20261213100000_rekey_reporter_tokens_matches_repo.sql'), 'create or replace function mushi.rekey_reporter_tokens()'),
      '  update public.experiment_assignments t',
      "  table_name := 'experiment_assignments'; converted := n; skipped := s; return next;",
    )
    expect(functionBlock(DROP, 'create or replace function mushi.rekey_reporter_tokens()')).toBe(rekey)
  })
})
