/**
 * FILE: apps/admin/src/lib/fixTries.test.ts
 * PURPOSE: A try's mark says how it ended and no more: green only for what shipped, red only for a failure
 *          nobody has solved, and the page's first step is the newest of those.
 */

import { describe, expect, it } from 'vitest'
import type { FixAttempt } from '../components/fixes/types'
import { newestFailedTry, newestTries, triesByReport, tryMark } from './fixTries'

const fix = (over: Partial<FixAttempt>): FixAttempt => ({ id: 'f', report_id: 'r', agent: 'cursor_cloud', status: 'completed', started_at: '2026-12-20T10:00:00Z', ...over }) as FixAttempt

describe('how a try ended', () => {
  it.each([
    [{ status: 'completed', pr_state: 'merged' as const }, 'passed', 'Shipped'],
    [{ status: 'completed', pr_state: 'closed' as const, merged_via_pr_number: 12 }, 'passed', 'Shipped'],
    [{ status: 'completed', pr_url: 'https://github.com/o/r/pull/1', pr_state: 'open' as const }, 'waiting', 'Waits in its pull request'],
    [{ status: 'completed', pr_state: 'closed' as const }, 'cancelled', 'Closed without merging'],
    [{ status: 'failed', report_fix_state: 'failed' as const }, 'failed', 'Failed'],
    [{ status: 'failed', report_fix_state: 'resolved' as const }, 'cancelled', 'Failed, solved later'],
    [{ status: 'running' }, 'running', 'Running'],
  ])('%o', (over, status, word) => {
    expect(tryMark(fix(over))).toEqual({ status, word })
  })
})

describe('the tries', () => {
  const failed = { status: 'failed', report_fix_state: 'failed' as const }
  const list = [
    fix({ id: 'd', report_id: 'b', started_at: '2026-12-24T10:00:00Z', pr_url: 'https://github.com/o/r/pull/2' }),
    fix({ id: 'c', report_id: 'a', started_at: '2026-12-23T10:00:00Z', is_latest_attempt: true, ...failed }),
    fix({ id: 'b', report_id: 'a', started_at: '2026-12-22T10:00:00Z', is_latest_attempt: false, ...failed }),
    fix({ id: 'a', report_id: 'c', started_at: '2026-12-21T10:00:00Z', is_latest_attempt: true, ...failed }),
  ]

  it('stand oldest first, whatever order the server sends', () => {
    expect(triesByReport(list).get('a')!.map((f) => f.id)).toEqual(['b', 'c'])
    expect(newestTries(list, 3).map((f) => f.id)).toEqual(['b', 'c', 'd'])
  })

  it('the newest failed one is the last on its bug and still unsolved', () => {
    expect(newestFailedTry(list)?.id).toBe('c')
    expect(newestFailedTry([list[0]!, list[2]!])).toBeNull()
  })
})
