/**
 * Runs migration 20261208140000 (F-J1) on PGlite: judge evaluations of reports
 * with no Stage 2 output MOVE to classification_evaluations_archive (never
 * deleted), a trigger refuses new ones, and so the "N disagreements" badge,
 * which counts classification_evaluations rows with classification_agreed =
 * false (api/routes/judge.ts, dashboard.ts), counts only evaluations of
 * reports Stage 2 diagnosed.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const fnRoot = resolve(__dirname, '../../supabase/functions')
const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261208140000_classification_evaluations_archive_no_stage2.sql'), 'utf8')
const P = '10000000-0000-4000-8000-000000000001'
const r = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const e = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`

let db: PGlite
/** The badge's query (judge.ts: classification_evaluations, project, classification_agreed = false). */
const badge = async () => (await db.query<{ n: number }>(`select count(*)::int n from public.classification_evaluations where project_id = '${P}' and classification_agreed = false`)).rows[0]!.n
const count = async (t: string) => (await db.query<{ n: number }>(`select count(*)::int n from public.${t}`)).rows[0]!.n

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated;
    create table public.projects (id uuid primary key);
    create table public.reports (id uuid primary key, project_id uuid references public.projects(id), stage1_classification jsonb, stage2_analysis jsonb);
    create table public.classification_evaluations (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references public.projects(id) on delete cascade,
      report_id uuid not null references public.reports(id) on delete cascade,
      judge_model text not null, judge_score float not null, accuracy_score float, severity_score float,
      component_score float, repro_score float, judge_reasoning text, classification_agreed boolean,
      suggested_correction jsonb, prompt_version text, created_at timestamptz not null default now(),
      updated_at timestamptz default now(), judge_fallback_used boolean default false, langfuse_trace_id text, disagreement_reason text
    );
    insert into public.projects values ('${P}');
    -- reports 1-3: Stage 2 ran; 4-7: a Stage 1 label only.
    insert into public.reports values
      ('${r(1)}', '${P}', '{"category":"bug"}', '{"component":"Cart"}'),
      ('${r(2)}', '${P}', '{"category":"bug"}', '{"component":"Login"}'),
      ('${r(3)}', '${P}', '{"category":"bug"}', '{"component":"Search"}'),
      ('${r(4)}', '${P}', '{"category":"bug"}', null),
      ('${r(5)}', '${P}', '{"category":"bug"}', null),
      ('${r(6)}', '${P}', '{"category":"bug"}', null),
      ('${r(7)}', '${P}', null, null);
    insert into public.classification_evaluations (id, project_id, report_id, judge_model, judge_score, repro_score, classification_agreed, disagreement_reason) values
      ('${e(1)}', '${P}', '${r(1)}', 'judge', 0.8, 0.7, true, null),
      ('${e(2)}', '${P}', '${r(2)}', 'judge', 0.4, 0.3, false, 'wrong_severity'),
      ('${e(3)}', '${P}', '${r(3)}', 'judge', 0.9, 0.8, true, null),
      ('${e(4)}', '${P}', '${r(4)}', 'judge', 0.5, 0.0, false, 'vague_repro'),
      ('${e(5)}', '${P}', '${r(5)}', 'judge', 0.5, 0.0, false, 'missing_component'),
      ('${e(6)}', '${P}', '${r(6)}', 'judge', 0.6, 0.0, true, null),
      ('${e(7)}', '${P}', '${r(7)}', 'judge', 0.5, 0.0, false, 'vague_repro');
  `)
})
afterAll(async () => db.close())

describe('migration 20261208140000', () => {
  it('before: the badge counts 4 disagreements, 3 of them on reports Stage 2 never diagnosed', async () => {
    expect(await badge()).toBe(4)
  })

  it('moves (never deletes) the 4 evaluations with no Stage 2 output, with the reason and every column', async () => {
    await db.exec(MIGRATION)
    expect(await count('classification_evaluations')).toBe(3)
    expect(await count('classification_evaluations_archive')).toBe(4)
    const moved = await db.query<{ id: string; archived_reason: string; disagreement_reason: string | null; judge_score: number; archived_at: string | null }>(
      `select id, archived_reason, disagreement_reason, judge_score, archived_at from public.classification_evaluations_archive order by id`,
    )
    expect(moved.rows.map((x) => x.id)).toEqual([e(4), e(5), e(6), e(7)])
    for (const row of moved.rows) {
      expect(row.archived_reason).toBe('no_stage2_at_judge_time')
      expect(row.archived_at).not.toBeNull()
    }
    expect(moved.rows[1]).toMatchObject({ disagreement_reason: 'missing_component', judge_score: 0.5 })
  })

  it('after: the badge counts only the disagreement on a report Stage 2 diagnosed', async () => {
    expect(await badge()).toBe(1)
  })

  it('is idempotent: a second run moves nothing and copies nothing twice', async () => {
    await db.exec(MIGRATION)
    expect([await count('classification_evaluations'), await count('classification_evaluations_archive')]).toEqual([3, 4])
  })

  it('the old shape cannot come back: an evaluation of a report with no Stage 2 output is refused', async () => {
    await expect(db.exec(`insert into public.classification_evaluations (project_id, report_id, judge_model, judge_score, classification_agreed) values ('${P}', '${r(4)}', 'judge', 0.1, false)`)).rejects.toThrow(/no Stage 2 output/)
    await db.exec(`insert into public.classification_evaluations (project_id, report_id, judge_model, judge_score, classification_agreed) values ('${P}', '${r(1)}', 'judge', 0.3, false)`)
    expect(await badge()).toBe(2)
  })

  it('does nothing on a database without these tables', async () => {
    const empty = new PGlite()
    await empty.exec('create role anon; create role authenticated;')
    await expect(empty.exec(MIGRATION)).resolves.toBeDefined()
    await empty.close()
  })
})

describe('the disagreements badge reads the guarded table', () => {
  it('judge.ts and dashboard.ts count classification_agreed = false on classification_evaluations, never the archive', () => {
    // Since release 7.2 both count through one reader (_shared/judge-review.ts).
    const reader = readFileSync(resolve(fnRoot, '_shared/judge-review.ts'), 'utf8')
    expect(reader).toMatch(/from\('classification_evaluations'\)[\s\S]{0,300}\.eq\('classification_agreed', false\)/)
    expect(reader).not.toContain('classification_evaluations_archive')
    for (const file of ['api/routes/judge.ts', 'api/routes/dashboard.ts']) {
      const src = readFileSync(resolve(fnRoot, file), 'utf8')
      expect(src, file).toContain('readSubstantiveDisagreements(')
      expect(src, file).not.toContain('classification_evaluations_archive')
    }
  })
})
