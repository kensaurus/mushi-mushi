/**
 * Runs migration 20261218200000 on PGlite (ADR 0142): the week is counted from what the gate let
 * start, one start at a time per owner; a fix that shipped past a hold never drops off the unread
 * list by age; accepting without reading is its own kind and never replaces a read.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8')
const FILE = '20261218200000_budget_flow_and_accepted_unread.sql'
const MIGRATION = read(`../../supabase/migrations/${FILE}`)
const HELM = read(`../../../../deploy/helm/migrations/${FILE}`)
const EARLIER = ['20261216150000_fix_hold_person_decisions.sql', '20261217100000_sign_off_reads_and_owner_targets.sql', '20261217120000_hold_decision_read_via_atomic.sql', '20261218100000_attention_budget.sql']

const id = (kind: number, n: number) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const OWNER = id(1, 1)
const P = id(2, 1)
const PROOF = id(6, 1)
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users (id uuid primary key);
    create table public.projects (id uuid primary key);
    create table public.project_settings (project_id uuid primary key);
    create table public.reports (id uuid primary key);
    create table public.fix_attempts (id uuid primary key, project_id uuid not null references public.projects(id), report_id uuid, status text not null default 'completed',
      pr_url text, pr_state text, pr_number int, merged_via_pr_number int, merged_at timestamptz, commit_sha text, shipped_at timestamptz, expectation jsonb, created_at timestamptz not null default now());
    create table public.fix_decisions (fix_attempt_id uuid primary key, decided_by_kind text not null);
    create table public.fix_reviews (id uuid primary key default gen_random_uuid(), fix_attempt_id uuid, status text, verdict text, completed_at timestamptz);
    create table public.fix_regressions (id uuid primary key default gen_random_uuid(), fix_attempt_id uuid, revert_state text);
    create table public.fix_dispatch_jobs (id uuid primary key default gen_random_uuid(), report_id uuid, status text, created_at timestamptz not null default now());
    create table public.work_claims (id uuid primary key default gen_random_uuid(), report_id uuid, status text, lease_until timestamptz);
    insert into auth.users values ('${OWNER}');
    insert into public.projects values ('${P}');
  `)
  await db.exec(read(`../../supabase/migrations/${EARLIER[0]}`))
  await db.exec(`
    alter table public.fix_hold_decisions add column if not exists proof_id uuid;
    alter table public.fix_hold_decisions drop constraint if exists fix_hold_decisions_evidence_check;
    alter table public.fix_hold_decisions add constraint fix_hold_decisions_evidence_check
      check (evidence in ('person_verified', 'console_unverified', 'agent_account', 'console_session'));
  `)
  for (const f of EARLIER.slice(1)) await db.exec(read(`../../supabase/migrations/${f}`))
  // Twice: it must be safe to run again.
  await db.exec(MIGRATION)
  await db.exec(MIGRATION)
})
afterAll(async () => db.close())
beforeEach(async () => db.exec('truncate attention_starts, fix_attempts, fix_hold_decisions, fix_reviews, fix_regressions, fix_dispatch_jobs, work_claims cascade'))

const reserve = async (n: number, opts: { limit?: number; security?: boolean; force?: boolean } = {}) =>
  (await db.query<{ r: string }>('select attention_reserve($1, $2, $3, $4, $5, $6, 2, $7) as r', [OWNER, P, [id(4, n)], 'high', opts.limit ?? 30, opts.security ?? false, opts.force ?? false])).rows[0]!.r
const week = async () => (await db.query<{ report_id: string; kind: string; minutes: number; in_week: boolean; is_open: boolean }>('select report_id, kind, minutes, in_week, is_open from attention_week($1) order by started_at', [OWNER])).rows
const attempt = (n: number, cols: Record<string, unknown>) => {
  const all: Record<string, unknown> = { id: id(3, n), project_id: P, report_id: id(4, n), commit_sha: `h${n}`, ...cols }
  const keys = Object.keys(all)
  return db.query(`insert into fix_attempts (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(all))
}
const age = (n: number, interval: string) => db.query(`update attention_starts set started_at = now() - $2::interval where report_ids @> array[$1::uuid]`, [id(4, n), interval])

describe('migration 20261218200000: the week', () => {
  it('the helm copy is byte-identical, and only the service role may call or read any of it', async () => {
    expect(HELM).toBe(MIGRATION)
    const open = await db.query(`select routine_name, grantee from information_schema.routine_privileges where routine_name in ('attention_week', 'attention_reserve', 'held_ship_marks', 'record_hold_decision') and grantee in ('anon', 'authenticated', 'PUBLIC')`)
    expect(open.rows).toEqual([])
    const tables = await db.query(`select relname from pg_class where relname in ('attention_starts', 'held_fix_samples') and relrowsecurity`)
    expect(tables.rows).toHaveLength(2)
  })

  it('lets three 10-minute fixes into 30 minutes, then answers full; trying one again counts once', async () => {
    expect([await reserve(1), await reserve(2), await reserve(3), await reserve(4), await reserve(1)]).toEqual(['week', 'week', 'week', 'full', 'counted'])
    expect(await week()).toHaveLength(3)
  })

  it('a checked security fix starts when the week is full, two open at most, and a closed one frees its place', async () => {
    for (const n of [1, 2, 3]) await reserve(n)
    expect([await reserve(5, { security: true }), await reserve(6, { security: true }), await reserve(7, { security: true })]).toEqual(['security_extra', 'security_extra', 'full'])
    // One of them merged: no longer open.
    await attempt(5, { pr_url: 'u', pr_state: 'merged', merged_at: new Date().toISOString() })
    await age(5, '1 hour')
    await db.query(`update fix_attempts set created_at = now() - interval '50 minutes'`)
    expect(await reserve(7, { security: true })).toBe('security_extra')
    // The extra ones use none of the week's minutes.
    expect((await week()).filter((w) => w.kind === 'week')).toHaveLength(3)
  })

  it('a fix a lane already started is recorded whatever is left', async () => {
    expect(await reserve(1, { limit: 0 })).toBe('full')
    expect(await reserve(1, { limit: 0, force: true })).toBe('week')
  })

  it('after a week a start stops counting; one that ended with no pull request stops after half an hour', async () => {
    for (const n of [1, 2, 3]) await reserve(n)
    await attempt(1, { pr_url: 'u', pr_state: 'open' })
    await age(1, '8 days')
    await db.query(`update fix_attempts set created_at = now() - interval '8 days'`)
    await attempt(2, { status: 'failed' })
    await age(2, '31 minutes')
    const rows = await week()
    expect(rows.filter((w) => w.in_week).map((w) => w.report_id)).toEqual([id(4, 3)])
    // The old one is still open: only the week forgets it.
    expect(rows.find((w) => w.report_id === id(4, 1))).toMatchObject({ in_week: false, is_open: true })
    expect([await reserve(8), await reserve(9), await reserve(10)]).toEqual(['week', 'week', 'full'])
  })

  it('a running job or a lane working on it keeps it counting; a pull request that needs 30 minutes counts 30', async () => {
    for (const n of [1, 2, 3]) await reserve(n)
    for (const n of [1, 2, 3]) await age(n, '2 hours')
    await db.query(`insert into fix_dispatch_jobs (report_id, status) values ($1, 'running')`, [id(4, 1)])
    await db.query(`insert into work_claims (report_id, status, lease_until) values ($1, 'active', now() + interval '1 hour')`, [id(4, 2)])
    await attempt(3, { pr_url: 'u', pr_state: 'open', expectation: { version: 1, bucket: 'gt30' } })
    expect((await week()).map((w) => w.minutes).sort()).toEqual([10, 10, 30])
  })
})

describe('migration 20261218200000: shipped past a hold, never read', () => {
  const held = async (n: number, cols: Record<string, unknown> = {}) => {
    await attempt(n, { pr_number: n, merged_via_pr_number: 900, shipped_at: new Date(Date.now() - 40 * 86_400_000).toISOString(), ...cols })
    await db.query(`insert into fix_reviews (fix_attempt_id, status, verdict, completed_at) values ($1, 'completed', 'hold', now())`, [id(3, n)])
  }
  const decide = async (n: number, outcome: string, opts: { evidence?: string; proof?: string | null; via?: string | null } = {}) =>
    (await db.query<{ r: string }>('select record_hold_decision($1, $2, $3, null, $4, $5, $6) as r', [id(3, n), outcome, OWNER, opts.evidence ?? 'person_verified', opts.proof === undefined ? PROOF : opts.proof, opts.via ?? null])).rows[0]!.r
  const left = async () => (await db.query<{ id: string }>(`select fix_attempt_id as id from held_ship_marks($1, now() - interval '30 days') where mark = 'aged_out'`, [P])).rows.map((r) => r.id).sort()

  it('keeps every old unread one, and drops only what was read, accepted or reverted', async () => {
    for (const n of [1, 2, 3, 4, 5, 6, 7]) await held(n)
    // Shipped on its own pull request, or lately, or approved by a later review: not on this list.
    await held(8, { merged_via_pr_number: 8 })
    await held(9, { shipped_at: new Date().toISOString() })
    await held(10)
    await db.query(`insert into fix_reviews (fix_attempt_id, status, verdict, completed_at) values ($1, 'completed', 'merge', now() + interval '1 minute')`, [id(3, 10)])
    await decide(1, 'fine', { via: 'console' })
    await decide(2, 'accepted_unread')
    await db.query(`insert into fix_regressions (fix_attempt_id, revert_state) values ($1, 'pr_merged'), ($2, 'pr_closed')`, [id(3, 3), id(3, 4)])
    // Fine without opening the diff, nobody proved it, or an older commit: still unread.
    await decide(5, 'fine', { via: 'none' })
    await decide(6, 'needs_fix', { evidence: 'console_unverified', proof: null })
    await decide(7, 'fine', { via: 'console' })
    await db.query(`update fix_attempts set commit_sha = 'newer' where id = $1`, [id(3, 7)])
    expect(await left()).toEqual([4, 5, 6, 7].map((n) => id(3, n)))
    expect((await db.query(`select fix_attempt_id from held_ship_marks($1, now()) where mark = 'reverted'`, [P])).rows).toEqual([{ fix_attempt_id: id(3, 3) }])
  })

  it('accepting needs a verified person and a shipped fix, and never replaces a read', async () => {
    await held(1)
    await expect(decide(1, 'accepted_unread', { evidence: 'console_unverified', proof: null })).rejects.toThrow(/needs a verified person/)
    await expect(decide(1, 'accepted_sample', { evidence: 'agent_account', proof: null })).rejects.toThrow(/needs a verified person/)
    expect(await decide(1, 'accepted_unread')).toBe('inserted')
    // Reading it later is a read.
    expect(await decide(1, 'fine', { via: 'console' })).toBe('updated')
    expect(await decide(1, 'accepted_sample')).toBe('already_decided')
    expect((await db.query('select outcome, read_via from fix_hold_decisions')).rows).toEqual([{ outcome: 'fine', read_via: 'console' }])
    await attempt(2, {})
    expect(await decide(2, 'accepted_unread')).toBe('not_shipped')
  })
})
