/**
 * Runs migration 20261208150100 (clear the pre-sieve skill picks) on PGlite:
 * each keyword-map default ("Default recommendation for …") is kept in
 * recommended_skills_meta as legacy_keyword and cleared from recommended_skills; a pick
 * with its own rationale (alone or beside a default), a row the sieve decided, an empty
 * pick and a report with no pick are untouched; updated_at is never stamped; a second run
 * changes nothing; and the rollback in the file's header restores every pick.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261208150100_skill_recommendation_clear_legacy.sql'), 'utf8')
// The ROLLBACK block of the header, uncommented.
const ROLLBACK = (/-- ROLLBACK[^\n]*\n((?:--   .*\n)+)/.exec(MIGRATION)?.[1] ?? '')
  .split('\n')
  .map((l) => l.replace(/^--\s{3}/, ''))
  .join('\n')

const LEGACY = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003']
const SIEVE = '00000000-0000-4000-8000-000000000004'
const EMPTY = '00000000-0000-4000-8000-000000000005'
const NONE = '00000000-0000-4000-8000-000000000006'
const OWN = '00000000-0000-4000-8000-000000000007'
const MIXED = '00000000-0000-4000-8000-000000000008'
const BARE = '00000000-0000-4000-8000-000000000009'
const DEFAULT_BUG = { slug: 'debug-error', rationale: 'Default recommendation for bug bugs.' }
const DEFAULT_VISUAL = { slug: 'enhance-web-ui', rationale: 'Default recommendation for visual bugs.' }
const DEFAULT_UX = { slug: 'audit-ux', rationale: 'Default recommendation for confusing bugs.' }
const OWN_PICK = { slug: 'plan-dead-code', rationale: 'Plan-only dead-code audit: unused files, exports and deps.' }
const j = (v: unknown) => JSON.stringify(v)
const STAMP = '2026-11-01T00:00:00+00:00'

let db: PGlite
type Row = { id: string; skills: unknown; meta: { path?: string; skills?: unknown } | null; updated_at: string }
const rows = async () =>
  (await db.query<Row>(`select id::text, recommended_skills skills, recommended_skills_meta meta, updated_at::text from public.reports order by id`)).rows
const byId = async (id: string) => (await rows()).find((r) => r.id === id)!

beforeAll(async () => {
  db = new PGlite()
  // The columns this migration reads, and the updated_at trigger the hosted table has.
  await db.exec(`
    create table public.reports (
      id uuid primary key,
      recommended_skills jsonb,
      recommended_skills_meta jsonb,
      updated_at timestamptz not null default now()
    );
    create function public.set_updated_at() returns trigger language plpgsql as $$
    begin new.updated_at := now(); return new; end $$;
    create trigger reports_updated_at before update on public.reports
      for each row execute function public.set_updated_at();
    insert into public.reports (id, recommended_skills, recommended_skills_meta, updated_at) values
      ('${LEGACY[0]}', '${j([DEFAULT_BUG])}', null, '${STAMP}'),
      ('${LEGACY[1]}', '${j([DEFAULT_BUG, DEFAULT_VISUAL])}', null, '${STAMP}'),
      ('${LEGACY[2]}', '${j([DEFAULT_UX])}', null, '${STAMP}'),
      ('${OWN}', '${j([OWN_PICK])}', null, '${STAMP}'),
      ('${MIXED}', '${j([DEFAULT_BUG, OWN_PICK])}', null, '${STAMP}'),
      ('${BARE}', '["debug-error"]', null, '${STAMP}'),
      ('${SIEVE}', '[{"slug":"perf"}]', '{"path":"vector","decided_at":"2026-12-08T00:00:00Z"}', '${STAMP}'),
      ('${EMPTY}', '[]', null, '${STAMP}'),
      ('${NONE}', null, null, '${STAMP}');
  `)
})
afterAll(async () => db.close())

describe('migration 20261208150100', () => {
  it('keeps each keyword-map default as legacy_keyword and clears it', async () => {
    await db.exec(MIGRATION)
    for (const [id, old] of [
      [LEGACY[0], [DEFAULT_BUG]],
      [LEGACY[1], [DEFAULT_BUG, DEFAULT_VISUAL]],
      [LEGACY[2], [DEFAULT_UX]],
    ] as const) {
      const r = await byId(id!)
      expect(r.skills).toEqual([])
      expect(r.meta).toEqual({ path: 'legacy_keyword', skills: old })
    }
  })

  it('a pick with its own rationale stays shown, alone or beside a default (lead, 2026-12-06)', async () => {
    expect(await byId(OWN)).toMatchObject({ skills: [OWN_PICK], meta: null })
    expect(await byId(MIXED)).toMatchObject({ skills: [DEFAULT_BUG, OWN_PICK], meta: null })
    expect(await byId(BARE)).toMatchObject({ skills: ['debug-error'], meta: null })
  })

  it('leaves the sieve-decided row, an empty pick and a report with no pick alone', async () => {
    expect(await byId(SIEVE)).toMatchObject({ skills: [{ slug: 'perf' }], meta: { path: 'vector' } })
    expect(await byId(EMPTY)).toMatchObject({ skills: [], meta: null })
    expect(await byId(NONE)).toMatchObject({ skills: null, meta: null })
  })

  it('never stamps updated_at, and the trigger still works outside the migration', async () => {
    for (const r of await rows()) expect(new Date(r.updated_at).toISOString()).toBe(new Date(STAMP).toISOString())
    await db.exec(`update public.reports set recommended_skills = '[]' where id = '${EMPTY}'`)
    expect(new Date((await byId(EMPTY)).updated_at).getTime()).toBeGreaterThan(new Date(STAMP).getTime())
    // Put the stamp back without the trigger, as the migration writes.
    await db.exec(`begin; set local session_replication_role = replica; update public.reports set updated_at = '${STAMP}' where id = '${EMPTY}'; commit;`)
  })

  it('is idempotent: a second run changes nothing', async () => {
    const before = await rows()
    await db.exec(MIGRATION)
    expect(await rows()).toEqual(before)
  })

  it('the rollback in its header restores every pick and drops the marker', async () => {
    expect(ROLLBACK).toContain('legacy_keyword')
    await db.exec(ROLLBACK)
    expect(await byId(LEGACY[1]!)).toMatchObject({ skills: [DEFAULT_BUG, DEFAULT_VISUAL], meta: null })
    expect(await byId(LEGACY[2]!)).toMatchObject({ skills: [DEFAULT_UX], meta: null })
    expect(await byId(OWN)).toMatchObject({ skills: [OWN_PICK], meta: null })
    expect(await byId(SIEVE)).toMatchObject({ meta: { path: 'vector' } })
    for (const r of await rows()) expect(new Date(r.updated_at).toISOString()).toBe(new Date(STAMP).toISOString())
  })

  it('works in batches of at most 500 rows', () => {
    expect(MIGRATION).toMatch(/limit 500\b/)
    expect(MIGRATION).toMatch(/exit when v_batch < 500/)
    expect(MIGRATION).not.toMatch(/limit (50[1-9]|5[1-9]\d|[6-9]\d\d|\d{4,})\b/)
  })
})
