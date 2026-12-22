/**
 * Runs the GitHub comment-ask migrations on PGlite: deleting a project keeps
 * the repository's admission rows, settle_github_comment_ask never clears
 * a queued ask, a comment ask stores the Integrations key fingerprint, and
 * settlement takes the repository lock before the comment row. Not run
 * against a hosted database.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const dir = resolve(__dirname, '../../supabase/migrations')
const sql = (name: string) => readFileSync(resolve(dir, name), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [P1, P2, R1, R2, F1, F2] = [id(1), id(2), id(3), id(4), id(5), id(6)]

let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth; create table auth.users (id uuid primary key);
    create table public.projects (id uuid primary key);
    create table public.reports (id uuid primary key, project_id uuid not null references public.projects(id) on delete cascade);
    create table public.fix_attempts (id uuid primary key, project_id uuid not null references public.projects(id) on delete cascade,
      report_id uuid not null references public.reports(id) on delete cascade, combined_into uuid);
    create table public.work_lanes (id uuid primary key); create table public.byok_keys (id uuid primary key);
    create table public.project_settings (project_id uuid); create table public.work_hosts (takes text[]);
    create table public.project_retention_policies (project_id uuid primary key, legal_hold boolean);
    create or replace function public.require_second_step(regclass) returns void language sql as $$ select $$;
    insert into projects values ('${P1}'), ('${P2}');
    insert into reports values ('${R1}', '${P1}'), ('${R2}', '${P2}');
    insert into fix_attempts values ('${F1}', '${P1}', '${R1}', null), ('${F2}', '${P2}', '${R2}', null);
  `)
  await db.exec(sql('20261212300400_fix_change_requests.sql'))
  await db.exec(sql('20261220100000_github_comment_asks.sql'))
  await db.exec(sql('20261220110000_github_comment_ask_admit.sql'))
  await db.exec(sql('20261220120000_github_comment_ask_keep.sql'))
  await db.exec(sql('20261222100000_github_comment_ask_dispatch.sql'))
  await db.exec(sql('20261222100000_github_comment_ask_dispatch.sql'))
})
afterAll(async () => db.close())

const admit = (project: string, fix: string, report: string, delivery: string, comment: number, pr: number) =>
  db.query<{ admit: { status: string; ask_id?: string } }>(
    `select public.admit_github_comment_ask($1, $2, $3, 'o/r', $4, 'reviewer', 42, $5, array[$6]::uuid[], 'keep it', 'abc', null, 'legacy') as admit`,
    [delivery, comment, project, `https://github.com/o/r/pull/${pr}`, fix, report],
  )

describe('github comment asks survive a project delete and a failed redelivery', () => {
  it('deleting one app leaves the repository hour counted for the app that remains', async () => {
    for (let i = 0; i < 5; i++) {
      const row = await admit(P1, F1, R1, `d-${i}`, 100 + i, 10 + i)
      expect(row.rows[0]!.admit.status).toBe('queued')
    }
    await db.exec(`delete from projects where id = '${P1}'`)
    const kept = await db.query<{ n: string; project_id: string | null }>(
      `select count(*)::text as n, min(project_id::text) as project_id from github_comment_asks where repo = 'o/r' and outcome = 'queued'`,
    )
    expect(kept.rows[0]).toEqual({ n: '5', project_id: null })
    const sixth = await admit(P2, F2, R2, 'd-5', 200, 20)
    expect(sixth.rows[0]!.admit.status).toBe('limited')
  })

  it('a failed settlement after admission leaves the queued row and its ask id', async () => {
    const queued = await db.query<{ delivery_id: string; ask_id: string; outcome: string }>(
      `select delivery_id, ask_id::text, outcome from github_comment_asks where delivery_id = 'd-5'`,
    )
    // The sixth was refused as limited, so settle a queued row from the first project.
    const row = (await db.query<{ delivery_id: string; ask_id: string }>(
      `select delivery_id, ask_id::text from github_comment_asks where outcome = 'queued' order by comment_id limit 1`,
    )).rows[0]!
    await db.query(`select public.settle_github_comment_ask($1, 'failed', 'redelivery failed', null)`, [row.delivery_id])
    const after = (await db.query<{ outcome: string; ask_id: string }>(
      `select outcome, ask_id::text from github_comment_asks where delivery_id = $1`,
      [row.delivery_id],
    )).rows[0]
    expect(after).toEqual({ outcome: 'queued', ask_id: row.ask_id })
    expect(queued.rows[0]?.outcome).toBe('refused')
  })

  it('a comment ask stores the Integrations key fingerprint, and settlement locks the repository before the row', async () => {
    const hash = 'a'.repeat(64)
    const stored = await db.query<{ admit: { status: string } }>(
      `select public.admit_github_comment_ask('d-hash', 300, $1, 'o/hash', 'https://github.com/o/hash/pull/3', 'reviewer', 42, $2, array[$3]::uuid[], 'keep it', 'abc', null, 'legacy', $4) as admit`,
      [P2, F2, R2, hash],
    )
    expect(stored.rows[0]!.admit.status).toBe('queued')
    const row = await db.query<{ legacy_key_sha256: string }>(
      `select legacy_key_sha256 from fix_change_requests where comment_id = 300`,
    )
    expect(row.rows[0]!.legacy_key_sha256).toBe(hash)

    const settle = sql('20261222100000_github_comment_ask_dispatch.sql')
    const body = settle.slice(settle.indexOf('create or replace function public.settle_github_comment_ask'))
    const unlocked = body.indexOf('select repo into v_repo')
    const advisory = body.indexOf('pg_advisory_xact_lock')
    const locked = body.indexOf('for update')
    expect(unlocked).toBeGreaterThan(0)
    expect(advisory).toBeGreaterThan(unlocked)
    expect(locked).toBeGreaterThan(advisory)
    expect(body.slice(unlocked, advisory)).not.toContain('for update')
  })
})
