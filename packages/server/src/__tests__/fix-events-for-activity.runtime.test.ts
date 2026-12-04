/**
 * fix_events_for_activity (20261204500000) on a project large enough that the
 * old activity read filters out the rows that are not in the attempt list.
 * The function returns the same rows as ORDER BY at DESC LIMIT, which is a
 * different set from ORDER BY created_at. Each attempt's index range stops
 * at the cap.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { auto_explain } from '@electric-sql/pglite/contrib/auto_explain'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(
  resolve(__dirname, '../../supabase/migrations/20261204500000_fix_events_for_activity.sql'),
  'utf8',
)

const PROJECT = '20000000-0000-4000-8000-000000000001'
const OTHER = '20000000-0000-4000-8000-000000000002'
const CHATTY = '30000000-0000-4000-8000-000000000001'
const RECENT_AT = '30000000-0000-4000-8000-000000000002'
const RECENT_CREATED = '30000000-0000-4000-8000-000000000003'
const ATTEMPTS = [CHATTY, RECENT_AT, RECENT_CREATED]
const CAP = 2000

const logs: string[] = []
let db: PGlite

interface Plan {
  'Node Type': string
  'Actual Rows': number
  'Actual Loops'?: number
  'Index Name'?: string
  Plans?: Plan[]
}

function walk(plan: Plan, visit: (node: Plan) => void) {
  visit(plan)
  for (const child of plan.Plans ?? []) walk(child, visit)
}

function asPlan(cell: unknown): Plan {
  let value = cell
  if (typeof value === 'string') value = JSON.parse(value) as unknown
  if (Array.isArray(value)) value = value[0]
  if (value && typeof value === 'object' && 'Plan' in value) return (value as { Plan: Plan }).Plan
  throw new Error(`unexpected explain shape: ${JSON.stringify(cell).slice(0, 800)}`)
}

async function labels(sql: string, params: unknown[]): Promise<string[]> {
  const result = await db.query<{ label: string }>(sql, params)
  return result.rows.map((row) => row.label)
}

describe('fix_events_for_activity on a large project', () => {
  beforeAll(async () => {
    db = new PGlite({
      extensions: { auto_explain },
      onStderr: (text) => {
        logs.push(text)
        return false
      },
    })
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      create table public.fix_attempts (id uuid primary key);
      create table public.fix_events (
        id uuid primary key default gen_random_uuid(),
        fix_attempt_id uuid not null references public.fix_attempts(id),
        project_id uuid not null,
        kind text not null,
        status text,
        label text not null,
        detail text,
        at timestamptz not null,
        created_at timestamptz not null
      );
      insert into public.fix_attempts (id) values ('${CHATTY}'), ('${RECENT_AT}'), ('${RECENT_CREATED}');
      insert into public.fix_attempts (id)
      select ('10000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid
      from generate_series(1, 30) as i;

      insert into public.fix_events (fix_attempt_id, project_id, kind, label, at, created_at)
      select '${CHATTY}', '${PROJECT}', 'ci_started', 'chatty-' || g,
             timestamptz '2024-01-01' + g * interval '1 second',
             timestamptz '2024-06-01' + g * interval '1 second'
      from generate_series(1, 6000) as g;

      insert into public.fix_events (fix_attempt_id, project_id, kind, label, at, created_at)
      select '${RECENT_AT}', '${PROJECT}', 'ci_started', 'recent-at-' || g,
             timestamptz '2026-12-01' + g * interval '1 minute',
             timestamptz '2020-01-01' + g * interval '1 minute'
      from generate_series(1, 150) as g;

      insert into public.fix_events (fix_attempt_id, project_id, kind, label, at, created_at)
      select '${RECENT_CREATED}', '${PROJECT}', 'ci_started', 'recent-created-' || g,
             timestamptz '2020-06-01' + g * interval '1 minute',
             timestamptz '2026-12-01' + g * interval '1 minute'
      from generate_series(1, 150) as g;

      insert into public.fix_events (fix_attempt_id, project_id, kind, label, at, created_at)
      select '${RECENT_AT}', '${OTHER}', 'ci_started', 'other-project-' || g,
             timestamptz '2028-01-01' + g * interval '1 second',
             timestamptz '2028-01-01' + g * interval '1 second'
      from generate_series(1, 50) as g;

      insert into public.fix_events (fix_attempt_id, project_id, kind, label, at, created_at)
      select ('10000000-0000-4000-8000-' || lpad((((g - 1) / 400) + 1)::text, 12, '0'))::uuid,
             '${PROJECT}', 'ci_started', 'noise-' || g,
             timestamptz '2027-01-01' + g * interval '1 second',
             timestamptz '2027-01-01' + g * interval '1 second'
      from generate_series(1, 12000) as g;

      create index idx_fix_events_project_id on public.fix_events (project_id);
      create index fix_events_project_created_idx on public.fix_events (project_id, created_at);
      create index idx_fix_events_attempt on public.fix_events (fix_attempt_id, at);
    `)
    await db.exec(MIGRATION)
    await db.exec(`
      analyze public.fix_events;
      load 'auto_explain';
      set auto_explain.log_min_duration = 0;
      set auto_explain.log_nested_statements = on;
      set auto_explain.log_analyze = on;
      set log_min_messages = log;
    `)
  }, 90_000)

  afterAll(async () => {
    await db?.close()
  })

  it('stays security invoker and is executable by service_role only', async () => {
    const fn = await db.query<{ prosecdef: boolean }>(`
      select p.prosecdef
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'fix_events_for_activity'
    `)
    expect(fn.rows).toHaveLength(1)
    expect(fn.rows[0].prosecdef).toBe(false)
    const priv = await db.query<{ anon: boolean; authenticated: boolean; service: boolean }>(`
      select has_function_privilege('anon', 'public.fix_events_for_activity(uuid, uuid[], integer)', 'execute') as anon,
             has_function_privilege('authenticated', 'public.fix_events_for_activity(uuid, uuid[], integer)', 'execute') as authenticated,
             has_function_privilege('service_role', 'public.fix_events_for_activity(uuid, uuid[], integer)', 'execute') as service
    `)
    expect(priv.rows[0].anon).toBe(false)
    expect(priv.rows[0].authenticated).toBe(false)
    expect(priv.rows[0].service).toBe(true)
    const body = MIGRATION.slice(MIGRATION.indexOf('as $fn$'), MIGRATION.indexOf('$fn$;'))
    expect(body).toContain('order by fe.at desc')
    expect(body).toContain('order by e.at desc')
    expect(body).not.toContain('created_at')
  })

  it('returns the newest rows by event time, not by when they were stored', async () => {
    const started = performance.now()
    const got = await labels(
      `select label from public.fix_events_for_activity($1::uuid, $2::uuid[], $3::int)`,
      [PROJECT, ATTEMPTS, CAP],
    )
    expect(performance.now() - started).toBeLessThan(5_000)
    const byAt = await labels(
      `select label from public.fix_events
       where project_id = $1 and fix_attempt_id = any($2::uuid[])
       order by at desc
       limit $3`,
      [PROJECT, ATTEMPTS, CAP],
    )
    const byCreated = await labels(
      `select label from public.fix_events
       where project_id = $1 and fix_attempt_id = any($2::uuid[])
       order by created_at desc
       limit $3`,
      [PROJECT, ATTEMPTS, CAP],
    )
    expect(got).toHaveLength(CAP)
    expect(got).toEqual(byAt)
    expect(got[0]).toBe('recent-at-150')
    expect(byCreated[0]).toBe('recent-created-150')
    expect(got).not.toEqual(byCreated)
    expect(got.some((label) => label.startsWith('noise-') || label.startsWith('other-project-'))).toBe(false)
    const chatty = await db.query<{ n: number }>(
      `select count(*)::int as n from public.fix_events where fix_attempt_id = $1`,
      [CHATTY],
    )
    expect(chatty.rows[0].n).toBe(6000)
  })

  it('stops the attempt index at the cap instead of reading every event of that attempt', async () => {
    const result = await db.query<{ 'QUERY PLAN': unknown }>(
      `explain (analyze, format json)
       select fix_attempt_id, kind, status, label, detail, at
       from public.fix_events
       where fix_attempt_id = $1 and project_id = $2
       order by at desc
       limit ${CAP}`,
      [CHATTY, PROJECT],
    )
    const plan = asPlan(result.rows[0]['QUERY PLAN'])
    const seen: Plan[] = []
    walk(plan, (node) => seen.push(node))
    const scan = seen.find(
      (node) => node['Node Type'].includes('Index Scan') && (node['Index Name'] ?? '').includes('idx_fix_events_attempt'),
    )
    expect(scan?.['Index Name'], JSON.stringify(plan)).toMatch(/idx_fix_events_attempt/)
    expect(Number(scan?.['Actual Rows'])).toBe(CAP)
    expect(Math.max(...seen.map((node) => Number(node['Actual Rows'])))).toBeLessThan(6000)
  })

  it('uses the attempt index inside the function', async () => {
    logs.length = 0
    await db.query(
      `select label from public.fix_events_for_activity($1::uuid, $2::uuid[], $3::int)`,
      [PROJECT, ATTEMPTS, CAP],
    )
    const log = logs.join('\n')
    expect(log, log.slice(0, 2000)).toContain('idx_fix_events_attempt')
    expect(log).toContain('Limit')
    expect(log).not.toContain('Seq Scan')
    expect(log).not.toContain('idx_fix_events_project')
    expect(log).not.toContain('fix_events_project_created_idx')
  })

  it('the project-wide read removes the noise rows when the attempt index is absent', async () => {
    await db.exec('begin')
    try {
      await db.exec('drop index if exists idx_fix_events_attempt_at')
      await db.exec('drop index if exists idx_fix_events_attempt')
      const explained = await db.query<{ 'QUERY PLAN': string }>(
        `explain (analyze)
         select label from public.fix_events
         where project_id = $1 and fix_attempt_id = any($2::uuid[])
         order by at desc
         limit ${CAP}`,
        [PROJECT, ATTEMPTS],
      )
      const text = explained.rows.map((row) => row['QUERY PLAN']).join('\n')
      const removed = [...text.matchAll(/Rows Removed by Filter: (\d+)/g)].map((match) => Number(match[1]))
      expect(removed.length, text).toBeGreaterThan(0)
      expect(Math.max(...removed)).toBeGreaterThan(8_000)
    } finally {
      await db.exec('rollback')
    }
  })
})
