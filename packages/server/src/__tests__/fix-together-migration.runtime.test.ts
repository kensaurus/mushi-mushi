/**
 * Runs migration 20261204700000_fix_together on real Postgres (PGlite),
 * twice (it must be idempotent), against a stub of fix_attempts, work_claims
 * and work_queue with the live columns the triggers read.
 *
 * A child attempt (combined_into = its lead) takes the lead's run and pull
 * request state when it is made and after every later write to the lead:
 * PR opened, CI red, merged, closed unmerged, reverted. A cancelled child keeps
 * its own state. The pull request URL stays unique among leads only.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261204700000_fix_together.sql'), 'utf8')

const P = '00000000-0000-0000-0000-00000000000a'
const P2 = '00000000-0000-0000-0000-00000000000b'
const R = (n: number) => `00000000-0000-0000-0000-0000000001${String(n).padStart(2, '0')}`
const A = (n: number) => `00000000-0000-0000-0000-0000000002${String(n).padStart(2, '0')}`

let db: PGlite

async function attempt(id: string): Promise<Record<string, unknown>> {
  const r = await db.query<Record<string, unknown>>(`select * from public.fix_attempts where id = $1`, [id])
  return r.rows[0]!
}

describe('migration 20261204700000_fix_together on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      create table public.fix_attempts (
        id uuid primary key,
        report_id uuid,
        project_id uuid,
        agent text,
        branch text,
        pr_url text,
        commit_sha text,
        status text,
        files_changed text[],
        lines_changed integer,
        summary text,
        review_passed boolean,
        review_reasoning text,
        error text,
        started_at timestamptz,
        completed_at timestamptz,
        created_at timestamptz default now(),
        updated_at timestamptz default now(),
        repo_id uuid,
        pr_number integer,
        check_run_status text,
        check_run_conclusion text,
        check_run_updated_at timestamptz,
        llm_model text,
        llm_input_tokens integer,
        merged_at timestamptz,
        pr_state text,
        failure_category text,
        failure_diagnostic text,
        cursor_agent_id text,
        branch_name text,
        ci_infra jsonb,
        regressed_at timestamptz,
        merged_via_pr_number integer,
        merged_via_pr_url text,
        merge_commit_sha text,
        live_at timestamptz,
        live_commit text,
        live_source text,
        live_checked_at timestamptz
      );
      create unique index uq_fix_attempts_pr_url on public.fix_attempts (pr_url) where pr_url is not null;
      create table public.work_queue (id uuid primary key default gen_random_uuid(), lane_id uuid, report_id uuid);
      create table public.work_claims (id uuid primary key default gen_random_uuid(), report_id uuid, status text);
      create table public.work_hosts (id uuid primary key default gen_random_uuid(), takes text[] not null default '{}');
    `)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    await db.exec(`
      insert into public.fix_attempts (id, report_id, project_id, agent, status, llm_input_tokens, cursor_agent_id)
        values ('${A(1)}', '${R(1)}', '${P}', 'mcp', 'running', 1200, 'cur-1');
      insert into public.fix_attempts (id, report_id, project_id, agent, status, combined_into)
        values ('${A(2)}', '${R(2)}', '${P}', 'whatever', 'pending', '${A(1)}'),
               ('${A(3)}', '${R(3)}', '${P}', 'whatever', 'pending', '${A(1)}');
    `)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('adds the three columns and keeps the PR URL unique among leads only', async () => {
    const cols = await db.query<{ t: string; c: string }>(
      `select table_name t, column_name c from information_schema.columns
        where table_schema = 'public' and column_name in ('combined_into', 'combined_report_ids') order by 1, 2`,
    )
    expect(cols.rows.map((r) => `${r.t}.${r.c}`)).toEqual(['fix_attempts.combined_into', 'work_claims.combined_into', 'work_queue.combined_report_ids'])
    const idx = await db.query<{ d: string }>(`select indexdef d from pg_indexes where indexname = 'uq_fix_attempts_pr_url'`)
    expect(idx.rows).toHaveLength(1)
    expect(idx.rows[0]!.d).toMatch(/combined_into IS NULL/)
  })

  it('makes a child with its lead state, never its tokens or the vendor agent id', async () => {
    const child = await attempt(A(2))
    expect(child.status).toBe('running')
    expect(child.agent).toBe('mcp')
    expect(child.llm_input_tokens).toBeNull()
    expect(child.cursor_agent_id).toBeNull()
    expect(child.report_id).toBe(R(2))
  })

  it('mirrors the pull request onto every child once the lead opens it', async () => {
    await db.exec(`update public.fix_attempts set status = 'completed', branch = 'mushi/fix-together-1',
      pr_url = 'https://github.com/o/r/pull/7', pr_number = 7, pr_state = 'draft', commit_sha = 'abc' where id = '${A(1)}'`)
    for (const id of [A(2), A(3)]) {
      const c = await attempt(id)
      expect([c.status, c.pr_url, c.pr_number, c.pr_state, c.branch, c.commit_sha]).toEqual(['completed', 'https://github.com/o/r/pull/7', 7, 'draft', 'mushi/fix-together-1', 'abc'])
    }
  })

  it('mirrors a red CI run', async () => {
    await db.exec(`update public.fix_attempts set check_run_status = 'completed', check_run_conclusion = 'failure', ci_infra = '{"verdict":"code"}' where id = '${A(1)}'`)
    const c = await attempt(A(3))
    expect([c.check_run_status, c.check_run_conclusion, c.ci_infra]).toEqual(['completed', 'failure', { verdict: 'code' }])
  })

  it('refuses a second lead on the same PR, and a child of a child', async () => {
    await expect(
      db.exec(`insert into public.fix_attempts (id, report_id, project_id, status, pr_url) values ('${A(9)}', '${R(9)}', '${P}', 'completed', 'https://github.com/o/r/pull/7')`),
    ).rejects.toThrow(/unique/i)
    await expect(
      db.exec(`insert into public.fix_attempts (id, report_id, project_id, status, combined_into) values ('${A(8)}', '${R(8)}', '${P}', 'pending', '${A(2)}')`),
    ).rejects.toThrow(/lead attempt/)
  })

  it('refuses a child from another app, or for the lead report itself', async () => {
    await expect(
      db.exec(`insert into public.fix_attempts (id, report_id, project_id, status, combined_into) values ('${A(7)}', '${R(7)}', '${P2}', 'pending', '${A(1)}')`),
    ).rejects.toThrow(/one app/)
    await expect(
      db.exec(`insert into public.fix_attempts (id, report_id, project_id, status, combined_into) values ('${A(6)}', '${R(1)}', '${P}', 'pending', '${A(1)}')`),
    ).rejects.toThrow(/one attempt per report/)
  })

  it('leaves a cancelled child alone', async () => {
    await db.exec(`update public.fix_attempts set status = 'cancelled' where id = '${A(3)}'`)
    await db.exec(`update public.fix_attempts set pr_state = 'closed' where id = '${A(1)}'`)
    expect((await attempt(A(3))).pr_state).toBe('draft')
    expect((await attempt(A(2))).pr_state).toBe('closed')
    await db.exec(`update public.fix_attempts set pr_state = 'open', status = 'completed' where id = '${A(1)}'`)
  })

  it('mirrors the merge, the shipped-via PR and a later revert', async () => {
    await db.exec(`update public.fix_attempts set merged_at = '2026-12-04T10:00:00Z', pr_state = 'merged', merged_via_pr_number = 9,
      merged_via_pr_url = 'https://github.com/o/r/pull/9' where id = '${A(1)}'`)
    let c = await attempt(A(2))
    expect([c.pr_state, c.merged_via_pr_number]).toEqual(['merged', 9])
    expect(new Date(c.merged_at as string).toISOString()).toBe('2026-12-04T10:00:00.000Z')
    await db.exec(`update public.fix_attempts set regressed_at = '2026-12-04T11:00:00Z' where id = '${A(1)}'`)
    c = await attempt(A(2))
    expect(new Date(c.regressed_at as string).toISOString()).toBe('2026-12-04T11:00:00.000Z')
  })

  // One agent run per bug (fix-per-bug-db.ts closeFix, 2026-12-30): the bugs that were not fixed leave the pull request first.
  it('lets a bug that was not fixed out, gives the pull request to a fixed one, and the merge reaches only the fixed ones', async () => {
    await db.exec(`
      insert into public.fix_attempts (id, report_id, project_id, agent, status) values ('${A(21)}', '${R(21)}', '${P}', 'cursor_cloud', 'running');
      update public.fix_attempts set branch = 'bugfix/together' where id = '${A(21)}';
      insert into public.fix_attempts (id, report_id, project_id, status, combined_into) values
        ('${A(22)}', '${R(22)}', '${P}', 'pending', '${A(21)}'), ('${A(23)}', '${R(23)}', '${P}', 'pending', '${A(21)}');
      update public.fix_attempts set combined_into = null, branch = null, report_id = '${R(21)}', cursor_agent_id = 'agent-1' where id = '${A(22)}';
      update public.fix_attempts set report_id = '${R(22)}' where id = '${A(21)}';
      update public.fix_attempts set status = 'failed', error = 'nothing changed' where id = '${A(22)}';
      update public.fix_attempts set status = 'completed', pr_url = 'https://github.com/o/r/pull/21', pr_number = 21, pr_state = 'merged', merged_at = now() where id = '${A(21)}';
    `)
    const left = await attempt(A(22))
    expect([left.report_id, left.status, left.pr_url, left.merged_at, left.branch]).toEqual([R(21), 'failed', null, null, null])
    expect((await attempt(A(21))).report_id).toBe(R(22))
    const child = await attempt(A(23))
    expect([child.pr_number, child.pr_state]).toEqual([21, 'merged'])
  })

  it('lets a daemon say it takes combined fixes, and nothing unknown', async () => {
    await db.exec(`insert into public.work_hosts (takes) values ('{screens_web,fix_together}')`)
    await expect(db.exec(`insert into public.work_hosts (takes) values ('{fix_everything}')`)).rejects.toThrow(/work_hosts_takes_check/)
  })

  it('gives no client role EXECUTE on the trigger functions', async () => {
    for (const fn of ['fix_attempts_combined_pull', 'fix_attempts_combined_push']) {
      for (const role of ['anon', 'authenticated']) {
        const r = await db.query<{ v: boolean }>(`select has_function_privilege('${role}', 'public.${fn}()', 'EXECUTE') v`)
        expect(r.rows[0]!.v, `${role} ${fn}`).toBe(false)
      }
    }
  })
})
