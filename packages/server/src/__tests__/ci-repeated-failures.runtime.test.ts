/**
 * FILE: packages/server/src/__tests__/ci-repeated-failures.runtime.test.ts
 * PURPOSE: ci_repeated_failures (migration 20261230111300, real Postgres through PGlite) and onlySumsUp
 *          (_shared/ci-jobs.ts) call the same jobs summing-up jobs, and the runner comparison's pull
 *          request pass rate leaves them out (BL-430).
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { onlySumsUp } from '../../supabase/functions/_shared/ci-jobs.ts'
import { loadComparisonData } from '../../supabase/functions/_shared/ci-compare-load.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000001'
const FROM = new Date('2026-12-29T00:00:00Z')
const TO = new Date('2026-12-30T00:00:00Z')
const s = (name: string, conclusion: string | null = 'success') => ({ name, conclusion })
const SETUP = s('Set up job')
const DONE = s('Complete job')

const STEPS: Array<[string, unknown]> = [
  ['one step', [SETUP, s('Fail unless every job passed', 'failure'), DONE]],
  ['two steps', [SETUP, s('Read the results'), s('Fail', 'failure'), DONE]],
  ['three steps', [SETUP, s('a'), s('b'), s('c', 'failure'), DONE]],
  ['a skipped step does not count', [s('set up job'), s('a'), s('b', 'skipped'), s('c', 'failure'), s('COMPLETE JOB')]],
  ['a checkout', [SETUP, s('Run actions/Checkout@v4', 'failure'), DONE]],
  ['a skipped checkout', [SETUP, s('Checkout', 'skipped'), s('Fail', 'failure')]],
  ['only the frame', [SETUP, DONE]],
  ['no steps', []],
  ['steps not known', null],
  ['a step still open', [SETUP, s('Fail', null)]],
]

let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table public.ci_jobs (id uuid primary key default gen_random_uuid(), project_id uuid, run_id bigint, run_attempt int, job_id bigint, job_name text,
      ci_kind text, infra boolean default false, status text default 'completed', steps jsonb, gh_created_at timestamptz, started_at timestamptz, completed_at timestamptz);`)
  await db.exec(readFileSync(resolve(__dirname, '../../supabase/migrations/20261230111300_ci_repeated_failures.sql'), 'utf8'))
}, 60_000)
afterAll(async () => { await db.close() })

describe('a job that only sums up the others', () => {
  it('is the same in the database and in the code', async () => {
    for (const [i, [name, steps]] of STEPS.entries()) {
      await db.query(`insert into public.ci_jobs (project_id, run_id, run_attempt, job_id, job_name, ci_kind, steps, gh_created_at, started_at, completed_at) values
        ($1,$2,1,1,'tests','code_failure','[{"name":"Checkout","conclusion":"success"}]','2026-12-29T10:00Z','2026-12-29T10:00Z','2026-12-29T10:05Z'),
        ($1,$2,1,2,$3,'code_failure',$4,'2026-12-29T10:06Z','2026-12-29T10:06Z','2026-12-29T10:07Z')`, [P, i + 1, name, steps === null ? null : JSON.stringify(steps)])
    }
    const named = (await db.query<{ job_name: string }>(`select j.job_name from public.ci_repeated_failures(array['${P}']::uuid[], '2026-12-29') r join public.ci_jobs j using (id) order by j.run_id`)).rows.map((r) => r.job_name)
    const code = STEPS.filter(([, steps]) => onlySumsUp({ ci_kind: 'code_failure', steps } as never)).map(([name]) => name)
    expect(named).toEqual(code)
    expect(code).toEqual(['one step', 'two steps', 'a skipped step does not count', 'a skipped checkout', 'a step still open'])
  })
})

describe('the pull request pass rate of the runner comparison', () => {
  const job = (id: string, ci_kind: string, extra: Record<string, unknown> = {}) => ({
    id, project_id: P, repo: 'acme/app', workflow_name: 'CI', job_name: id, event: 'pull_request', head_branch: 'fix', pr_number: 7, run_attempt: 1, status: 'completed', ci_kind,
    runner_name: 'aw-app-1', runner_group_name: null, runner_kind: 'self_hosted', runner_labels: ['self-hosted'], queue_seconds: 1, duration_seconds: 60,
    started_at: '2026-12-29T10:00:00Z', completed_at: '2026-12-29T10:01:00Z', gh_created_at: '2026-12-29T10:00:00Z', ...extra,
  })
  const jobs = [job('build', 'passed'), job('tests', 'code_failure'), job('gate', 'code_failure'), job('gate on main', 'code_failure', { event: 'push', pr_number: null })]
  const load = (repeats: string[] | null) => {
    const fake = makeFakeDb({ ci_jobs: jobs, project_repos: [] }, { rpc: () => [] }) as unknown as { from: (t: string) => unknown }
    const rpc = async (name: string) => name === 'ci_repeated_failures'
      ? repeats ? { data: repeats.map((id) => ({ id })), error: null } : { data: null, error: { message: 'down' } }
      : { data: null, error: { code: 'PGRST202', message: 'not there' } }
    return loadComparisonData({ from: fake.from.bind(fake), rpc } as never, [P], FROM, TO)
  }

  it('counts the failure once, and only for pull requests', async () => {
    const [g] = (await load(['gate', 'gate on main'])).data.groups
    expect(g).toMatchObject({ jobs: 4, finished: 4, pr_counted: 2, pr_passed: 1 })
  })

  it('counts as before when the repeats cannot be read', async () => {
    expect((await load(null)).data.groups[0]).toMatchObject({ pr_counted: 3, pr_passed: 1 })
  })
})
