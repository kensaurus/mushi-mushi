/**
 * Migration 20261226100100 on real Postgres (PGlite): the counting functions give the same numbers before and
 * after an app gets merged, reverted and failed upkeep (ADR 0161), and each differs from its last version only
 * in the conditions that name upkeep.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const DIR = resolve(__dirname, '../../supabase/migrations')
const FILE = '20261226100100_upkeep_is_no_fixed_bug.sql'
const SQL = readFileSync(resolve(DIR, FILE), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [APP, ORG, LANE] = [id(1), id(2), id(3)] as [string, string, string]

/** Every function of a file, by name, with its whole text. */
const functions = (sql: string) =>
  new Map([...sql.matchAll(/create\s+or\s+replace\s+function\s+(?:public\.)?(\w+)[^$]*?(\$\w*\$)[\s\S]*?\2/gi)].map((m) => [m[1]!, m[0]]))

const BASE = `
create table public.organizations (id uuid primary key, billing_mode text);
create table public.projects (id uuid primary key, name text, organization_id uuid);
create table public.project_settings (project_id uuid primary key, safety_window_hours int, safety_regressions_max int, safety_spend_multiplier numeric,
  safety_spend_floor_usd numeric, safety_spend_ceiling_usd numeric, safety_failure_streak int);
create table public.project_codebase_files (project_id uuid, symbol_name text, tombstoned_at timestamptz);
create table public.reports (id uuid primary key, project_id uuid, status text default 'fixed', lane text default 'bug', severity text, component text, source text,
  reporter_token_hash text, environment jsonb, custom_metadata jsonb, closed_reason text, closed_via text, closed_at timestamptz, updated_at timestamptz default now(),
  stage1_model text, stage2_model text, stage2_analysis jsonb, confidence float, created_at timestamptz default now() - interval '1 hour');
create table public.fix_attempts (id uuid primary key, project_id uuid, report_id uuid, agent text, status text default 'completed', pr_state text default 'merged',
  merged_at timestamptz, shipped_at timestamptz, shipped_as_is boolean, regressed_at timestamptz, created_at timestamptz default now() - interval '1 hour');
create table public.fix_reviews (project_id uuid, fix_attempt_id uuid, status text default 'completed', verdict text, completed_at timestamptz default now());
create table public.fix_regressions (project_id uuid, fix_attempt_id uuid, merge_sha text, created_at timestamptz default now());
create table public.fix_dispatch_jobs (project_id uuid, status text, created_at timestamptz default now());
create table public.llm_invocations (project_id uuid, function_name text, cost_usd numeric, input_tokens int, output_tokens int, latency_ms int, status text, created_at timestamptz default now());
create table public.work_lanes (id uuid primary key, project_id uuid, name text);
create table public.work_claims (lane_id uuid, project_id uuid, kind text, outcome text, claimed_at timestamptz default now(), finished_at timestamptz default now());
create table public.agent_behaviour_daily (project_id uuid, day date, reviews int, reviews_merge int, reviews_hold int, merged int, reverted int, fix_runs int, fix_runs_failed int,
  longest_failure_streak int, fix_cost_usd numeric, computed_at timestamptz, primary key (project_id, day));
create table public.safety_stops (id uuid primary key default gen_random_uuid(), project_id uuid, scope text, cause text, message text, detail jsonb, tripped_at timestamptz, reset_at timestamptz);
create unique index on public.safety_stops (project_id, scope) where reset_at is null;
create table public.safety_events (project_id uuid, kind text, stop_id uuid, reason text, detail jsonb);
create function public.safety_audit(uuid, uuid, text, text, text, jsonb) returns void language sql as 'select';
create function public.agent_fix_cost_functions() returns text[] language sql as $$ select array['fix-worker'] $$;
insert into public.organizations values ('${ORG}', 'complimentary');
insert into public.projects values ('${APP}', 'My app', '${ORG}');
insert into public.work_lanes values ('${LANE}', '${APP}', 'one');
insert into public.reports (id, project_id, severity, component, source, reporter_token_hash) values ('${id(10)}', '${APP}', 'high', 'Cart', 'widget', 'someone');
insert into public.fix_attempts (id, project_id, report_id, agent, merged_at, shipped_at) values
  ('${id(11)}', '${APP}', '${id(10)}', 'cursor_cloud', now(), now()), ('${id(12)}', '${APP}', '${id(10)}', null, now(), now());
insert into public.fix_reviews (project_id, fix_attempt_id, verdict) values ('${APP}', '${id(11)}', 'merge');
insert into public.work_claims (lane_id, project_id, kind, outcome) values ('${LANE}', '${APP}', 'fix', 'failed'), ('${LANE}', '${APP}', null, 'done');
`
/** Eight merged runs, one closed without a merge, and more failed upkeep jobs in a row than stop a lane. */
const UPKEEP = `
insert into public.reports (id, project_id, status, severity, component, source, custom_metadata, closed_via, closed_at)
  select ('00000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid, '${APP}', case n when 9 then 'dismissed' else 'fixed' end, 'low', 'Cart', 'skill_run', '{"source":"upkeep"}', 'person', now() from generate_series(1, 9) n;
insert into public.fix_attempts (id, project_id, report_id, agent, merged_at, shipped_at, pr_state)
  select id, project_id, id, 'upkeep', case when status = 'fixed' then now() end, case when status = 'fixed' then now() end, case when status = 'fixed' then 'merged' else 'closed' end from public.reports where custom_metadata->>'source' = 'upkeep';
insert into public.fix_reviews (project_id, fix_attempt_id, verdict) select project_id, id, 'hold' from public.fix_attempts where agent = 'upkeep';
insert into public.fix_regressions (project_id, fix_attempt_id, merge_sha) values ('${APP}', '${id(101)}', 'a');
insert into public.work_claims (lane_id, project_id, kind, outcome, claimed_at) select '${LANE}', '${APP}', 'upkeep', 'failed', now() from generate_series(1, 12);
`

