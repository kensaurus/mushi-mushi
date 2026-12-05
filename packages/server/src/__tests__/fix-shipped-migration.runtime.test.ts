/**
 * FILE: packages/server/src/__tests__/fix-shipped-migration.runtime.test.ts
 * PURPOSE: Migration 20261205300100 on a real Postgres (PGlite): a fix whose
 *          change shipped in a batch PR keeps its own closed PR (merged_at
 *          null) and gets shipped_at; an own merge gets shipped_at from the
 *          trigger; the correction runs once; combined fixes (ADR 0111) carry
 *          both fields to their children; the console count reads shipped.
 *          Made-up rows.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const dir = resolve(__dirname, '../../supabase/migrations')
const TOGETHER = readFileSync(resolve(dir, '20261204700000_fix_together.sql'), 'utf8')
const MIGRATION = readFileSync(resolve(dir, '20261205300100_fix_attempts_shipped_vs_merged.sql'), 'utf8')
// Applied after the edge deploy, with the new triggers already in place.
const CORRECTION = readFileSync(resolve(dir, '20261205300200_fix_attempts_batch_ship_correction.sql'), 'utf8')

const P = '00000000-0000-0000-0000-00000000000a'
const A = (n: number) => `00000000-0000-0000-0000-0000000002${String(n).padStart(2, '0')}`
const T = '2026-12-04T08:11:59Z'

let db: PGlite

async function attempt(id: string): Promise<Record<string, unknown>> {
  const r = await db.query<Record<string, unknown>>(`select merged_at, shipped_at, shipped_as_is, pr_state, merged_via_pr_number from public.fix_attempts where id = $1`, [id])
  return r.rows[0]!
}
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v)

describe('migration 20261205300100_fix_attempts_shipped_vs_merged on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      create table public.fix_attempts (
        id uuid primary key, report_id uuid, project_id uuid, agent text, branch text, pr_url text, pr_number integer,
        commit_sha text, status text, files_changed text[], lines_changed integer, summary text, review_passed boolean,
        review_reasoning text, error text, started_at timestamptz, completed_at timestamptz, check_run_status text,
        check_run_conclusion text, check_run_updated_at timestamptz, llm_model text, llm_input_tokens integer,
        merged_at timestamptz, pr_state text, failure_category text, failure_diagnostic text, cursor_agent_id text,
        branch_name text, ci_infra jsonb, regressed_at timestamptz, merged_via_pr_number integer, merged_via_pr_url text,
        merge_commit_sha text, live_at timestamptz, live_commit text, live_source text, live_checked_at timestamptz,
        repo_id uuid, created_at timestamptz default now()
      );
      create table public.work_queue (id uuid primary key default gen_random_uuid(), lane_id uuid, report_id uuid);
      create table public.work_claims (id uuid primary key default gen_random_uuid(), report_id uuid, status text);
      create table public.work_hosts (id uuid primary key default gen_random_uuid(), takes text[] not null default '{}');
      create table public.fix_events (id uuid primary key default gen_random_uuid(), fix_attempt_id uuid, kind text, dedupe_key text, payload jsonb);
      create table public.reports (id uuid primary key, project_id uuid, custom_metadata jsonb, source text, environment jsonb, reporter_token_hash text, created_at timestamptz default now());
      create table public.project_codebase_files (project_id uuid, symbol_name text, tombstoned_at timestamptz);
      create table public.projects (id uuid primary key, organization_id uuid, name text);
      create table public.organizations (id uuid primary key, billing_mode text);
      create table public.fix_reviews (fix_attempt_id uuid, project_id uuid, status text, verdict text, head_sha text, findings jsonb, completed_at timestamptz);
      create table public.fix_review_followups (fix_attempt_id uuid, head_sha_before text, cursor_agent_id text);
      -- What rollup_agent_behaviour reads.
      alter table public.work_claims add column project_id uuid, add column lane_id uuid, add column claimed_at timestamptz,
        add column finished_at timestamptz, add column outcome text, add column kind text;
      create table public.fix_regressions (id uuid primary key default gen_random_uuid(), project_id uuid, fix_attempt_id uuid, created_at timestamptz default now());
      create table public.fix_dispatch_jobs (project_id uuid, status text, created_at timestamptz);
      create table public.llm_invocations (project_id uuid, cost_usd numeric, function_name text, created_at timestamptz);
      create function public.agent_fix_cost_functions() returns text[] language sql as $$ select array['fix-worker']::text[] $$;
      create table public.agent_behaviour_daily (
        project_id uuid not null, day date not null, reviews integer not null default 0, reviews_merge integer not null default 0,
        reviews_hold integer not null default 0, merged integer not null default 0, reverted integer not null default 0,
        fix_runs integer not null default 0, fix_runs_failed integer not null default 0, longest_failure_streak integer not null default 0,
        fix_cost_usd numeric(12, 4) not null default 0, computed_at timestamptz not null default now(), primary key (project_id, day));
      insert into public.projects (id, name) values ('${P}', 'app');
    `)
    await db.exec(TOGETHER)
    await db.exec(`
      -- 1 own merge; 2 shipped in batch #1698 by its head commit; 3 by content; 4 open; 5 a combined lead shipped in a batch, 6 its child.
      insert into public.fix_attempts (id, project_id, pr_url, pr_number, pr_state, merged_at, merged_via_pr_number) values
        ('${A(1)}', '${P}', 'https://github.com/o/r/pull/7', 7, 'merged', '${T}', null),
        ('${A(2)}', '${P}', 'https://github.com/o/r/pull/1695', 1695, 'merged', '${T}', 1698),
        ('${A(3)}', '${P}', 'https://github.com/o/r/pull/1696', 1696, 'merged', '${T}', 1698),
        ('${A(4)}', '${P}', 'https://github.com/o/r/pull/9', 9, 'open', null, null),
        ('${A(5)}', '${P}', 'https://github.com/o/r/pull/1697', 1697, 'merged', '${T}', 1698);
      insert into public.fix_attempts (id, project_id, report_id, combined_into) values ('${A(6)}', '${P}', gen_random_uuid(), '${A(5)}');
      insert into public.fix_events (fix_attempt_id, kind, dedupe_key, payload) values
        ('${A(2)}', 'pr_state_changed', 'release_ship:${A(2)}', '{"evidence":"commit"}'),
        ('${A(3)}', 'pr_state_changed', 'release_ship:${A(3)}', '{"evidence":"listed_content"}');
    `)
    await db.exec(MIGRATION)
    // Before the correction: the schema alone changes no attempt's merge.
    const before = await db.query<{ n: number }>(`select count(*) n from public.fix_attempts where merged_at is not null`)
    expect(Number(before.rows[0]!.n)).toBe(5) // 1, 2, 3, 5 and the child 6
    await db.exec(CORRECTION)
    // Each runs twice cleanly; the second run changes nothing.
    await db.exec(MIGRATION)
    await db.exec(CORRECTION)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('an own merge keeps merged_at and gets shipped_at', async () => {
    const a = await attempt(A(1))
    expect([iso(a.merged_at), iso(a.shipped_at), a.pr_state, a.shipped_as_is]).toEqual(['2026-12-04T08:11:59.000Z', '2026-12-04T08:11:59.000Z', 'merged', false])
  })

  it('a batch-shipped fix keeps its own closed PR: merged_at null, shipped_at and the batch kept; as-is only by its head commit', async () => {
    const byCommit = await attempt(A(2))
    expect([byCommit.merged_at, iso(byCommit.shipped_at), byCommit.pr_state, byCommit.merged_via_pr_number, byCommit.shipped_as_is]).toEqual([null, '2026-12-04T08:11:59.000Z', 'closed', 1698, true])
    const byContent = await attempt(A(3))
    expect([byContent.merged_at, byContent.pr_state, byContent.shipped_as_is]).toEqual([null, 'closed', false])
  })

  it('keeps each corrected row as it was, so the correction can be undone exactly', async () => {
    const kept = await db.query<Record<string, unknown>>(`select id, merged_at, pr_state from mushi.fix_attempts_pre_20261205300200 order by id`)
    expect(kept.rows.map((r) => [r.id, iso(r.merged_at), r.pr_state])).toEqual([
      [A(2), '2026-12-04T08:11:59.000Z', 'merged'],
      [A(3), '2026-12-04T08:11:59.000Z', 'merged'],
      [A(5), '2026-12-04T08:11:59.000Z', 'merged'],
      [A(6), '2026-12-04T08:11:59.000Z', 'merged'], // the combined child, corrected with its lead
    ])
    const grants = await db.query<{ n: number }>(`select count(*) n from information_schema.role_table_grants where table_schema = 'mushi' and grantee in ('anon', 'authenticated', 'PUBLIC')`)
    expect(Number(grants.rows[0]!.n)).toBe(0)
  })

  it('a combined fix child takes the lead shipped state', async () => {
    const child = await attempt(A(6))
    expect([child.merged_at, iso(child.shipped_at), child.pr_state, child.merged_via_pr_number]).toEqual([null, '2026-12-04T08:11:59.000Z', 'closed', 1698])
  })

  it('any later own merge records the ship too (trigger)', async () => {
    await db.exec(`update public.fix_attempts set merged_at = '2026-12-05T01:00:00Z', pr_state = 'merged' where id = '${A(4)}'`)
    expect(iso((await attempt(A(4))).shipped_at)).toBe('2026-12-05T01:00:00.000Z')
  })

  it("agent behaviour counts merges and regressions only where the attempt's own diff shipped", async () => {
    // Regressions the watch filed on 1 (own merge), 2 (batch, as-is) and 3 (batch, content only).
    await db.exec(`insert into public.fix_regressions (project_id, fix_attempt_id, created_at) values
      ('${P}', '${A(1)}', '${T}'), ('${P}', '${A(2)}', '${T}'), ('${P}', '${A(3)}', '${T}')`)
    await db.query(`select public.rollup_agent_behaviour('2026-12-04'::date)`)
    const r = await db.query<{ merged: number; reverted: number }>(`select merged, reverted from public.agent_behaviour_daily where project_id = '${P}' and day = '2026-12-04'`)
    expect([Number(r.rows[0]!.merged), Number(r.rows[0]!.reverted)]).toEqual([2, 2])
  })

  it('the console count of merged fixes reads shipped', async () => {
    const r = await db.query<{ merged_fix_count: number }>(`select merged_fix_count from public.console_project_counts(array['${P}'::uuid])`)
    // 1, 2, 3, 5, the child 6 and (after the trigger test) 4.
    expect(Number(r.rows[0]!.merged_fix_count)).toBe(6)
    const merged = await db.query<{ n: number }>(`select count(*) n from public.fix_attempts where merged_at is not null`)
    expect(Number(merged.rows[0]!.n)).toBe(2)
  })
})
