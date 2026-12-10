/**
 * Runs migration 20261216130000 on PGlite (review r3 P0-2; D22 as changed by the lead, 2026-12-10):
 * record_hold_decision writes a person's decision on a held fix into fix_decisions.hold_* without
 * rewriting who decided the ship (ADR 0124), pins it to the fix's head, refuses a bad outcome or no
 * person, and the migration runs twice.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261216130000_fix_hold_person_decisions.sql'), 'utf8')
const HELM = readFileSync(resolve(__dirname, '../../../../deploy/helm/migrations/20261216130000_fix_hold_person_decisions.sql'), 'utf8')
const P = '10000000-0000-4000-8000-000000000001'
const OPEN = '20000000-0000-4000-8000-000000000001'
const SHIPPED = '20000000-0000-4000-8000-000000000002'
const FOLDED = '20000000-0000-4000-8000-000000000003'
const USER = '30000000-0000-4000-8000-000000000001'
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.projects (id uuid primary key);
    create table public.fix_attempts (
      id uuid primary key, project_id uuid not null references public.projects(id), commit_sha text,
      shipped_at timestamptz, merged_via_pr_number integer, pr_number integer, expectation jsonb
    );
    create table public.fix_decisions (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references public.projects(id) on delete cascade,
      fix_attempt_id uuid not null references public.fix_attempts(id) on delete cascade,
      decision text not null check (decision in ('merged', 'folded', 'rejected', 'superseded', 'closed_by_policy')),
      decided_by_kind text not null check (decided_by_kind in ('person', 'fold_agent', 'mushi_policy', 'external')),
      actor_evidence text not null,
      decided_by_user uuid, decided_by_login text, decided_at timestamptz not null, head_sha text, pr_number integer,
      promised_bucket text, source text not null,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      constraint fix_decisions_one_per_attempt unique (fix_attempt_id)
    );
    insert into public.projects values ('${P}');
    insert into public.fix_attempts values
      ('${OPEN}', '${P}', 'h-open', null, null, 11, null),
      ('${SHIPPED}', '${P}', 'h-shipped', now() - interval '2 days', 18, 14, null),
      ('${FOLDED}', '${P}', 'h-folded', now() - interval '3 days', 18, 15, null);
    insert into public.fix_decisions (project_id, fix_attempt_id, decision, decided_by_kind, actor_evidence, decided_at, head_sha, pr_number, source)
      values ('${P}', '${FOLDED}', 'folded', 'fold_agent', 'fold_listing', now() - interval '3 days', 'h-folded', 18, 'release_scan');
  `)
  await db.exec(MIGRATION)
  await db.exec(MIGRATION)
})
afterAll(async () => db.close())

const decide = async (attempt: string, outcome: string, user: string | null = USER, note: string | null = null) =>
  (await db.query<{ r: string }>('select public.record_hold_decision($1, $2, $3, $4) as r', [attempt, outcome, user, note])).rows[0]!.r
const row = async (attempt: string) => (await db.query<Record<string, unknown>>('select * from public.fix_decisions where fix_attempt_id = $1', [attempt])).rows[0]

describe('migration 20261216130000', () => {
  it('the helm copy is byte-identical', () => {
    expect(HELM).toBe(MIGRATION)
  })

  it('a decision before the ship is the person\'s decision, pinned to the head', async () => {
    expect(await decide(OPEN, 'fine')).toBe('inserted')
    expect(await row(OPEN)).toMatchObject({ decision: 'folded', decided_by_kind: 'person', actor_evidence: 'console_session', decided_by_user: USER, hold_outcome: 'fine', hold_evidence: 'console_session', hold_head_sha: 'h-open', source: 'console' })
    // Changing their mind updates the hold columns only.
    expect(await decide(OPEN, 'needs_fix', USER, '  still loops  ')).toBe('updated')
    expect(await row(OPEN)).toMatchObject({ decision: 'folded', hold_outcome: 'needs_fix', hold_note: 'still loops' })
  })

  it('a read after a fold agent shipped it never makes the person the one who decided the ship', async () => {
    expect(await decide(FOLDED, 'fine')).toBe('updated')
    expect(await row(FOLDED)).toMatchObject({ decision: 'folded', decided_by_kind: 'fold_agent', actor_evidence: 'fold_listing', hold_outcome: 'fine', hold_decided_by: USER, hold_head_sha: 'h-folded' })
  })

  it('a shipped fix with no record gets an unattributed one, plus the hold decision', async () => {
    expect(await decide(SHIPPED, 'needs_fix', USER, 'wrong page')).toBe('inserted')
    expect(await row(SHIPPED)).toMatchObject({ decision: 'folded', decided_by_kind: 'external', actor_evidence: 'none', decided_by_user: null, pr_number: 18, hold_outcome: 'needs_fix', hold_note: 'wrong page' })
  })

  it('refuses an unknown outcome or no person, and an unknown fix is no_attempt', async () => {
    await expect(decide(OPEN, 'ok')).rejects.toThrow(/fine or needs_fix/)
    await expect(decide(OPEN, 'fine', null)).rejects.toThrow(/a person decides/)
    expect(await decide('20000000-0000-4000-8000-0000000000ff', 'fine')).toBe('no_attempt')
    await expect(db.exec(`update public.fix_decisions set hold_evidence = 'github_login' where fix_attempt_id = '${OPEN}'`)).rejects.toThrow(/hold_evidence/)
  })

  it('only the service role may call it', async () => {
    const grants = (await db.query<{ grantee: string }>(`select grantee from information_schema.routine_privileges where routine_name = 'record_hold_decision' and privilege_type = 'EXECUTE'`)).rows.map((r) => r.grantee)
    expect(grants).toContain('service_role')
    expect(grants).not.toContain('anon')
    expect(grants).not.toContain('authenticated')
    expect(grants).not.toContain('PUBLIC')
  })
})
