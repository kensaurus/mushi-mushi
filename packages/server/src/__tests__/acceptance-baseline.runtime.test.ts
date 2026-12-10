/**
 * Runs migration 20261216123700 (D20, acceptance checks made at triage) on PGlite.
 *
 * The first result of an acceptance check is what makes it falsifiable: it counts for E4 only
 * when that result, before the fix went live, was a failure. The trigger stamps it once, from a
 * cloud runner, and an edit of the script, address or runner starts it over.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261216123700_report_acceptance_checks.sql'), 'utf8')

const STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
  create table public.project_settings (project_id uuid primary key);
  create table public.qa_stories (
    id uuid primary key default gen_random_uuid(), project_id uuid not null, origin_report_id uuid,
    script text, target_url text, browser_provider text, created_at timestamptz not null default now());
  create table public.qa_story_runs (
    id uuid primary key default gen_random_uuid(), story_id uuid not null references public.qa_stories(id) on delete cascade,
    project_id uuid, status text, provider text, started_at timestamptz, finished_at timestamptz,
    created_at timestamptz not null default now());
`

const P = '10000000-0000-4000-8000-000000000001'
const R = '20000000-0000-4000-8000-000000000001'
let db: PGlite

async function story(acceptance = true, report: string | null = R): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.qa_stories (project_id, origin_report_id, script, target_url, browser_provider, acceptance_check)
     values ($1, $2, '{"mustNotContain":["x"]}', 'https://app.example.com/x', 'firecrawl_actions', $3) returning id`,
    [P, report, acceptance],
  )
  return rows[0].id
}

async function run(storyId: string, status: string, opts: { provider?: string; finished?: string; started?: string } = {}): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.qa_story_runs (story_id, project_id, status, provider, started_at, finished_at)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [storyId, P, status, opts.provider ?? 'firecrawl_actions', opts.started ?? null, opts.finished ?? (status === 'pending' || status === 'running' ? null : new Date().toISOString())],
  )
  return rows[0].id
}

async function first(storyId: string) {
  const { rows } = await db.query<{ acceptance_baseline_status: string | null; acceptance_baseline_run_id: string | null; acceptance_script_at: string | null }>(
    'select acceptance_baseline_status, acceptance_baseline_run_id, acceptance_script_at from public.qa_stories where id = $1',
    [storyId],
  )
  return rows[0]
}

describe('acceptance check first result (migration 20261216123700)', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(STUB)
    await db.exec(MIGRATION)
    // Idempotent: applying it twice changes nothing.
    await db.exec(MIGRATION)
  }, 60_000)
  afterAll(() => db.close())
  beforeEach(async () => {
    await db.exec('delete from public.qa_story_runs; delete from public.qa_stories;')
  })

  it('the first failed cloud run is stamped, and a later result never overwrites it', async () => {
    const s = await story()
    const runId = await run(s, 'failed')
    expect(await first(s)).toMatchObject({ acceptance_baseline_status: 'failed', acceptance_baseline_run_id: runId })
    await run(s, 'passed')
    expect((await first(s)).acceptance_baseline_status).toBe('failed')
  })

  it('a run that finishes later (pending, then passed) is stamped when it finishes', async () => {
    const s = await story()
    const runId = await run(s, 'pending')
    expect((await first(s)).acceptance_baseline_status).toBeNull()
    await db.query(`update public.qa_story_runs set status = 'passed', finished_at = now() where id = $1`, [runId])
    expect(await first(s)).toMatchObject({ acceptance_baseline_status: 'passed', acceptance_baseline_run_id: runId })
  })

  it('error, timeout, skipped and runs on a computer are not results', async () => {
    const s = await story()
    for (const status of ['error', 'timeout', 'skipped']) await run(s, status)
    await run(s, 'failed', { provider: 'local' })
    expect((await first(s)).acceptance_baseline_status).toBeNull()
    await run(s, 'failed', { provider: 'browserbase' })
    expect((await first(s)).acceptance_baseline_status).toBe('failed')
  })

  it('a story that is not an acceptance check is never stamped', async () => {
    const s = await story(false)
    await run(s, 'failed')
    expect((await first(s)).acceptance_baseline_status).toBeNull()
  })

  it('an edit of the script, address or runner starts it over; a run started before the edit does not count', async () => {
    for (const edit of [`script = '{"mustNotContain":["y"]}'`, `target_url = 'https://app.example.com/y'`, `browser_provider = 'browserbase'`]) {
      await db.exec('delete from public.qa_story_runs; delete from public.qa_stories;')
      const s = await story()
      await run(s, 'passed')
      expect((await first(s)).acceptance_baseline_status).toBe('passed')
      const before = new Date(Date.now() - 60_000).toISOString()
      await db.query(`update public.qa_stories set ${edit} where id = $1`, [s])
      const after = await first(s)
      expect(after.acceptance_baseline_status).toBeNull()
      expect(after.acceptance_script_at).not.toBeNull()
      await run(s, 'failed', { started: before })
      expect((await first(s)).acceptance_baseline_status).toBeNull()
      await run(s, 'failed', { provider: edit.startsWith('browser') ? 'browserbase' : 'firecrawl_actions', started: new Date(Date.now() + 1_000).toISOString() })
      expect((await first(s)).acceptance_baseline_status).toBe('failed')
    }
  })

  it('an update that does not change the script keeps the first result', async () => {
    const s = await story()
    await run(s, 'failed')
    await db.query(`update public.qa_stories set script = script, target_url = target_url where id = $1`, [s])
    expect((await first(s)).acceptance_baseline_status).toBe('failed')
  })

  it('a person\'s approval survives an update that leaves the script alone, and a script edit clears it', async () => {
    const PERSON = '30000000-0000-4000-8000-000000000001'
    const approval = async (id: string) =>
      (await db.query<{ by: string | null; at: string | null }>('select acceptance_approved_by as by, acceptance_approved_at as at from public.qa_stories where id = $1', [id])).rows[0]
    const s = await story()
    await db.query('update public.qa_stories set acceptance_approved_by = $2, acceptance_approved_at = now() where id = $1', [s, PERSON])
    await run(s, 'failed')
    await db.query(`update public.qa_stories set script = script, target_url = target_url, browser_provider = browser_provider where id = $1`, [s])
    expect((await approval(s)).by).toBe(PERSON)
    expect((await approval(s)).at).not.toBeNull()
    // The person approved the check as it was: a new script needs a new approval and a new first result.
    await db.query(`update public.qa_stories set script = '{"mustNotContain":["z"]}' where id = $1`, [s])
    expect(await approval(s)).toEqual({ by: null, at: null })
    expect((await first(s)).acceptance_baseline_status).toBeNull()
  })

  it('one acceptance check per report; other stories of the report are unaffected', async () => {
    await story()
    await expect(story()).rejects.toThrow(/duplicate key|unique/i)
    await story(false)
    await story(false)
  })

  it('the triage setting defaults to off and takes only off, review or auto', async () => {
    await db.exec(`insert into public.project_settings (project_id) values ('${P}')`)
    const { rows } = await db.query<{ m: string }>('select acceptance_check_mode as m from public.project_settings')
    expect(rows[0].m).toBe('off')
    await expect(db.exec(`update public.project_settings set acceptance_check_mode = 'always'`)).rejects.toThrow()
  })
})
