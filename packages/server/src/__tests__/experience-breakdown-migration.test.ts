/**
 * FILE: packages/server/src/__tests__/experience-breakdown-migration.test.ts
 * PURPOSE: The experience breakdown columns (ADR 0131) as SQL text:
 *          the CHECK lists equal EB_CODES and REPORTER_FEELINGS, fix_reviews.experience
 *          is added, the migration
 *          stays additive (no enum, no drop, no rewrite of reporter_kind), the
 *          index is built concurrently in its own file, and the Helm copies
 *          match byte for byte.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EB_CODES, REPORTER_FEELINGS } from '../../supabase/functions/_shared/experience-breakdown.ts'

const ROOT = join(__dirname, '..', '..', '..', '..')
const COLUMNS = '20261213300000_reports_experience_breakdown.sql'
const INDEX = '20261213300100_reports_experience_breakdown_index.sql'
const read = (dir: string, name: string) => readFileSync(join(ROOT, dir, name), 'utf8')
const sql = read('packages/server/supabase/migrations', COLUMNS)
const indexSql = read('packages/server/supabase/migrations', INDEX)
/** The SQL with comment lines removed, so the rollback notes do not count as statements. */
const code = (text: string) => text.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')

/** The quoted values of the `in (...)` list that follows `column` inside its CHECK. */
function checkList(text: string, constraint: string, column: string): string[] {
  const start = text.indexOf(`add constraint ${constraint}`)
  expect(start, constraint).toBeGreaterThan(-1)
  const rest = text.slice(start)
  const m = new RegExp(`${column} in \\(([^)]*)\\)`).exec(rest)
  expect(m, `${constraint} list`).not.toBeNull()
  return [...m![1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!)
}

describe('reports experience breakdown migration', () => {
  it('the code CHECKs list exactly EB_CODES', () => {
    expect(checkList(sql, 'reports_eb_primary_check', 'eb_primary')).toEqual([...EB_CODES])
    expect(checkList(sql, 'reports_eb_secondary_check', 'eb_secondary')).toEqual([...EB_CODES])
  })

  it('the feeling CHECK lists exactly REPORTER_FEELINGS', () => {
    expect(checkList(sql, 'reports_reporter_feeling_check', 'reporter_feeling')).toEqual([...REPORTER_FEELINGS])
  })

  it('a secondary code can never equal the primary', () => {
    expect(sql).toMatch(/eb_secondary is distinct from eb_primary/)
  })

  it('adds the four columns idempotently, experience defaulting to {}', () => {
    for (const col of ['eb_primary text', 'eb_secondary text', "experience jsonb not null default '{}'::jsonb", 'reporter_feeling text']) {
      expect(sql).toContain(`add column if not exists ${col}`)
    }
    for (const c of ['reports_eb_primary_check', 'reports_eb_secondary_check', 'reports_reporter_feeling_check']) {
      expect(sql).toContain(`conname = '${c}'`)
    }
  })

  it("adds fix_reviews.experience, nullable, for the review's show-only findings", () => {
    expect(code(sql)).toMatch(/alter table public\.fix_reviews\s+add column if not exists experience jsonb;/)
    expect(sql).toMatch(/--\s+alter table public\.fix_reviews drop column if exists experience;/)
  })

  it('is additive: no enum type, no drop, no backfill, reporter_kind untouched', () => {
    const body = code(sql)
    expect(body).not.toMatch(/create type/i)
    expect(body).not.toMatch(/\bdrop\b/i)
    expect(body).not.toMatch(/\bupdate\s+public\.reports\b/i)
    expect(body).not.toMatch(/reporter_kind/)
    expect(sql).toMatch(/-- ADDITIVE:/)
    expect(sql).toMatch(/-- ROLLBACK:/)
  })

  it('builds the partial index concurrently, alone in its own file', () => {
    const body = code(indexSql).trim()
    expect(body).toMatch(/^create index concurrently if not exists idx_reports_project_eb_primary\s+on public\.reports \(project_id, eb_primary, created_at desc\)\s+where eb_primary is not null;$/)
    expect(code(sql)).not.toMatch(/create index/i)
  })

  it('the Helm chart carries byte-identical copies', () => {
    expect(read('deploy/helm/migrations', COLUMNS)).toBe(sql)
    expect(read('deploy/helm/migrations', INDEX)).toBe(indexSql)
  })
})
