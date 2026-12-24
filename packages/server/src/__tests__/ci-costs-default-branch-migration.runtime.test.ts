/**
 * Runs migration 20261225100000_ci_costs_default_branch on real Postgres (PGlite), twice, over the two
 * functions as the earlier migrations left them: a run on the repo's own default branch is told apart
 * from other branches, nothing else in the answer moves, the TypeScript twins say the same, and
 * work_mem and the grants stay.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { aggregateCiJobs, type CompareJobRow } from '../../supabase/functions/_shared/ci-compare.ts'
import { aggregateCostFacts, type CostFactJobRow } from '../../supabase/functions/_shared/ci-cost-facts.ts'
import { markDefaultBranch } from '../../supabase/functions/_shared/release-branch.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const sql = (name: string) => readFileSync(resolve(__dirname, '../../supabase/migrations', name), 'utf8')
const fn = (file: string, name: string): string => {
  const text = sql(file)
  const start = text.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`)
  return text.slice(start, text.indexOf('$fn$;', start) + 5)
}
const MIGRATION = sql('20261225100000_ci_costs_default_branch.sql')
const A = '1000000a-0000-4000-8000-000000000000'
const B = '1000000b-0000-4000-8000-000000000000'
const FROM = '2026-12-01T00:00:00.000Z'
const TO = '2026-12-31T00:00:00.000Z'

const REPOS = [
  { project_id: A, repo_url: 'https://github.com/Acme/shop.git', default_branch: 'develop' },
  { project_id: A, repo_url: 'https://github.com/acme/my.app/', default_branch: 'trunk' },
  // The same repo linked in another app, with another branch: it says nothing about app A.
  { project_id: B, repo_url: 'https://github.com/acme/shop', default_branch: 'release' },
]
// project, repo, branch, seconds: every job costs its own number of minutes.
const JOBS: Array<[string, string, string | null, number]> = [
  [A, 'acme/shop', 'develop', 60],
  [A, 'acme/shop', 'main', 120],
  [A, 'acme/shop', 'release', 240],
  [A, 'acme/shop', 'cursor/mushi-fix-1', 480],
  [A, 'acme/shop', null, 960],
  [A, 'acme/my.app', 'trunk', 60],
  [A, 'acme/my.app', 'develop', 120],
  [B, 'acme/shop', 'develop', 60],
  [B, 'acme/shop', 'release', 120],
]
const rows = JOBS.map(([project_id, repo, head_branch, duration_seconds], i) => ({
  id: `2000000a-0000-4000-8000-00000000000${i}`, project_id, repo, workflow_name: 'CI', job_name: 'Build', event: 'push', head_branch,
  pr_number: null, run_id: i + 1, run_attempt: 1, status: 'completed', ci_kind: 'passed', runner_name: 'GitHub Actions 1',
  runner_group_name: 'GitHub Actions', runner_kind: 'github_hosted' as const, runner_labels: ['ubuntu-latest'], queue_seconds: 3, duration_seconds,
  started_at: '2026-12-10T00:00:00.000Z', completed_at: '2026-12-10T01:00:00.000Z', gh_created_at: '2026-12-10T00:00:00.000Z',
}))

let db: PGlite
type Answer = { workflows: Array<Record<string, unknown>>; events: Array<Record<string, unknown>> }
const call = async (name: string): Promise<Answer> =>
  (await db.query<{ r: Answer }>(`select public.${name}(array['${A}','${B}']::uuid[], '${FROM}', '${TO}') as r`)).rows[0]!.r
/** Per repo: minutes on main or master, and on its own default branch of another name. */
const mainMinutes = (workflows: Array<Record<string, unknown>>) =>
  Object.fromEntries(workflows.map((w) => [`${w.project_id === A ? 'A' : 'B'} ${w.repo}`, [w.main_billed_minutes, w.default_billed_minutes]]))
const kinds = (events: Array<Record<string, unknown>>) =>
  Object.fromEntries(events.map((e) => [`${e.project_id === A ? 'A' : 'B'} ${e.repo} ${e.branch_kind}`, Number(e.billed_minutes)]).sort())
const without = (list: Array<Record<string, unknown>>, key: string) => list.map((x) => JSON.stringify(Object.entries(x).filter(([k]) => k !== key).sort())).sort()