let db: PGlite
const one = async (sql: string) => (await db.query<{ v: unknown }>(`select (${sql}) as v`)).rows[0]!.v
const numbers = async () => {
  await db.exec("select public.rollup_agent_behaviour((now() at time zone 'utc')::date)")
  return {
    apps: await one(`select to_jsonb(t) from public.console_project_counts(array['${APP}']::uuid[]) t`),
    charts: await one(`public.dashboard_chart_rollup(array['${APP}']::uuid[], now() - interval '7 days')`),
    scoreboard: await one('public.public_scoreboard(60)'),
    strata: await one('public.fix_outcome_strata_counts()'),
    dismissals: await one(`select to_jsonb(t) from public.report_dismissal_breakdown(array['${APP}']::uuid[]) t`),
    agents: await one("select to_jsonb(d) - 'computed_at' from public.agent_behaviour_daily d"),
    stops: await one(`select count(*)::int from public.safety_evaluate('${APP}', now() + interval '1 minute')`),
  }
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(BASE)
  await db.exec(`begin; ${SQL} commit;`)
}, 60_000)
afterAll(() => db.close())

it('no number moves when an app gets upkeep', async () => {
  const before = await numbers()
  expect(before).toMatchObject({
    apps: { report_count: 1, fix_count: 2, merged_fix_count: 2 },
    scoreboard: { fixes_merged: 2, reviews: 1, reviews_hold: 0, other_reports: 0 },
    dismissals: { bugs: 1, dismissed: 0 },
    agents: { merged: 2, reviews: 1, reverted: 0, fix_runs: 2, fix_runs_failed: 1, longest_failure_streak: 1 },
    stops: 0,
  })
  await db.exec(UPKEEP)
  expect(await numbers()).toEqual(before)
})

it('takes the last version of each function and adds only conditions about upkeep', () => {
  const last = new Map<string, string>()
  for (const f of readdirSync(DIR).filter((f) => f.endsWith('.sql') && f < FILE).sort()) {
    const text = readFileSync(resolve(DIR, f), 'utf8')
    for (const [name, body] of functions(text)) last.set(name, body)
  }
  const now = functions(SQL)
  expect([...now.keys()].sort()).toEqual(['console_project_counts', 'dashboard_chart_rollup', 'fix_outcome_strata_counts', 'public_scoreboard', 'report_dismissal_breakdown', 'rollup_agent_behaviour', 'safety_evaluate'])
  for (const [name, body] of now) {
    const old = new Set(last.get(name)!.split('\n').map((l) => l.trim()))
    const added = body.split('\n').map((l) => l.trim()).filter((l) => !old.has(l))
    expect(added.length, name).toBeGreaterThan(0)
    // The one other line: the time condition that moved from "where" to "and" behind the new first condition.
    for (const line of added) expect(/upkeep/.test(line) || /^and coalesce\(merged_at/.test(line) || /public\.fix_reviews r where/.test(line), `${name}: ${line}`).toBe(true)
  }
})
