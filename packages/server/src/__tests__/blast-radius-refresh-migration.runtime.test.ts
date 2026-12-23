/**
 * Runs migration 20261223120300_blast_radius_refresh on real Postgres (PGlite), twice, on the
 * view and functions the earlier migrations made: get_blast_radius answers with data at once,
 * a link added later is there after the next run of the job, and one daily job is scheduled.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const sql = (name: string) => readFileSync(resolve(__dirname, '../../supabase/migrations', name), 'utf8')
/** One statement of an earlier migration, from its first words to the first line that ends it. */
const part = (file: string, from: string, to: string): string => {
  const text = sql(file)
  const start = text.indexOf(from)
  const end = text.indexOf(to, start)
  if (start < 0 || end < 0) throw new Error(`${file} has no "${from}"`)
  return text.slice(start, end + to.length)
}
const GRAPH = '20260416300000_phase2_knowledge_graph.sql'
const MIGRATION = sql('20261223120300_blast_radius_refresh.sql')
const id = (n: number) => `1000000a-0000-4000-8000-00000000000${n}`
let db: PGlite

const affected = async (node: string) =>
  (await db.query<{ label: string; min_depth: number }>(`select label, min_depth from get_blast_radius('${node}') order by min_depth, label`)).rows

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(`
    create schema cron;
    create table cron.job (jobid serial primary key, jobname text unique, schedule text, command text);
    create function cron.schedule(a text, b text, c text) returns int language sql as $$
      insert into cron.job (jobname, schedule, command) values (a, b, c)
      on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid $$;
    insert into cron.job (jobname) values ('someone-elses-job');
    create table graph_nodes (id uuid primary key, node_type text, label text);
    create table graph_edges (source_node_id uuid, target_node_id uuid, edge_type text);
    insert into graph_nodes values ('${id(1)}', 'report_group', 'group'), ('${id(2)}', 'component', 'checkout'), ('${id(3)}', 'page', '/pay'), ('${id(4)}', 'page', '/other');
  `)
  await db.exec(part(GRAPH, 'create materialized view if not exists blast_radius_cache', 'group by source_node_id, target_node_id;'))
  await db.exec(part(GRAPH, 'create unique index if not exists idx_blast_radius_pair', ';'))
  await db.exec(part('20260416700000_schema_hardening.sql', 'create or replace function get_blast_radius', '$$;'))
  await db.exec(part('20260418000200_blast_radius_mv_refresh.sql', 'CREATE OR REPLACE FUNCTION refresh_blast_radius_cache_safe', '\n$$;'))
  // The links arrive after the view was made, as they do in a running app.
  await db.exec(`insert into graph_edges values ('${id(1)}', '${id(2)}', 'affects'), ('${id(2)}', '${id(3)}', 'affects'), ('${id(1)}', '${id(4)}', 'calls')`)
}, 60_000)
afterAll(async () => {
  await db.close()
})

describe('migration 20261223120300_blast_radius_refresh on Postgres', () => {
  it('fills an empty cache, so get_blast_radius answers with the direct and the indirect link', async () => {
    expect(await affected(id(1))).toEqual([])
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    expect(await affected(id(1))).toEqual([{ label: 'checkout', min_depth: 1 }, { label: '/pay', min_depth: 2 }])
  })

  it('schedules one daily job and leaves the others', async () => {
    const jobs = (await db.query<{ jobname: string; schedule: string | null }>('select jobname, schedule from cron.job order by jobname')).rows
    expect(jobs).toEqual([{ jobname: 'refresh_blast_radius_cache', schedule: '43 4 * * *' }, { jobname: 'someone-elses-job', schedule: null }])
  })

  it('shows a new link after the job ran, not before', async () => {
    await db.exec(`insert into graph_edges values ('${id(3)}', '${id(4)}', 'related_to')`)
    expect((await affected(id(1))).map((r) => r.label)).not.toContain('/other')
    const job = (await db.query<{ command: string }>(`select command from cron.job where jobname = 'refresh_blast_radius_cache'`)).rows[0]!
    await db.exec(job.command)
    expect(await affected(id(1))).toContainEqual({ label: '/other', min_depth: 3 })
  })
})
