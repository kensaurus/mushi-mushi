/**
 * Runs migrations 20261217130000 and 20261217140000 on PGlite (ADR 0140 amendment): the pacing
 * table, the new decision columns, 'estimated' costs, weaker benchmark pseudo-counts, the review's
 * F-beta per tier, the plan bandit's arms per kind of report, and a skipped plan step counted as no
 * plan model's outcome. The helm copy is byte-identical and the migration runs twice.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8')
const FIRST = read('../../supabase/migrations/20261217130000_fix_role_router.sql')
const MIGRATION = read('../../supabase/migrations/20261217140000_fix_role_router_budget.sql')
const HELM = read('../../../../deploy/helm/migrations/20261217140000_fix_role_router_budget.sql')

const P = '10000000-0000-4000-8000-000000000001'
let db: PGlite
let n = 0
const id = () => `20000000-0000-4000-8000-${String(++n).padStart(12, '0')}`

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.projects (id uuid primary key);
    create table public.project_settings (project_id uuid primary key);
    create table public.reports (id uuid primary key, source text, stage1_model text, stage2_model text, confidence real, stage2_analysis jsonb);
    create table public.fix_attempts (
      id uuid primary key, project_id uuid not null references public.projects(id), report_id uuid, agent text not null,
      status text not null, llm_model text, pr_url text, pr_state text, merged_at timestamptz,
      check_run_conclusion text, combined_into uuid, started_at timestamptz not null default now()
    );
    create table public.fix_reviews (
      id uuid primary key default gen_random_uuid(), fix_attempt_id uuid not null unique references public.fix_attempts(id),
      verdict text, model text, status text not null default 'completed', created_at timestamptz not null default now()
    );
    create table public.fix_decisions (
      id uuid primary key default gen_random_uuid(), fix_attempt_id uuid not null, decision text not null,
      decided_by_kind text not null, created_at timestamptz not null default now()
    );
    insert into public.projects values ('${P}');
  `)
  await db.exec(FIRST)
  await db.exec(MIGRATION)
  await db.exec(MIGRATION)
})
afterAll(async () => db.close())

async function fix(o: { source: string; stage2?: boolean; plan?: 'done' | 'timed_out' | null; merged?: boolean; failed?: boolean; model?: string }) {
  const r = id()
  await db.query(`insert into public.reports (id, source, stage1_model, stage2_model) values ($1, $2, 'claude', $3)`, [r, o.source, o.stage2 ? 'claude' : null])
  const a = id()
  await db.query(
    `insert into public.fix_attempts (id, project_id, report_id, agent, status, llm_model, pr_url, merged_at, fix_plan) values ($1, $2, $3, 'cursor_cloud', $4, $5, $6, $7, $8)`,
    [a, P, r, o.failed ? 'failed' : 'completed', o.model ?? 'gpt-6.1-terra', o.failed ? null : `https://github.com/o/r/pull/${n}`, o.merged ? new Date().toISOString() : null, o.plan ? JSON.stringify({ status: o.plan }) : null],
  )
  return a
}

describe('migration 20261217140000: the budgeted router', () => {
  it('the helm copy is byte-identical', () => {
    expect(HELM).toBe(MIGRATION)
  })

  it('adds the pacing table (service role only) and refuses a negative multiplier', async () => {
    await db.query(`insert into public.model_router_pacing (key_id, pool, mu) values ($1, 'other', 0.4)`, ['30000000-0000-4000-8000-000000000001'])
    await expect(db.query(`insert into public.model_router_pacing (key_id, pool, mu) values ($1, 'first', -1)`, ['30000000-0000-4000-8000-000000000001'])).rejects.toThrow()
    for (const role of ['anon', 'authenticated']) {
      const ok = (await db.query<{ ok: boolean }>(`select has_table_privilege($1, 'public.model_router_pacing', 'select') ok`, [role])).rows[0]!.ok
      expect(ok).toBe(false)
    }
  })

  it("accepts an 'estimated' cost and the plan step's columns on a decision", async () => {
    await db.query(
      `insert into public.model_router_decisions (project_id, role, source, model, model_id, cost_source, lambda_opp, lambda_pace, ci_low, ci_high, report_kind, risk_tier, plan_ran, plan_uplift, plan_threshold)
       values ($1, 'plan', 'optimiser', 'm', 'm', 'estimated', 0.16, 0, 0.1, 0.4, 'stage2:widget', 3, false, 0.01, 0.2)`,
      [P],
    )
    await expect(db.query(`insert into public.model_router_decisions (project_id, role, source, model, model_id, risk_tier) values ($1, 'review', 'optimiser', 'm', 'm', 4)`, [P])).rejects.toThrow()
  })

  it('weakens the benchmark pseudo-counts and stores the review F-beta per tier', async () => {
    const w = (await db.query<{ metric: string; w: string }>(`select distinct metric, weight::text w from public.model_router_priors where metric in ('cursorbench','review_recall') order by 1`)).rows
    expect(w).toEqual([{ metric: 'cursorbench', w: '5' }, { metric: 'review_recall', w: '2' }])
    const b = (await db.query<{ metric: string; v: string }>(`select metric, value::text v from public.model_router_priors where metric like 'review_fbeta_%' order by 1`)).rows
    expect(b).toEqual([{ metric: 'review_fbeta_tier1', v: '2' }, { metric: 'review_fbeta_tier2', v: '1' }, { metric: 'review_fbeta_tier3', v: '0.5' }])
  })

  it('names a report kind as fix_outcome_strata_counts does', async () => {
    const k = async (src: string | null, s2: string | null, s1: string | null) =>
      (await db.query<{ k: string }>(`select public.model_router_report_kind($1, $2, $3, null, null) k`, [src, s1, s2])).rows[0]!.k
    expect(await k('widget', 'claude', 'claude')).toBe('stage2:widget')
    expect(await k('code_audit', null, 'claude')).toBe('stage1:check')
    expect(await k('sentry', null, 'heuristic')).toBe('none:sentry')
  })

  it('counts the plan arms per kind, a failed plan as without, and leaves skipped plans out of plan models', async () => {
    await fix({ source: 'widget', stage2: true, plan: 'done', merged: true })
    await fix({ source: 'widget', stage2: true, plan: 'done', failed: true })
    await fix({ source: 'widget', stage2: true, plan: 'timed_out', merged: true })
    const skipped = await fix({ source: 'widget', stage2: true, failed: true })
    await fix({ source: 'code_audit', merged: true })
    const arms = (await db.query<{ kind: string; with_plan: boolean; successes: string; failures: string }>(
      `select kind, with_plan, successes::text, failures::text from public.model_router_plan_arms(now() - interval '60 days') order by 1, 2`,
    )).rows
    expect(arms).toEqual([
      { kind: 'stage1:check', with_plan: false, successes: '1', failures: '0' },
      { kind: 'stage2:widget', with_plan: false, successes: '1', failures: '1' },
      { kind: 'stage2:widget', with_plan: true, successes: '1', failures: '1' },
    ])
    await db.query(`insert into public.model_router_decisions (project_id, fix_attempt_id, role, source, model, model_id, plan_ran) values ($1, $2, 'plan', 'optimiser', 'claude-opus-5-5', 'claude-opus-5-5', false)`, [P, skipped])
    const plan = (await db.query<{ n: string }>(`select count(*)::text n from public.model_router_outcomes(now() - interval '60 days') where role = 'plan'`)).rows[0]!.n
    expect(plan).toBe('0')
  })
})
