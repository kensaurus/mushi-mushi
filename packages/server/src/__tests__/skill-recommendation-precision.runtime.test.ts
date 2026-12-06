/**
 * FILE: packages/server/src/__tests__/skill-recommendation-precision.runtime.test.ts
 * PURPOSE: Migration 20261208150000 on a real Postgres (PGlite). A recommendation counts as
 *          used when a skill pipeline run on the report, or a skill run of that skill whose
 *          current or past round is the report, started at or after the recommendation. Only
 *          vector-path decisions count; keyword-era rows (no meta) and "none" decisions don't.
 *          Read-only and service role only. Made-up ids.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261208150000_skill_recommendation_meta.sql'), 'utf8')

const P1 = '00000000-0000-0000-0000-0000000000d1'
const P2 = '00000000-0000-0000-0000-0000000000d2'
const R_PIPE = '00000000-0000-0000-0000-0000000000a1' // recommended a + b; pipeline started with a
const R_RUN_HISTORY = '00000000-0000-0000-0000-0000000000a2' // recommended a; a skill run's past round
const R_UNUSED = '00000000-0000-0000-0000-0000000000a3' // recommended b; nothing used
const R_LEGACY = '00000000-0000-0000-0000-0000000000a4' // keyword default, no meta
const R_NONE = '00000000-0000-0000-0000-0000000000a5' // decided: nothing
const R_SELF = '00000000-0000-0000-0000-0000000000a6' // a skill run's own round report, recommended back
const R_OTHER_PROJECT = '00000000-0000-0000-0000-0000000000a7'

const AT = '2026-12-08T10:00:00Z'

function meta(path: string, slugs: Array<[string, number]>, decidedAt = AT): string {
  return JSON.stringify({
    version: 1,
    path,
    reason: path === 'vector' ? 'cleared' : 'below_floor',
    model: 'text-embedding-3-small',
    floor: 0.42,
    margin: 0.02,
    top_similarity: slugs[0]?.[1] ?? null,
    second_similarity: slugs[1]?.[1] ?? null,
    picked: path === 'vector' ? slugs.length : 0,
    candidates: slugs.map(([slug, similarity]) => ({ slug, similarity })),
    decided_at: decidedAt,
  })
}

function recs(slugs: string[]): string {
  return JSON.stringify(slugs.map((slug) => ({ slug, title: slug, rationale: 'x' })))
}

let db: PGlite

describe('migration 20261208150000_skill_recommendation_meta on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.reports (id uuid primary key, project_id uuid not null, created_at timestamptz not null default now(), recommended_skills jsonb);
      create table public.skill_runs (id uuid primary key default gen_random_uuid(), project_id uuid not null, skill_slug text not null,
        current_report_id uuid, history jsonb not null default '[]'::jsonb, created_at timestamptz not null default now());
      create table public.skill_pipeline_runs (id uuid primary key default gen_random_uuid(), project_id uuid not null, report_id uuid,
        root_skill_slug text not null, created_at timestamptz not null default now());
    `)
    await db.exec(MIGRATION)
    const ins = (id: string, project: string, skills: string, m: string | null) =>
      db.query('insert into public.reports (id, project_id, recommended_skills, recommended_skills_meta) values ($1, $2, $3::jsonb, $4::jsonb)', [id, project, skills, m])
    await ins(R_PIPE, P1, recs(['a-skill', 'b-skill']), meta('vector', [['a-skill', 0.47], ['b-skill', 0.465], ['c-skill', 0.41]]))
    await ins(R_RUN_HISTORY, P1, recs(['a-skill']), meta('vector', [['a-skill', 0.46], ['b-skill', 0.43]]))
    await ins(R_UNUSED, P1, recs(['b-skill']), meta('vector', [['b-skill', 0.45], ['a-skill', 0.42]]))
    await ins(R_LEGACY, P1, recs(['debug-error']), null)
    await ins(R_NONE, P1, '[]', meta('none', [['a-skill', 0.4], ['b-skill', 0.39]]))
    await ins(R_SELF, P1, recs(['b-skill']), meta('vector', [['b-skill', 0.47], ['a-skill', 0.43]]))
    await ins(R_OTHER_PROJECT, P2, recs(['a-skill']), meta('vector', [['a-skill', 0.48], ['b-skill', 0.44]]))
    await db.exec(`
      insert into public.skill_pipeline_runs (project_id, report_id, root_skill_slug, created_at) values
        ('${P1}', '${R_PIPE}', 'a-skill', '2026-12-08T11:00:00Z'),
        ('${P1}', '${R_UNUSED}', 'a-skill', '2026-12-08T11:00:00Z');   -- a skill that was not recommended
      insert into public.skill_runs (project_id, skill_slug, current_report_id, history, created_at) values
        ('${P1}', 'a-skill', null, '[{"round":1,"reportId":"${R_RUN_HISTORY}","outcome":"merged"}]', '2026-12-08T12:00:00Z'),
        ('${P1}', 'b-skill', '${R_SELF}', '[]', '2026-12-08T09:00:00Z');  -- started before its round was recommended
    `)
  })
  afterAll(async () => {
    await db.close()
  })

  it('adds a nullable jsonb meta column to reports', async () => {
    const r = await db.query<{ data_type: string; is_nullable: string }>(
      `select data_type, is_nullable from information_schema.columns where table_name = 'reports' and column_name = 'recommended_skills_meta'`,
    )
    expect(r.rows).toEqual([{ data_type: 'jsonb', is_nullable: 'YES' }])
  })

  it('one outcome row per vector-path recommendation, with rank and the recorded similarity', async () => {
    const r = await db.query<{ report_id: string; skill_slug: string; rank: number; similarity: number; used_by_pipeline: boolean; used_by_skill_run: boolean }>(
      `select report_id, skill_slug, rank, similarity, used_by_pipeline, used_by_skill_run from public.skill_recommendation_outcomes where project_id = $1 order by report_id, rank`,
      [P1],
    )
    expect(r.rows).toEqual([
      { report_id: R_PIPE, skill_slug: 'a-skill', rank: 1, similarity: 0.47, used_by_pipeline: true, used_by_skill_run: false },
      { report_id: R_PIPE, skill_slug: 'b-skill', rank: 2, similarity: 0.465, used_by_pipeline: false, used_by_skill_run: false },
      { report_id: R_RUN_HISTORY, skill_slug: 'a-skill', rank: 1, similarity: 0.46, used_by_pipeline: false, used_by_skill_run: true },
      { report_id: R_UNUSED, skill_slug: 'b-skill', rank: 1, similarity: 0.45, used_by_pipeline: false, used_by_skill_run: false },
      { report_id: R_SELF, skill_slug: 'b-skill', rank: 1, similarity: 0.47, used_by_pipeline: false, used_by_skill_run: false },
    ])
  })

  it('recommended N, used M per skill, for one project', async () => {
    const r = await db.query(`select * from public.skill_recommendation_precision($1, '2026-12-01')`, [P1])
    expect(r.rows).toEqual([
      { skill_slug: 'b-skill', recommended: 3, used: 0, used_by_skill_run: 0, used_by_pipeline: 0, last_recommended_at: new Date(AT) },
      { skill_slug: 'a-skill', recommended: 2, used: 2, used_by_skill_run: 1, used_by_pipeline: 1, last_recommended_at: new Date(AT) },
    ])
  })

  it('all projects when none is given, and nothing before the window', async () => {
    const all = await db.query<{ skill_slug: string; recommended: number }>(`select skill_slug, recommended from public.skill_recommendation_precision(null, '2026-12-01') order by skill_slug`)
    expect(all.rows).toEqual([{ skill_slug: 'a-skill', recommended: 3 }, { skill_slug: 'b-skill', recommended: 3 }])
    const later = await db.query(`select * from public.skill_recommendation_precision(null, '2026-12-09')`)
    expect(later.rows).toEqual([])
  })

  it('only the service role may read the numbers', async () => {
    const fn = async (role: string) =>
      (await db.query<{ ok: boolean }>(`select has_function_privilege('${role}', 'public.skill_recommendation_precision(uuid, timestamptz)', 'execute') as ok`)).rows[0]?.ok
    expect(await fn('anon')).toBe(false)
    expect(await fn('authenticated')).toBe(false)
    expect(await fn('service_role')).toBe(true)
    const view = async (role: string) =>
      (await db.query<{ ok: boolean }>(`select has_table_privilege('${role}', 'public.skill_recommendation_outcomes', 'select') as ok`)).rows[0]?.ok
    expect(await view('anon')).toBe(false)
    expect(await view('authenticated')).toBe(false)
  })

  it('applies twice without error', async () => {
    await db.exec(MIGRATION)
  })
})
