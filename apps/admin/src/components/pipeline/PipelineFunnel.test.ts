/**
 * FILE: PipelineFunnel.test.ts
 * PURPOSE: The Diagnosed box says "waiting over 3 days" only for reports no
 *          fix started on in 3 days; other stuck reports there are "stuck"
 *          (Screens check 2026-12-04: "2 waiting over 3 days" beside "oldest 37 h").
 */

import { describe, expect, it } from 'vitest'
import { diagnosedStuckParts } from './PipelineFunnel'

const group = (id: string, count: number, tone: 'stuck' | 'moving' | 'done' = 'stuck') => ({ id, count, tone }) as never

describe('diagnosedStuckParts', () => {
  it('counts only the no-fix-in-3-days group as waiting over 3 days', () => {
    expect(diagnosedStuckParts({ stuck: 2, groups: [group('waiting_pr_closed', 1), group('waiting_run_failed', 1)] })).toEqual({ waiting: 0, stuck: 2 })
    expect(diagnosedStuckParts({ stuck: 5, groups: [group('no_fix_old', 3), group('waiting_pr_closed', 2), group('no_fix', 4, 'moving')] })).toEqual({ waiting: 3, stuck: 2 })
    expect(diagnosedStuckParts({ stuck: 3, groups: [group('no_fix_old', 3)] })).toEqual({ waiting: 3, stuck: 0 })
  })
})
