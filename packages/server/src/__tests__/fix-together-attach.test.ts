/**
 * A combined fix (ADR 0111) on a local worker and when its pull request opens:
 * the lead's registration gives each other claimed report its own attempt,
 * and the opened PR moves each of those reports to Fixing with its link.
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

import { attachCombinedAttempts, moveCombinedReportsToFixing } from '../../supabase/functions/_shared/fix-together-fanout.ts'

const P = 'p1'
const PR = 'https://github.com/o/r/pull/12'

describe('attachCombinedAttempts', () => {
  it("gives each child claim's report an attempt under the lead", async () => {
    const db = makeFakeDb(
      {
        work_claims: [
          { id: 'c1', report_id: 'r1', status: 'active', combined_into: null },
          { id: 'c2', report_id: 'r2', status: 'active', combined_into: 'c1' },
          { id: 'c3', report_id: 'r3', status: 'active', combined_into: 'c1' },
          { id: 'c4', report_id: 'r4', status: 'done', combined_into: 'c1' },
        ],
        fix_attempts: [{ id: 'fa1', report_id: 'r1', project_id: P, status: 'pending' }],
      },
      { autoId: true },
    )
    const ids = await attachCombinedAttempts(db as never, { attemptId: 'fa1', reportId: 'r1', projectId: P, agent: 'mcp' })
    expect(ids).toEqual(['r2', 'r3'])
    expect(db.table('fix_attempts').filter((a) => a.combined_into === 'fa1').map((a) => [a.report_id, a.agent, a.status])).toEqual([
      ['r2', 'mcp', 'pending'],
      ['r3', 'mcp', 'pending'],
    ])
  })

  it('adds nothing for a single report claim', async () => {
    const db = makeFakeDb({ work_claims: [{ id: 'c1', report_id: 'r1', status: 'active', combined_into: null }], fix_attempts: [] }, { autoId: true })
    expect(await attachCombinedAttempts(db as never, { attemptId: 'fa1', reportId: 'r1', projectId: P, agent: 'mcp' })).toEqual([])
    expect(db.table('fix_attempts')).toHaveLength(0)
  })
})

describe('moveCombinedReportsToFixing', () => {
  it('moves each open report to Fixing with the PR and tells its reporter; a closed one stays closed', async () => {
    const db = makeFakeDb({
      fix_attempts: [
        { id: 'fa1', report_id: 'r1', project_id: P, status: 'completed', combined_into: null },
        { id: 'fa2', report_id: 'r2', project_id: P, status: 'completed', combined_into: 'fa1' },
        { id: 'fa3', report_id: 'r3', project_id: P, status: 'completed', combined_into: 'fa1' },
        { id: 'fa4', report_id: 'r4', project_id: P, status: 'cancelled', combined_into: 'fa1' },
      ],
      reports: [
        { id: 'r2', project_id: P, status: 'classified', reporter_token_hash: 'rk1_x' },
        { id: 'r3', project_id: P, status: 'dismissed', reporter_token_hash: 'rk1_y' },
        { id: 'r4', project_id: P, status: 'classified' },
      ],
    })
    const notify = vi.fn(async () => undefined)
    const res = await moveCombinedReportsToFixing(db as never, 'fa1', { url: PR, branch: 'mushi/fix-12' }, notify)
    expect(res).toEqual({ done: ['r2', 'r3'], failed: [] })
    const byId = (id: string) => db.table('reports').find((r) => r.id === id)!
    expect([byId('r2').status, byId('r2').fix_pr_url, byId('r2').fix_branch]).toEqual(['fixing', PR, 'mushi/fix-12'])
    expect(byId('r3').status).toBe('dismissed')
    // A cancelled child (its report closed meanwhile) is left out.
    expect(byId('r4').status).toBe('classified')
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ reportId: 'r2', previousStatus: 'classified', newStatus: 'fixing' }))
  })
})
