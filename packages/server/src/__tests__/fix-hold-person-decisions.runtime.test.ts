/**
 * Runs migration 20261216150000 on PGlite (review r3 P0-2; D22 as changed by the lead, 2026-12-10):
 * record_hold_decision keeps one person's decision per held fix in fix_hold_decisions, pinned to the
 * fix's head, never touches fix_decisions (ADR 0124: who decided the ship, nothing backfilled),
 * refuses a bad outcome or no person, and the migration runs twice.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261216150000_fix_hold_person_decisions.sql'), 'utf8')
const HELM = readFileSync(resolve(__dirname, '../../../../deploy/helm/migrations/20261216150000_fix_hold_person_decisions.sql'), 'utf8')
const P = '10000000-0000-4000-8000-000000000001'
const OPEN = '20000000-0000-4000-8000-000000000001'
const SHIPPED = '20000000-0000-4000-8000-000000000002'
const USER = '30000000-0000-4000-8000-000000000001'
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.projects (id uuid primary key);
    create table public.fix_attempts (id uuid primary key, project_id uuid not null references public.projects(id), commit_sha text, shipped_at timestamptz);
    create table public.fix_decisions (fix_attempt_id uuid primary key, decided_by_kind text not null);
    insert into public.projects values ('${P}');
    insert into public.fix_attempts values ('${OPEN}', '${P}', 'h-open', null), ('${SHIPPED}', '${P}', 'h-shipped', now() - interval '2 days');
    insert into public.fix_decisions values ('${SHIPPED}', 'fold_agent');
  `)
  await db.exec(MIGRATION)
  await db.exec(MIGRATION)
})
afterAll(async () => db.close())

const decide = async (attempt: string, outcome: string | null, user: string | null = USER, note: string | null = null) =>
  (await db.query<{ r: string }>('select public.record_hold_decision($1, $2, $3, $4) as r', [attempt, outcome, user, note])).rows[0]!.r
const row = async (attempt: string) => (await db.query<Record<string, unknown>>('select * from public.fix_hold_decisions where fix_attempt_id = $1', [attempt])).rows[0]

describe('migration 20261216150000', () => {
  it('the helm copy is byte-identical', () => {
    expect(HELM).toBe(MIGRATION)
  })

  it('records a person\'s decision pinned to the head; a second one replaces it', async () => {
    expect(await decide(OPEN, 'fine')).toBe('inserted')
    expect(await row(OPEN)).toMatchObject({ project_id: P, outcome: 'fine', evidence: 'console_session', decided_by: USER, head_sha: 'h-open', note: null })
    expect(await decide(OPEN, 'needs_fix', USER, '  still loops  ')).toBe('updated')
    expect(await row(OPEN)).toMatchObject({ outcome: 'needs_fix', note: 'still loops' })
    expect((await db.query('select 1 from public.fix_hold_decisions')).rows).toHaveLength(1)
  })

  it('never writes the ADR 0124 record of who decided the ship', async () => {
    expect(await decide(SHIPPED, 'fine')).toBe('inserted')
    expect((await db.query<Record<string, unknown>>('select * from public.fix_decisions')).rows).toEqual([{ fix_attempt_id: SHIPPED, decided_by_kind: 'fold_agent', override: null, override_reason: null }])
  })

  it('refuses an unknown outcome or no person; an unknown fix is no_attempt; only console_session evidence', async () => {
    await expect(decide(OPEN, 'ok')).rejects.toThrow(/fine or needs_fix/)
    await expect(decide(OPEN, null)).rejects.toThrow(/fine or needs_fix/)
    await expect(decide(OPEN, 'fine', null)).rejects.toThrow(/a person decides/)
    expect(await decide('20000000-0000-4000-8000-0000000000ff', 'fine')).toBe('no_attempt')
    await expect(db.exec(`update public.fix_hold_decisions set evidence = 'github_login' where fix_attempt_id = '${OPEN}'`)).rejects.toThrow(/evidence/)
  })

  it('"Merge anyway": fix_decisions.override takes merge_over_review only, and a reason of at most 500 characters', async () => {
    await db.exec(`update public.fix_decisions set override = 'merge_over_review', override_reason = 'read it' where fix_attempt_id = '${SHIPPED}'`)
    await expect(db.exec(`update public.fix_decisions set override = 'anything' where fix_attempt_id = '${SHIPPED}'`)).rejects.toThrow(/override/)
    await expect(db.exec(`update public.fix_decisions set override_reason = repeat('x', 501) where fix_attempt_id = '${SHIPPED}'`)).rejects.toThrow(/override_reason/)
    await db.exec(`update public.fix_decisions set override = null, override_reason = null where fix_attempt_id = '${SHIPPED}'`)
  })

  it('only the service role may call it or read the table', async () => {
    const grants = (await db.query<{ grantee: string }>(`select grantee from information_schema.routine_privileges where routine_name = 'record_hold_decision' and privilege_type = 'EXECUTE'`)).rows.map((r) => r.grantee)
    expect(grants).toContain('service_role')
    expect(grants).not.toContain('anon')
    expect(grants).not.toContain('authenticated')
    expect(grants).not.toContain('PUBLIC')
    const table = (await db.query<{ grantee: string }>(`select grantee from information_schema.table_privileges where table_name = 'fix_hold_decisions'`)).rows.map((r) => r.grantee)
    expect(table).not.toContain('anon')
    expect(table).not.toContain('authenticated')
    expect((await db.query<{ relrowsecurity: boolean }>(`select relrowsecurity from pg_class where relname = 'fix_hold_decisions'`)).rows[0]!.relrowsecurity).toBe(true)
  })
})
