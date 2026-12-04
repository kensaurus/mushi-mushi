/**
 * repo_activity_events on Postgres (PGlite). The activity route's list read
 * walks a project's history. This function looks up each attempt id, keeps
 * project_id, and returns the newest rows by event time (`at`).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261204500000_repo_activity_events.sql'), 'utf8')

const P = '1000000a-0000-4000-8000-000000000001'
const Q = '2000000a-0000-4000-8000-000000000002'
const A = '4000000a-0000-4000-8000-00000000000a'
const B = '4000000a-0000-4000-8000-00000000000b'

let db: PGlite

interface PlanNode {
  'Node Type'?: string
  'Relation Name'?: string
  'Index Name'?: string
  'Actual Rows'?: number
  Plans?: PlanNode[]
}

function walk(node: PlanNode, visit: (n: PlanNode) => void): void {
  visit(node)
  for (const child of node.Plans ?? []) walk(child, visit)
}

describe('repo_activity_events on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      create table public.fix_events (
        id uuid primary key default gen_random_uuid(),
        fix_attempt_id uuid not null,
        project_id uuid not null,
        kind text not null,
        status text,
        label text not null,
        detail text,
        at timestamptz not null,
        created_at timestamptz not null default now()
      );
      create index idx_fix_events_attempt on public.fix_events (fix_attempt_id, at);
      create index idx_fix_events_project_id on public.fix_events (project_id);
      create index idx_fix_events_project on public.fix_events (project_id, created_at desc);

      insert into public.fix_events (fix_attempt_id, project_id, kind, label, at, created_at)
      select '${B}', '${P}', 'commit', 'hist',
             timestamptz '2027-01-01' + (g || ' seconds')::interval,
             timestamptz '2027-01-01' + (g || ' seconds')::interval
      from generate_series(1, 20000) g;

      insert into public.fix_events (fix_attempt_id, project_id, kind, label, detail, at, created_at) values
        ('${A}', '${P}', 'commit', 'stored-later', 'old event', '2026-01-01T00:00:00Z', '2026-12-04T00:00:00Z'),
        ('${A}', '${P}', 'commit', 'newest-event', 'newest event', '2026-06-01T00:00:00Z', '2026-01-02T00:00:00Z'),
        ('${A}', '${P}', 'ci_started', 'mid', null, '2026-03-01T00:00:00Z', '2026-03-01T00:00:00Z'),
        ('${A}', '${Q}', 'commit', 'FOREIGN', 'secret', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
      analyze public.fix_events;
    `)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('returns the newest events by event time for this project only', async () => {
    const { rows } = await db.query<{ label: string }>(
      `select label from public.repo_activity_events('${P}', array['${A}']::uuid[], 2)`,
    )
    expect(rows.map((r) => r.label)).toEqual(['newest-event', 'mid'])
    const body = JSON.stringify(rows)
    expect(body).not.toContain('FOREIGN')
    expect(body).not.toContain('secret')
    expect(body).not.toContain('hist')
    expect(body).not.toContain('stored-later')
  })

  it('does not build an index, and one attempt lookup uses idx_fix_events_attempt', async () => {
    const indexes = await db.query<{ indexname: string }>(
      `select indexname from pg_indexes where schemaname = 'public' and tablename = 'fix_events'`,
    )
    expect(indexes.rows.map((r) => r.indexname)).not.toContain('idx_fix_events_attempt_at')
    expect(MIGRATION.toLowerCase()).not.toMatch(/create\s+index/)

    const def = (await db.query<{ def: string }>(
      `select pg_get_functiondef('public.repo_activity_events(uuid,uuid[],integer)'::regprocedure) as def`,
    )).rows[0].def.toLowerCase()
    expect(def).toContain('fe.project_id = p_project_id')
    expect(def).toContain('fe.fix_attempt_id = c.id')
    expect(def).toContain('order by fe.at desc, fe.id desc')
    expect(def.match(/\blimit\s+1\b/g)?.length).toBeGreaterThanOrEqual(2)
    expect(def).not.toMatch(/limit\s+least\s*\(/)
    expect(def).not.toContain('created_at')

    // The shape the function runs for one attempt: backward scan of
    // (fix_attempt_id, at), stopping at the first row of this project.
    const explained = await db.query<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>(
      `explain (analyze, format json)
       select fe.id
       from public.fix_events fe
       where fe.fix_attempt_id = '${A}'
         and fe.project_id = '${P}'
       order by fe.at desc, fe.id desc
       limit 1`,
    )
    const plan = explained.rows[0]['QUERY PLAN'][0].Plan
    const scans: PlanNode[] = []
    const indexNames: string[] = []
    walk(plan, (node) => {
      if (node['Relation Name'] === 'fix_events') scans.push(node)
      if (node['Index Name']) indexNames.push(node['Index Name'])
    })
    expect(indexNames).toEqual(['idx_fix_events_attempt'])
    const read = scans.reduce((sum, node) => sum + Number(node['Actual Rows'] ?? 0), 0)
    expect(read).toBeLessThan(5)
    const counted = await db.query<{ n: number }>(`select count(*)::int as n from public.fix_events`)
    expect(counted.rows[0].n).toBeGreaterThan(20000)
  })

  it('returns the newest 2000 rows for 200 attempts within the statement timeout', async () => {
    await db.exec(`
      insert into public.fix_events (fix_attempt_id, project_id, kind, label, at)
      select
        ('4000000a-0000-4000-8000-' || lpad(a::text, 12, '0'))::uuid,
        '${P}',
        'commit',
        'a' || a || '-e' || e,
        timestamptz '2026-06-01' - ((e * 200 + a) || ' seconds')::interval
      from generate_series(0, 199) a
      cross join generate_series(0, 99) e;

      insert into public.fix_events (fix_attempt_id, project_id, kind, label, detail, at)
      values (
        '4000000a-0000-4000-8000-000000000000',
        '${Q}',
        'commit',
        'FOREIGN',
        'secret',
        '2027-06-01T00:00:00Z'
      );
      analyze public.fix_events;
    `)
    await db.exec(`set statement_timeout = '8s'`)
    try {
      const { rows } = await db.query<{ label: string }>(`
        select label from public.repo_activity_events(
          '${P}',
          array(
            select ('4000000a-0000-4000-8000-' || lpad(a::text, 12, '0'))::uuid
            from generate_series(0, 199) a
          ),
          2000
        )
      `)
      expect(rows).toHaveLength(2000)
      expect(rows[0].label).toBe('a0-e0')
      expect(rows[1999].label).toBe('a199-e9')
      expect(rows.some((r) => r.label === 'hist' || r.label === 'FOREIGN' || /-e(?:[1-9][0-9])$/.test(r.label))).toBe(false)
    } finally {
      await db.exec(`set statement_timeout = 0`)
    }
  }, 30_000)

  it('is executable by the service role only', async () => {
    const fn = 'public.repo_activity_events(uuid, uuid[], integer)'
    const priv = async (role: string) =>
      (await db.query<{ ok: boolean }>(`select has_function_privilege($1, $2, 'execute') as ok`, [role, fn])).rows[0].ok
    expect(await priv('anon')).toBe(false)
    expect(await priv('authenticated')).toBe(false)
    expect(await priv('public')).toBe(false)
    expect(await priv('service_role')).toBe(true)
  })
})
