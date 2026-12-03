/**
 * Bounty triage points never depend on model output (EU AI Act Annex III
 * point 4; terms §15 "No AI decides your points").
 *
 * - awardTriagedPoints gives the same award whatever the model said about a
 *   report: category, severity, confidence, or which stage finished it.
 * - Every classified path calls it: Stage 1 final (high confidence, the
 *   heuristic, a deferred signal), Stage 2, and the dedup clone. Before, only
 *   Stage 2 awarded, so a report Stage 1 was confident about earned nothing.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const awardPointsForEndUser = vi.fn(async () => ({ pointsAwarded: 50, totalPoints: 50, tierChanged: false }))
vi.mock('../../supabase/functions/_shared/reputation.ts', () => ({
  awardPointsForEndUser: (...args: unknown[]) => awardPointsForEndUser(...(args as [])),
}))
vi.mock('../../supabase/functions/_shared/project-org.ts', () => ({
  projectOrgRow: async () => ({ data: { organization_id: 'org-1' }, error: null }),
}))

import { awardTriagedPoints } from '../../supabase/functions/_shared/triage-points.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const EU = '2000000a-0000-4000-8000-000000000000'

// Two reports by the same tester that the model saw very differently.
const CONFIDENT = {
  id: 'r-confident', project_id: P, end_user_id: EU, reporter_token_hash: 'h', status: 'classified',
  category: 'bug', severity: 'critical', confidence: 0.97, stage1_model: 'm1', stage2_model: null,
}
const UNSURE = {
  id: 'r-unsure', project_id: P, end_user_id: EU, reporter_token_hash: 'h', status: 'classified',
  category: 'other', severity: 'low', confidence: 0.31, stage1_model: 'm1', stage2_model: 'm2',
}

let db: FakeDb
beforeEach(() => {
  awardPointsForEndUser.mockClear()
  db = makeFakeDb({ reports: [{ ...CONFIDENT }, { ...UNSURE }], end_user_activity: [] })
})

/** The award call with the report id taken out, so two reports compare equal. */
const awardArgs = (i: number) => {
  const { reportId: _r, metadata, ...rest } = (awardPointsForEndUser.mock.calls[i] as unknown as [unknown, Record<string, unknown>])[1]
  const { report_id: _m, ...meta } = metadata as Record<string, unknown>
  return { ...rest, metadata: meta }
}

describe('awardTriagedPoints', () => {
  it('awards the same points whatever the model concluded', async () => {
    expect(await awardTriagedPoints(db as never, 'r-confident')).toBe('awarded')
    expect(await awardTriagedPoints(db as never, 'r-unsure')).toBe('awarded')
    expect(awardPointsForEndUser).toHaveBeenCalledTimes(2)
    expect(awardArgs(0)).toEqual(awardArgs(1))
    expect(awardArgs(0)).toMatchObject({ action: 'report.triaged', endUserId: EU, organizationId: 'org-1', projectId: P })
    // Nothing the model produced is passed on in the award (the first
    // argument is the database handle, which holds the report row itself).
    const sent = JSON.stringify(awardPointsForEndUser.mock.calls.map((call) => (call as unknown[])[1]))
    for (const modelOutput of ['critical', 'low', '0.97', '0.31', '"bug"', '"other"']) expect(sent).not.toContain(modelOutput)
  })

  it('awards once per report, never for a dismissed report or one with no linked tester', async () => {
    db.tables.end_user_activity.push({ end_user_id: EU, action: 'report.triaged', metadata: { report_id: 'r-confident' } })
    expect(await awardTriagedPoints(db as never, 'r-confident')).toBe('already_awarded')

    db.tables.reports[1]!.status = 'dismissed'
    expect(await awardTriagedPoints(db as never, 'r-unsure')).toBe('dismissed')

    db.tables.reports.push({ ...CONFIDENT, id: 'r-anon', end_user_id: null })
    expect(await awardTriagedPoints(db as never, 'r-anon')).toBe('no_end_user')
    expect(await awardTriagedPoints(db as never, 'r-missing')).toBe('no_report')
    expect(awardPointsForEndUser).not.toHaveBeenCalled()
  })
})

describe('every classified path awards the triage points', () => {
  const fn = (p: string) => readFileSync(fileURLToPath(new URL(`../../supabase/functions/${p}`, import.meta.url)), 'utf8')

  it('Stage 1 final awards before it returns, so a confident report is not paid less', () => {
    const src = fn('fast-filter/index.ts')
    const ret = src.indexOf("stage: 'stage1_final'")
    const terminalBranch = src.slice(src.lastIndexOf("status: 'classified'", ret), ret)
    expect(terminalBranch).toContain('awardTriagedPoints(db, reportId)')
  })

  it('Stage 2 and the dedup clone award through the same helper, with no model output', () => {
    const src = fn('classify-report/index.ts')
    const calls = src.match(/awardTriagedPoints\(([^)]*)\)/g) ?? []
    expect(calls).toEqual(['awardTriagedPoints(db, reportId)', 'awardTriagedPoints(db, reportId)'])
    const clone = src.slice(src.indexOf('Dedup short-circuit'), src.indexOf('deduped: true'))
    expect(clone).toContain('awardTriagedPoints(db, reportId)')
    // No second award path that could read the classification.
    expect(src).not.toContain('awardPointsForEndUser')
    expect(fn('fast-filter/index.ts')).not.toContain('awardPointsForEndUser')
  })
})
