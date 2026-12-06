/**
 * Runs migration 20261208180000 on PGlite: each "Fix selected together" member
 * without a merge row gets its lead's newest merge row (the 72 h watch finds a
 * merge by merge_sha). A member already watched, a lead, a single fix and a
 * lead never merged are left alone. Idempotent, a no-op without the tables, and
 * the documented rollback removes only the copied rows.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261208180000_fix_merge_gates_combined_members.sql'), 'utf8')
const ROLLBACK = /-- Rollback[^\n]*\n((?:--(?! =)[^\n]*\n)+)/.exec(MIGRATION)![1]!.split('\n').map((l) => l.replace(/^--\s?/, '')).join('\n')

const P = '00000000-0000-0000-0000-0000000000a1'
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`
const LEAD = id(1), M1 = id(2), M2 = id(3), M_WATCHED = id(4), SOLO = id(5), LEAD2 = id(6), M_UNMERGED = id(7)
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create table public.fix_attempts (id uuid primary key, project_id uuid not null, report_id uuid, combined_into uuid);
    create table public.fix_merge_gates (
      id uuid primary key default gen_random_uuid(), fix_attempt_id uuid not null, project_id uuid not null, report_id uuid,
      repo text, pr_number integer, head_sha text not null, base_sha text, gates jsonb not null default '[]'::jsonb,
      passed boolean not null default false, auto_merge_state text not null default 'none', auto_merge_detail text,
      merged_at timestamptz, merge_sha text, evaluated_at timestamptz not null default now(),
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      unique (fix_attempt_id, head_sha));
    insert into public.fix_attempts values
      ('${LEAD}', '${P}', '${id(101)}', null), ('${M1}', '${P}', '${id(102)}', '${LEAD}'), ('${M2}', '${P}', '${id(103)}', '${LEAD}'),
      ('${M_WATCHED}', '${P}', '${id(104)}', '${LEAD}'), ('${SOLO}', '${P}', '${id(105)}', null),
      ('${LEAD2}', '${P}', '${id(106)}', null), ('${M_UNMERGED}', '${P}', '${id(107)}', '${LEAD2}');
    insert into public.fix_merge_gates (fix_attempt_id, project_id, report_id, repo, pr_number, head_sha, merged_at, merge_sha) values
      ('${LEAD}', '${P}', '${id(101)}', 'o/r', 7, 'aaa', '2026-12-04T00:00:00Z', 'old-merge'),
      ('${LEAD}', '${P}', '${id(101)}', 'o/r', 7, 'bbb', '2026-12-05T10:00:00Z', 'new-merge'),
      ('${M_WATCHED}', '${P}', '${id(104)}', 'o/r', 7, 'eee', '2026-12-05T10:00:00Z', 'own-merge'),
      ('${SOLO}', '${P}', '${id(105)}', 'o/r', 8, 'ccc', '2026-12-05T11:00:00Z', 'solo-merge'),
      ('${LEAD2}', '${P}', '${id(106)}', 'o/r', 9, 'ddd', null, null);`)
})
afterAll(async () => db.close())

const rowsOf = async (attempt: string) =>
  (await db.query<{ head_sha: string; merge_sha: string | null; report_id: string; gates: unknown; passed: boolean }>(
    `select head_sha, merge_sha, report_id, gates, passed from public.fix_merge_gates where fix_attempt_id = '${attempt}' order by created_at`)).rows

describe('migration 20261208180000', () => {
  it("gives each unwatched member its lead's newest merge row, and nothing else; a second run changes nothing", async () => {
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    for (const [m, rep] of [[M1, id(102)], [M2, id(103)]] as const) {
      expect(await rowsOf(m)).toEqual([{ head_sha: 'bbb', merge_sha: 'new-merge', report_id: rep, gates: [], passed: false }])
    }
    expect((await rowsOf(M_WATCHED)).map((r) => r.merge_sha)).toEqual(['own-merge'])
    expect(await rowsOf(M_UNMERGED)).toEqual([])
    expect((await db.query<{ n: number }>('select count(*)::int as n from public.fix_merge_gates')).rows[0]!.n).toBe(7)
  })

  it('the documented rollback removes only the copied rows', async () => {
    await db.exec(ROLLBACK)
    expect(await rowsOf(M1)).toEqual([])
    expect(await rowsOf(M2)).toEqual([])
    expect((await db.query<{ n: number }>('select count(*)::int as n from public.fix_merge_gates')).rows[0]!.n).toBe(5)
  })

  it('does nothing on a database without the tables', async () => {
    const empty = new PGlite()
    await expect(empty.exec(MIGRATION)).resolves.toBeDefined()
    await empty.close()
  })
})