let before: { compare: Answer; facts: Answer }

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table project_repos (project_id uuid, repo_url text, default_branch text);
    create table ci_jobs (id uuid, project_id uuid, repo text, workflow_name text, job_name text, event text, head_branch text, pr_number int,
      run_id bigint, run_attempt int, status text, ci_kind text, runner_name text, runner_group_name text, runner_kind text, runner_labels text[],
      queue_seconds int, duration_seconds int, started_at timestamptz, completed_at timestamptz, gh_created_at timestamptz, steps jsonb);
  `)
  for (const r of REPOS) await db.query('insert into project_repos values ($1, $2, $3)', Object.values(r))
  for (const r of rows) {
    const keys = Object.keys(r)
    await db.query(`insert into ci_jobs (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(r))
  }
  await db.exec(fn('20261022050303_ci_cost_compare.sql', 'ci_runner_comparison'))
  await db.exec(fn('20261027091500_ci_billing_real_bill.sql', 'ci_cost_facts'))
  await db.exec(sql('20261111093351_ci_cost_rpcs_work_mem.sql'))
  before = { compare: await call('ci_runner_comparison'), facts: await call('ci_cost_facts') }
  await db.exec(MIGRATION)
  await db.exec(MIGRATION)
}, 60_000)
afterAll(async () => {
  await db.close()
})

describe('migration 20261225100000_ci_costs_default_branch on Postgres', () => {
  const MAIN = { 'A acme/shop': [2, 1], 'A acme/my.app': [0, 1], 'B acme/shop': [0, 2] }
  const KINDS = {
    'A acme/my.app default': 1, 'A acme/my.app other': 2,
    'A acme/shop agent': 8, 'A acme/shop default': 3, 'A acme/shop other': 20,
    'B acme/shop default': 2, 'B acme/shop other': 1,
  }

  it("counts the repo's own default branch as its main branch, for that app only", async () => {
    expect(mainMinutes(before.compare.workflows)).toEqual({ 'A acme/shop': [2, undefined], 'A acme/my.app': [0, undefined], 'B acme/shop': [0, undefined] })
    expect(mainMinutes((await call('ci_runner_comparison')).workflows)).toEqual(MAIN)
    expect(kinds((await call('ci_cost_facts')).events)).toEqual(KINDS)
  })

  it('moves nothing else: every other number stays', async () => {
    const compare = await call('ci_runner_comparison')
    expect(without(compare.workflows, 'default_billed_minutes')).toEqual(without(before.compare.workflows, 'default_billed_minutes'))
    expect({ ...compare, workflows: null }).toEqual({ ...before.compare, workflows: null })
    expect({ ...(await call('ci_cost_facts')), events: null }).toEqual({ ...before.facts, events: null })
  })

  it('a repo linked twice is not counted twice', async () => {
    await db.query('insert into project_repos values ($1, $2, $3)', [A, 'git@github.com:acme/shop.git', 'develop'])
    expect(mainMinutes((await call('ci_runner_comparison')).workflows)).toEqual(MAIN)
    expect(kinds((await call('ci_cost_facts')).events)).toEqual(KINDS)
  })

  it('the TypeScript twins give the same answer', async () => {
    const window = { from: new Date(FROM), to: new Date(TO) }
    const marked = (await markDefaultBranch(makeFakeDb({ project_repos: REPOS }) as never, rows)).rows
    expect(mainMinutes(aggregateCiJobs(marked as CompareJobRow[], window).workflows as never)).toEqual(MAIN)
    expect(kinds(aggregateCostFacts(marked as CostFactJobRow[], window).events as never)).toEqual(KINDS)
  })

  it('keeps work_mem and lets only the service role call them', async () => {
    const got = (await db.query<{ proname: string; proconfig: string[]; anon: boolean; service: boolean }>(`
      select proname, proconfig, has_function_privilege('anon', oid, 'execute') as anon, has_function_privilege('service_role', oid, 'execute') as service
      from pg_proc where proname in ('ci_cost_facts', 'ci_runner_comparison')`)).rows
    expect(got).toHaveLength(2)
    for (const f of got) {
      expect(f.proconfig).toContain('work_mem=64MB')
      expect(f).toMatchObject({ anon: false, service: true })
    }
  })
})
