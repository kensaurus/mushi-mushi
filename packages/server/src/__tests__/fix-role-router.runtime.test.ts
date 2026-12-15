/**
 * Runs migration 20261217130000 on PGlite (ADR 0140): the router's tables and columns exist, the
 * evidence is seeded once with its source and date, nobody but the service role can read them,
 * and model_router_outcomes counts wins and losses by the rules the ADR states. The helm copy is
 * byte-identical and the migration runs twice.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8')
const MIGRATION = read('../../supabase/migrations/20261217130000_fix_role_router.sql')
const HELM = read('../../../../deploy/helm/migrations/20261217130000_fix_role_router.sql')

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
    create table public.fix_attempts (
      id uuid primary key, project_id uuid not null references public.projects(id), agent text not null,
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
  await db.exec(MIGRATION)
  await db.exec(MIGRATION)
})
afterAll(async () => db.close())

async function attempt(o: { model: string; status?: string; pr?: boolean; prState?: string; merged?: boolean; ci?: string; verdict?: string; reviewModel?: string; agent?: string; decided?: [string, string] }) {
  const a = id()
  await db.query(
    `insert into public.fix_attempts (id, project_id, agent, status, llm_model, pr_url, pr_state, merged_at, check_run_conclusion) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [a, P, o.agent ?? 'cursor_cloud', o.status ?? 'completed', o.model, o.pr === false ? null : `https://github.com/o/r/pull/${n}`, o.prState ?? 'open', o.merged ? new Date().toISOString() : null, o.ci ?? null],
  )
  if (o.verdict) await db.query(`insert into public.fix_reviews (fix_attempt_id, verdict, model) values ($1, $2, $3)`, [a, o.verdict, o.reviewModel ?? 'gpt-6.2-sol'])
  if (o.decided) await db.query(`insert into public.fix_decisions (fix_attempt_id, decision, decided_by_kind) values ($1, $2, $3)`, [a, o.decided[0], o.decided[1]])
  return a
}

describe('migration 20261217130000: the role router', () => {
  it('the helm copy is byte-identical', () => {
    expect(HELM).toBe(MIGRATION)
  })

  it('seeds the evidence once, each row with a source and a date', async () => {
    const rows = (await db.query<{ c: number; nosrc: number }>(`select count(*)::int c, count(*) filter (where source = '' or observed_on is null)::int nosrc from public.model_router_priors`)).rows[0]!
    expect(rows.c).toBe(30)
    expect(rows.nosrc).toBe(0)
    const astra = (await db.query<{ value: string; source_url: string }>(`select value::text, source_url from public.model_router_priors where model_id = 'gpt-6.3-astra' and metric = 'cursorbench'`)).rows
    expect(astra).toEqual([{ value: '67.7', source_url: 'https://benchlm.ai/benchmarks/cursorbench' }])
  })

  it('adds the per-role settings, the plan column and the review path, and refuses unknown values', async () => {
    await db.query(`insert into public.project_settings (project_id, fix_plan_model, fix_write_model, fix_review_model) values ($1, null, 'grok-4.7?reasoning_effort=xhigh', null)`, [P])
    const a = await attempt({ model: 'grok-4.7' })
    await db.query(`update public.fix_attempts set fix_plan = '{"status":"running"}' where id = $1`, [a])
    await expect(db.query(`insert into public.fix_reviews (fix_attempt_id, verdict, model, review_path) values ($1, 'merge', 'x', 'nowhere')`, [a])).rejects.toThrow()
    await expect(db.query(`insert into public.model_router_decisions (project_id, role, source, model, model_id) values ($1, 'deploy', 'optimiser', 'x', 'x')`, [P])).rejects.toThrow()
  })

  it('keeps every router table and the outcome function from anon and authenticated', async () => {
    for (const t of ['model_router_priors', 'model_router_catalog', 'model_router_decisions']) {
      const rls = (await db.query<{ r: boolean }>(`select relrowsecurity r from pg_class where relname = $1`, [t])).rows[0]!.r
      expect(rls).toBe(true)
      for (const role of ['anon', 'authenticated']) {
        const ok = (await db.query<{ ok: boolean }>(`select has_table_privilege($1, $2, 'select') ok`, [role, `public.${t}`])).rows[0]!.ok
        expect(ok).toBe(false)
      }
    }
    for (const role of ['anon', 'authenticated']) {
      const ok = (await db.query<{ ok: boolean }>(`select has_function_privilege($1, 'public.model_router_outcomes(timestamptz)', 'execute') ok`, [role])).rows[0]!.ok
      expect(ok).toBe(false)
    }
  })

  it('counts write, plan and review outcomes by the stated rules', async () => {
    await db.exec(`delete from public.fix_decisions; delete from public.fix_reviews; delete from public.fix_attempts;`)
    // write: astra wins twice (merged; CI green + review merge), loses three ways; one still open.
    const won = await attempt({ model: 'gpt-6.3-astra?reasoning=high', merged: true, verdict: 'merge', reviewModel: 'claude-opus-5-5' })
    await attempt({ model: 'gpt-6.3-astra', ci: 'success', verdict: 'merge', reviewModel: 'claude-opus-5-5' })
    await attempt({ model: 'gpt-6.3-astra', status: 'failed', pr: false })
    await attempt({ model: 'gpt-6.3-astra', verdict: 'hold', prState: 'closed', reviewModel: 'claude-opus-5-5' })
    await attempt({ model: 'gpt-6.3-astra', ci: 'failure' })
    await attempt({ model: 'gpt-6.3-astra', status: 'running' })
    // Folded into another PR: not a loss. Closed by Mushi Mushi's own policy after a hold: the
    // write still lost, but the close is no evidence the hold was right.
    await attempt({ model: 'gpt-6.3-astra', prState: 'closed', decided: ['folded', 'fold_agent'] })
    await attempt({ model: 'gpt-6.3-astra', verdict: 'hold', prState: 'closed', reviewModel: 'claude-opus-5-5', decided: ['closed_by_policy', 'mushi_policy'] })
    // Not Cursor Cloud: never counted.
    await attempt({ model: 'gpt-6.3-astra', agent: 'mcp', merged: true })
    await db.query(`insert into public.model_router_decisions (project_id, fix_attempt_id, role, source, model, model_id) values ($1, $2, 'plan', 'optimiser', 'gemini-4-neon', 'gemini-4-neon')`, [P, won])
    const rows = (await db.query<{ role: string; model_id: string; successes: string; failures: string }>(`select role, model_id, successes::text, failures::text from public.model_router_outcomes(now() - interval '60 days') order by role, model_id`)).rows
    expect(rows).toEqual([
      { role: 'plan', model_id: 'gemini-4-neon', successes: '1', failures: '0' },
      // opus reviewed: merge+merged (agree), merge+open (pending), hold+closed (agree).
      { role: 'review', model_id: 'claude-opus-5-5', successes: '2', failures: '0' },
      { role: 'write', model_id: 'gpt-6.3-astra', successes: '2', failures: '4' },
    ])
  })
})
