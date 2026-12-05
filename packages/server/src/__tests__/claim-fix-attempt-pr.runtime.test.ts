/**
 * claim_fix_attempt_pr (uq_fix_attempts_pr_url): one transaction moves a
 * pull request onto a newer attempt of the same bug, or changes nothing.
 * A failed write rolls the release back. A second claim sees the first.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(
  resolve(__dirname, '../../supabase/migrations/20261205100000_claim_fix_attempt_pr.sql'),
  'utf8',
)

const PROJECT = '10000000-0000-4000-8000-000000000001'
const REPORT = '20000000-0000-4000-8000-000000000001'
const OTHER_REPORT = '20000000-0000-4000-8000-000000000002'
const OLD = '30000000-0000-4000-8000-000000000001'
const NEXT = '30000000-0000-4000-8000-000000000002'
const LATER = '30000000-0000-4000-8000-000000000003'
const FOREIGN = '30000000-0000-4000-8000-000000000004'
const PR = 'https://github.com/o/r/pull/12'

let db: PGlite

const SCHEMA = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
  create table public.projects (id uuid primary key);
  create table public.reports (
    id uuid primary key,
    project_id uuid not null references public.projects(id)
  );
  create table public.fix_attempts (
    id uuid primary key,
    report_id uuid not null references public.reports(id),
    project_id uuid not null references public.projects(id),
    agent text not null,
    status text not null default 'pending',
    pr_url text,
    pr_number integer,
    pr_state text,
    branch text,
    branch_name text,
    commit_sha text,
    files_changed text[],
    lines_changed integer,
    summary text,
    rationale text,
    review_passed boolean,
    review_reasoning text,
    error text,
    failure_category text,
    completed_at timestamptz,
    spec_validation_warnings jsonb,
    llm_model text,
    llm_input_tokens integer,
    llm_output_tokens integer,
    superseded_by uuid references public.fix_attempts(id),
    combined_into uuid references public.fix_attempts(id),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint fix_attempts_status_not_explode check (status <> 'explode')
  );
  create unique index uq_fix_attempts_pr_url on public.fix_attempts (pr_url) where pr_url is not null and combined_into is null;
  create table public.fix_merge_queue (
    id uuid primary key default gen_random_uuid(),
    fix_attempt_id uuid not null references public.fix_attempts(id),
    project_id uuid not null,
    repo text not null,
    pr_number integer not null,
    state text not null,
    detail text,
    updated_at timestamptz,
    claimed_until timestamptz
  );
`

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows
}

async function claim(attemptId: string, prUrl: string, patch: Record<string, unknown> = {}) {
  const [row] = await q<{ v: { outcome: string; from_attempt_id?: string } }>(
    `select public.claim_fix_attempt_pr($1::uuid, $2, $3::jsonb) as v`,
    [attemptId, prUrl, JSON.stringify(patch)],
  )
  return row.v
}

async function seedAttempt(id: string, reportId: string, createdAt: string, prUrl: string | null) {
  await q(
    `insert into public.fix_attempts (id, report_id, project_id, agent, status, pr_url, pr_number, created_at)
     values ($1, $2, $3, 'cursor_cloud', 'running', $4, $5, $6)`,
    [id, reportId, PROJECT, prUrl, prUrl ? 12 : null, createdAt],
  )
}

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(SCHEMA)
  await db.exec(`insert into public.projects values ('${PROJECT}');
    insert into public.reports values ('${REPORT}', '${PROJECT}'), ('${OTHER_REPORT}', '${PROJECT}');`)
  await db.exec(MIGRATION)
})

afterAll(async () => {
  await db?.close()
})

beforeEach(async () => {
  await db.exec(`truncate public.fix_merge_queue, public.fix_attempts cascade`)
})

describe('claim_fix_attempt_pr', () => {
  // A combined fix (ADR 0111): the other reports' rows carry the lead's URL with combined_into set.
  // They are not the holder, so a newer attempt of the lead's report still takes the PR over.
  it('looks past a combined fix's other rows to the lead that holds the URL', async () => {
    const KID = '30000000-0000-4000-8000-000000000005'
    // The other row is stored first, so a lookup that does not skip it finds it before the lead.
    await seedAttempt(OLD, REPORT, '2026-12-01T00:00:00Z', null)
    await seedAttempt(KID, OTHER_REPORT, '2026-12-01T00:00:01Z', null)
    await q(`update public.fix_attempts set pr_url = $1, combined_into = $2 where id = $3`, [PR, OLD, KID])
    await q(`update public.fix_attempts set pr_url = $1, pr_number = 12 where id = $2`, [PR, OLD])
    await seedAttempt(NEXT, REPORT, '2026-12-04T00:00:00Z', null)
    expect(await claim(NEXT, PR)).toMatchObject({ outcome: 'transferred', from_attempt_id: OLD })
    const rows = await q<{ id: string; pr_url: string | null }>(`select id, pr_url from public.fix_attempts where id in ($1, $2) order by id`, [OLD, NEXT])
    expect(rows).toEqual([{ id: OLD, pr_url: null }, { id: NEXT, pr_url: PR }])
  })

  it('moves the PR, the new row, and the queue together, and a failed write puts them back', async () => {
    await seedAttempt(OLD, REPORT, '2026-12-01T00:00:00Z', PR)
    await seedAttempt(NEXT, REPORT, '2026-12-04T00:00:00Z', null)
    await q(
      `insert into public.fix_merge_queue (fix_attempt_id, project_id, repo, pr_number, state)
       values ($1, $2, 'o/r', 12, 'queued')`,
      [OLD, PROJECT],
    )

    // The index is what makes a second plain write fail. Nothing is moved.
    const duplicate = await db.query(
      `update public.fix_attempts set pr_url = $2, status = 'completed' where id = $1`,
      [NEXT, PR],
    ).then(
      () => '',
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    )
    expect(duplicate).toContain('uq_fix_attempts_pr_url')
    expect((await q<{ pr_url: string | null }>(`select pr_url from public.fix_attempts where id = $1`, [OLD]))[0].pr_url).toBe(PR)

    const moved = await claim(NEXT, PR, { status: 'completed', summary: 'retry', pr_number: 12 })
    expect(moved.outcome).toBe('transferred')
    expect(moved.from_attempt_id).toBe(OLD)
    expect((await q(`select pr_url, superseded_by from public.fix_attempts where id = $1`, [OLD]))[0]).toEqual({
      pr_url: null,
      superseded_by: NEXT,
    })
    expect((await q(`select pr_url, status, summary from public.fix_attempts where id = $1`, [NEXT]))[0]).toEqual({
      pr_url: PR,
      status: 'completed',
      summary: 'retry',
    })
    expect((await q<{ state: string }>(`select state from public.fix_merge_queue where fix_attempt_id = $1`, [OLD]))[0].state).toBe('removed')

    // The target write fails its check. The release and the queue change roll back.
    await db.exec(`truncate public.fix_merge_queue, public.fix_attempts cascade`)
    await seedAttempt(OLD, REPORT, '2026-12-01T00:00:00Z', PR)
    await seedAttempt(NEXT, REPORT, '2026-12-04T00:00:00Z', null)
    await q(
      `insert into public.fix_merge_queue (fix_attempt_id, project_id, repo, pr_number, state)
       values ($1, $2, 'o/r', 12, 'queued')`,
      [OLD, PROJECT],
    )
    await expect(claim(NEXT, PR, { status: 'explode' })).rejects.toThrow()
    expect((await q(`select pr_url, superseded_by from public.fix_attempts where id = $1`, [OLD]))[0]).toEqual({
      pr_url: PR,
      superseded_by: null,
    })
    expect((await q<{ pr_url: string | null; status: string }>(`select pr_url, status from public.fix_attempts where id = $1`, [NEXT]))[0]).toEqual({
      pr_url: null,
      status: 'running',
    })
    expect((await q<{ state: string }>(`select state from public.fix_merge_queue where fix_attempt_id = $1`, [OLD]))[0].state).toBe('queued')
  })

  it('a guarded release that matches no row does not mark the holder superseded', async () => {
    await seedAttempt(OLD, REPORT, '2026-12-01T00:00:00Z', PR)
    const updated = await q<{ id: string }>(
      `update public.fix_attempts set pr_url = null, superseded_by = $2 where id = $1 and pr_url = $3 returning id`,
      [OLD, NEXT, 'https://github.com/o/r/pull/999'],
    )
    expect(updated).toEqual([])
    expect((await q(`select pr_url, superseded_by from public.fix_attempts where id = $1`, [OLD]))[0]).toEqual({
      pr_url: PR,
      superseded_by: null,
    })
  })

  it('equal timestamps and another report do not take the PR, and a microsecond-newer claim cannot be taken back', async () => {
    await seedAttempt(OLD, REPORT, '2026-12-04T00:00:00.000000Z', PR)
    await seedAttempt(NEXT, REPORT, '2026-12-04T00:00:00.000000Z', null)
    expect((await claim(NEXT, PR, { status: 'completed' })).outcome).toBe('not_newer')
    expect((await q<{ pr_url: string | null; superseded_by: string | null }>(`select pr_url, superseded_by from public.fix_attempts where id = $1`, [OLD]))[0]).toEqual({
      pr_url: PR,
      superseded_by: null,
    })
    expect((await q<{ status: string; pr_url: string | null }>(`select status, pr_url from public.fix_attempts where id = $1`, [NEXT]))[0]).toEqual({
      status: 'running',
      pr_url: null,
    })

    await db.exec(`truncate public.fix_attempts cascade`)
    await seedAttempt(OLD, REPORT, '2026-12-04T00:00:00.000100Z', PR)
    await seedAttempt(NEXT, REPORT, '2026-12-04T00:00:00.000900Z', null)
    // JavaScript Date collapses both of these to the same millisecond.
    expect(new Date('2026-12-04T00:00:00.000100Z').getTime()).toBe(new Date('2026-12-04T00:00:00.000900Z').getTime())
    expect((await claim(NEXT, PR, { status: 'completed' })).outcome).toBe('transferred')
    expect((await claim(OLD, PR, { status: 'completed' })).outcome).toBe('not_newer')
    expect((await q<{ pr_url: string | null }>(`select pr_url from public.fix_attempts where id = $1`, [NEXT]))[0].pr_url).toBe(PR)
    expect((await q<{ pr_url: string | null }>(`select pr_url from public.fix_attempts where id = $1`, [OLD]))[0].pr_url).toBeNull()

    await db.exec(`truncate public.fix_attempts cascade`)
    await seedAttempt(OLD, REPORT, '2026-12-01T00:00:00Z', PR)
    await seedAttempt(FOREIGN, OTHER_REPORT, '2026-12-05T00:00:00Z', null)
    expect((await claim(FOREIGN, PR, { status: 'completed' })).outcome).toBe('other_report')
    expect((await q<{ pr_url: string | null; superseded_by: string | null }>(`select pr_url, superseded_by from public.fix_attempts where id = $1`, [OLD]))[0]).toEqual({
      pr_url: PR,
      superseded_by: null,
    })
    expect((await q<{ status: string }>(`select status from public.fix_attempts where id = $1`, [FOREIGN]))[0].status).toBe('running')
  })

  it('a second newer claim takes the PR from the attempt that just received it', async () => {
    await seedAttempt(OLD, REPORT, '2026-12-01T00:00:00Z', PR)
    await seedAttempt(NEXT, REPORT, '2026-12-02T00:00:00Z', null)
    await seedAttempt(LATER, REPORT, '2026-12-03T00:00:00Z', null)
    await q(
      `insert into public.fix_merge_queue (fix_attempt_id, project_id, repo, pr_number, state)
       values ($1, $2, 'o/r', 12, 'queued')`,
      [NEXT, PROJECT],
    )
    expect((await claim(NEXT, PR)).outcome).toBe('transferred')
    expect((await claim(LATER, PR, { status: 'completed' })).outcome).toBe('transferred')
    expect((await q<{ pr_url: string | null }>(`select pr_url from public.fix_attempts where id = $1`, [LATER]))[0].pr_url).toBe(PR)
    expect((await q<{ pr_url: string | null }>(`select pr_url from public.fix_attempts where id = $1`, [NEXT]))[0].pr_url).toBeNull()
    expect((await q<{ state: string }>(`select state from public.fix_merge_queue where fix_attempt_id = $1`, [NEXT]))[0].state).toBe('removed')
    expect((await claim(NEXT, PR)).outcome).toBe('not_newer')
    expect((await q<{ pr_url: string | null }>(`select pr_url from public.fix_attempts where id = $1`, [LATER]))[0].pr_url).toBe(PR)
  })

  it('an attempt that already holds the URL keeps it, and a missing attempt changes nothing', async () => {
    await seedAttempt(OLD, REPORT, '2026-12-01T00:00:00Z', PR)
    expect((await claim(OLD, PR, { status: 'completed', summary: 'same row' })).outcome).toBe('already_mine')
    expect((await q(`select pr_url, status, summary from public.fix_attempts where id = $1`, [OLD]))[0]).toEqual({
      pr_url: PR,
      status: 'completed',
      summary: 'same row',
    })
    expect((await claim(LATER, PR, { status: 'completed' })).outcome).toBe('not_found')
    expect((await q<{ pr_url: string | null; status: string }>(`select pr_url, status from public.fix_attempts where id = $1`, [OLD]))[0]).toEqual({
      pr_url: PR,
      status: 'completed',
    })
  })
})
