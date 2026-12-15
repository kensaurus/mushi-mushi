/**
 * Runs migration 20261217120000 on PGlite (review r4 P0-1, completion review 2026-12-15): a
 * verified "fine" and its read_via are stored in one statement. A "fine" without read_via is
 * refused, so no new "fine" is ever stored with read_via null (null reads as cleared to fold-holds,
 * the merge path and the Mushi check). The helm copy is byte-identical and the migration runs twice.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8')
const HOLDS = read('../../supabase/migrations/20261216150000_fix_hold_person_decisions.sql')
const READS = read('../../supabase/migrations/20261217100000_sign_off_reads_and_owner_targets.sql')
const MIGRATION = read('../../supabase/migrations/20261217120000_hold_decision_read_via_atomic.sql')
const HELM = read('../../../../deploy/helm/migrations/20261217120000_hold_decision_read_via_atomic.sql')

const P = '10000000-0000-4000-8000-000000000001'
const A1 = '20000000-0000-4000-8000-000000000001'
const A2 = '20000000-0000-4000-8000-000000000002'
const U = '30000000-0000-4000-8000-000000000001'
const PROOF = '60000000-0000-4000-8000-000000000001'
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.projects (id uuid primary key);
    create table public.project_settings (project_id uuid primary key);
    create table public.fix_attempts (id uuid primary key, project_id uuid not null references public.projects(id), commit_sha text, shipped_at timestamptz);
    create table public.fix_decisions (fix_attempt_id uuid primary key, decided_by_kind text not null);
    insert into public.projects values ('${P}');
    insert into public.fix_attempts values ('${A1}', '${P}', 'h1', null), ('${A2}', '${P}', 'h2', null);
  `)
  await db.exec(HOLDS)
  // The columns 20261216180000 added to fix_hold_decisions (its proof tables are not needed here).
  await db.exec(`
    alter table public.fix_hold_decisions add column if not exists proof_id uuid;
    alter table public.fix_hold_decisions drop constraint if exists fix_hold_decisions_evidence_check;
    alter table public.fix_hold_decisions add constraint fix_hold_decisions_evidence_check
      check (evidence in ('person_verified', 'console_unverified', 'agent_account', 'console_session'));
  `)
  await db.exec(READS)
  await db.exec(MIGRATION)
  await db.exec(MIGRATION)
})
afterAll(async () => db.close())

const hold = (args: unknown[]) => db.query<{ r: string }>('select public.record_hold_decision($1, $2, $3, $4, $5, $6, $7) as r', args)
const stored = async (attempt: string) =>
  (await db.query<Record<string, unknown>>('select outcome, evidence, read_via from public.fix_hold_decisions where fix_attempt_id = $1', [attempt])).rows[0]

describe('migration 20261217120000: a "fine" and how it was read, in one statement', () => {
  it('the helm copy is byte-identical', () => {
    expect(HELM).toBe(MIGRATION)
  })

  it('refuses a "fine" with no read_via, or one it does not know, and stores nothing', async () => {
    await expect(hold([A1, 'fine', U, null, 'person_verified', PROOF, null])).rejects.toThrow(/fine needs read_via/)
    await expect(hold([A1, 'fine', U, null, 'person_verified', PROOF, 'looked'])).rejects.toThrow(/fine needs read_via/)
    expect(await stored(A1)).toBeUndefined()
  })

  it('stores the read_via it is given with the "fine": none for a high-risk fine nobody opened', async () => {
    expect((await hold([A1, 'fine', U, null, 'person_verified', PROOF, 'none'])).rows[0]!.r).toBe('inserted')
    expect(await stored(A1)).toEqual({ outcome: 'fine', evidence: 'person_verified', read_via: 'none' })
    expect((await hold([A1, 'fine', U, null, 'person_verified', PROOF, 'console'])).rows[0]!.r).toBe('updated')
    expect(await stored(A1)).toEqual({ outcome: 'fine', evidence: 'person_verified', read_via: 'console' })
  })

  it('a "needs a fix" carries no read_via, and replacing a "fine" clears it', async () => {
    expect((await hold([A1, 'needs_fix', U, 'loops', 'console_unverified', null, 'console'])).rows[0]!.r).toBe('updated')
    expect(await stored(A1)).toEqual({ outcome: 'needs_fix', evidence: 'console_unverified', read_via: null })
    expect((await hold([A2, 'needs_fix', U, null, 'agent_account', null, null])).rows[0]!.r).toBe('inserted')
  })

  it('only the service role may call the new signature; the old one is gone', async () => {
    const grants = (await db.query<{ grantee: string }>(`select grantee from information_schema.routine_privileges where routine_name = 'record_hold_decision' and privilege_type = 'EXECUTE'`)).rows.map((r) => r.grantee)
    expect(grants).toContain('service_role')
    expect(grants).not.toContain('anon')
    expect(grants).not.toContain('authenticated')
    const sigs = (await db.query<{ n: number }>(`select pronargs as n from pg_proc where proname = 'record_hold_decision'`)).rows.map((r) => r.n)
    expect(sigs).toEqual([7])
  })
})
