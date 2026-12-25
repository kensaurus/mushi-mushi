/**
 * Owner's live walk 2026-12-09 (F4): "CI passed" showed for a PR that conflicted with its base and
 * nothing said so. ci-sync now keeps GitHub's mergeable_state and the base for an open PR
 * (prConflictColumns), in its own write apart from the CI columns (migration 20261215130100).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { prConflictColumns } from '../../supabase/functions/_shared/fix-loop-status.ts'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const NAME = '20261215130100_fix_attempts_pr_mergeable_state.sql'

describe('prConflictColumns', () => {
  it('keeps the state and base of an open or draft PR', () => {
    expect(prConflictColumns('open', { mergeableState: 'dirty', baseRef: 'main' })).toEqual({ pr_mergeable_state: 'dirty', pr_base_ref: 'main' })
    expect(prConflictColumns('draft', { mergeableState: 'CLEAN', baseRef: null })).toEqual({ pr_mergeable_state: 'clean', pr_base_ref: null })
  })

  it("writes nothing while GitHub is still computing it, or once the PR ended", () => {
    expect(prConflictColumns('open', { mergeableState: 'unknown', baseRef: 'main' })).toBeNull()
    expect(prConflictColumns('open', { mergeableState: null, baseRef: 'main' })).toBeNull()
    expect(prConflictColumns('open', {})).toBeNull()
    expect(prConflictColumns('closed', { mergeableState: 'dirty', baseRef: 'main' })).toBeNull()
    expect(prConflictColumns('merged', { mergeableState: 'dirty', baseRef: 'main' })).toBeNull()
  })

  it('ci-sync writes it apart from the CI columns, and the migration is additive with a byte-identical helm copy', () => {
    const src = readFileSync(resolve(FUNCTIONS, '_shared/ci-attempt-sync.ts'), 'utf8')
    expect(src).toMatch(/const conflict = prConflictColumns\(state, pr\)/)
    expect(src).not.toMatch(/check_run_conclusion: snapshot\.conclusion,[^}]*pr_mergeable_state/)
    const sql = readFileSync(resolve(FUNCTIONS, '../migrations', NAME), 'utf8')
    expect(sql).toMatch(/add column if not exists pr_mergeable_state text/)
    expect(sql).toMatch(/add column if not exists pr_base_ref text/)
    expect(sql).not.toMatch(/\bdrop\b(?! column if exists)/i)
    expect(readFileSync(resolve(__dirname, '../../../../deploy/helm/migrations', NAME), 'utf8')).toBe(sql)
  })
})
