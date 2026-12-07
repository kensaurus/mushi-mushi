/**
 * Runs migration 20261212200000 on PGlite with two reporters in one combined
 * fix (MB-007): whose deletion erases an ask's words, what a legal hold keeps,
 * and that an active ask keeps holding its pull request when its report, and
 * with it the fix, is deleted.
 */
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, it } from 'vitest'

const MIGRATION = readFileSync(new URL('../../supabase/migrations/20261212200000_fix_change_requests.sql', import.meta.url), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const [P, ANN, BOB, FIX, CHILD, ASK] = [id(1), id(2), id(3), id(4), id(5), id(6)]
let db: PGlite

beforeEach(async () => {
  db = new PGlite()
  // The parents, trimmed, with the production cascades (fix_attempts.report_id deletes the fix with its report).
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users (id uuid primary key);
    create table public.projects (id uuid primary key);
    create table public.reports (id uuid primary key, project_id uuid not null references public.projects(id) on delete cascade);
    create table public.fix_attempts (id uuid primary key, project_id uuid not null references public.projects(id) on delete cascade,
      report_id uuid not null references public.reports(id) on delete cascade, combined_into uuid references public.fix_attempts(id) on delete set null);
    create table public.work_lanes (id uuid primary key); create table public.byok_keys (id uuid primary key);
    create table public.project_settings (project_id uuid); create table public.work_hosts (takes text[]);
    create table public.project_retention_policies (project_id uuid primary key, legal_hold boolean);`)
  await db.exec(MIGRATION)
  await db.exec(MIGRATION) // Idempotent.
  await db.exec(`insert into projects values ('${P}'); insert into reports values ('${ANN}', '${P}'), ('${BOB}', '${P}');
    insert into fix_attempts values ('${FIX}', '${P}', '${ANN}', null), ('${CHILD}', '${P}', '${BOB}', '${FIX}');`)
})
afterEach(async () => db.close())

const ask = (status: string) => db.exec(`
  insert into fix_change_requests (id, project_id, fix_attempt_id, fix_id, report_id, report_count, pr_url, body, reason, runner, status, head_sha_before)
    values ('${ASK}', '${P}', '${FIX}', '${FIX}', '${ANN}', 2, 'https://github.com/o/r/pull/7', 'Ann and Bob both want it.', 'It said: Ann', 'cursor_cloud', '${status}', 'h');
  insert into fix_change_request_reports values ('${ASK}', '${ANN}'), ('${ASK}', '${BOB}');`)
const row = async () => (await db.query<Record<string, unknown>>('select * from fix_change_requests')).rows[0]
const gone = { body: null, reason: null, text_erased_at: expect.any(Date) }

it("deleting Bob's report erases the words and leaves the ask on its fix", async () => {
  for (const status of ['running', 'completed']) {
    await db.exec(`delete from fix_change_requests; insert into reports values ('${BOB}', '${P}') on conflict do nothing;`)
    await ask(status)
    await db.exec(`delete from reports where id = '${BOB}'`)
    expect(await row(), status).toMatchObject({ ...gone, status, fix_attempt_id: FIX })
  }
})

it("deleting Ann's report takes the fix, but an active ask keeps a row without words that still names the pull request", async () => {
  for (const status of ['queued', 'dispatched', 'running']) {
    await db.exec(`delete from fix_change_requests; insert into reports values ('${ANN}', '${P}') on conflict do nothing; insert into fix_attempts values ('${FIX}', '${P}', '${ANN}', null) on conflict do nothing;`)
    await ask(status)
    await db.exec(`delete from reports where id = '${ANN}'`)
    expect((await db.query(`select 1 from fix_attempts where id = '${FIX}'`)).rows).toEqual([])
    expect(await row(), status).toMatchObject({ ...gone, status, fix_attempt_id: null, fix_id: FIX, pr_url: 'https://github.com/o/r/pull/7' })
  }
})

it('a finished ask goes with its fix', async () => {
  await ask('completed')
  await db.exec(`delete from reports where id = '${ANN}'`)
  expect(await row()).toBeUndefined()
})

// One person with both reports, or a retention batch: the row is updated twice in one transaction.
it('both reports deleted at once, in either order or one statement', async () => {
  const del = (r: string) => `delete from reports where id = '${r}';`
  for (const sql of ['delete from reports;', del(ANN) + del(BOB), del(BOB) + del(ANN)]) {
    await db.exec(`delete from fix_change_requests; insert into reports values ('${ANN}', '${P}'), ('${BOB}', '${P}') on conflict do nothing; insert into fix_attempts values ('${FIX}', '${P}', '${ANN}', null) on conflict do nothing;`)
    await ask('running')
    await db.exec(`begin; ${sql} commit;`)
    expect(await row(), sql).toMatchObject({ ...gone, fix_attempt_id: null, report_id: null })
  }
})

it('a legal hold keeps the words, whichever report goes, and marks them due', async () => {
  for (const [report, status] of [[BOB, 'completed'], [ANN, 'completed'], [ANN, 'running']] as const) {
    await db.exec(`delete from fix_change_requests; insert into reports values ('${ANN}', '${P}'), ('${BOB}', '${P}') on conflict do nothing;
      insert into fix_attempts values ('${FIX}', '${P}', '${ANN}', null) on conflict do nothing;
      insert into project_retention_policies values ('${P}', true) on conflict do nothing;`)
    await ask(status)
    await db.exec(`delete from reports where id = '${report}'`)
    expect(await row(), `${report} ${status}`).toMatchObject({ body: 'Ann and Bob both want it.', erase_due: true, text_erased_at: null })
  }
})

it('deleting the fix or the project removes everything, active or not', async () => {
  for (const sql of [`delete from fix_attempts where id = '${FIX}'`, 'delete from projects']) {
    await db.exec('delete from fix_change_requests')
    if (!(await db.query(`select 1 from fix_attempts where id = '${FIX}'`)).rows.length) await db.exec(`insert into fix_attempts values ('${FIX}', '${P}', '${ANN}', null)`)
    await ask('running')
    await db.exec(sql)
    expect(await row(), sql).toBeUndefined()
    expect((await db.query('select 1 from fix_change_request_reports')).rows).toEqual([])
  }
})

it('one active ask per fix, and nobody but the service role reads either table', async () => {
  await ask('running')
  await expect(db.exec(`insert into fix_change_requests (project_id, fix_attempt_id, fix_id, pr_url, body, runner, head_sha_before) values ('${P}', '${FIX}', '${FIX}', 'x', 'y', 'builtin', 'h')`)).rejects.toThrow(/uq_fix_change_requests_active/)
  for (const role of ['anon', 'authenticated']) for (const t of ['fix_change_requests', 'fix_change_request_reports']) {
    expect((await db.query<{ ok: boolean }>(`select has_table_privilege('${role}', 'public.${t}', 'select') ok`)).rows[0]!.ok).toBe(false)
  }
})
