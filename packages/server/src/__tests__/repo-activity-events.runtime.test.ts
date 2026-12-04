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
      create index idx_fix_events_attempt_at on public.fix_events (fix_attempt_id, at desc);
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

  it('reads the selected attempt, not the rest of the project', async () => {
    const def = (await db.query<{ def: string }>(
      `select pg_get_functiondef('public.repo_activity_events(uuid,uuid[],integer)'::regprocedure) as def`,
    )).rows[0].def
    expect(def).toContain('fe.project_id = p_project_id')
    expect(def).toContain('fe.fix_attempt_id = attempt.id')
    expect(def).toContain('order by fe.at desc')
    expect(def.toLowerCase()).not.toContain('created_at')
    // A SQL function with a search_path setting is a black-box Function Scan.
    // Explain its body, which is the statement it runs.
    const quoted = /as\s+(\$[A-Za-z0-9_]*\$)([\s\S]*)\1/i.exec(def)
    expect(quoted).not.toBeNull()
    const body = quoted![2]
      .replaceAll('p_attempt_ids', `array['${A}']::uuid[]`)
      .replaceAll('p_project_id', `'${P}'::uuid`)
      .replaceAll('p_limit', '2')
    const explained = await db.query<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>(
      `explain (analyze, format json) ${body}`,
    )
    const plan = explained.rows[0]['QUERY PLAN'][0].Plan
    const scans: PlanNode[] = []
    const indexes: string[] = []
    walk(plan, (node) => {
      if (node['Relation Name'] === 'fix_events') scans.push(node)
      if (node['Index Name']) indexes.push(node['Index Name'])
    })
    expect(indexes.some((name) => name.includes('idx_fix_events_attempt'))).toBe(true)
    const read = scans.reduce((sum, node) => sum + Number(node['Actual Rows'] ?? 0), 0)
    expect(read).toBeLessThan(20)
    const counted = await db.query<{ n: number }>(`select count(*)::int as n from public.fix_events`)
    expect(counted.rows[0].n).toBeGreaterThan(20000)
  })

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
