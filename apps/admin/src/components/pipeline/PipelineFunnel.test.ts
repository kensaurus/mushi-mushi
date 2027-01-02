/**
 * FILE: PipelineFunnel.test.ts
 * PURPOSE: The Diagnosed stop says "waiting over 3 days" only for reports no
 *          fix started on in 3 days; other stuck reports there are "stuck"
 *          (Screens check 2026-12-04: "2 waiting over 3 days" beside "oldest 37 h").
 */

import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PipelineFunnel, stageStuckWords } from './PipelineFunnel'
import { diagnosedStuckParts, needsYouCount } from '../../lib/pipelineSignals'

const group = (id: string, count: number, tone: 'stuck' | 'moving' | 'done' = 'stuck') => ({ id, count, tone }) as never

describe('diagnosedStuckParts', () => {
  it('counts only the no-fix-in-3-days group as waiting over 3 days', () => {
    expect(diagnosedStuckParts({ stuck: 2, groups: [group('waiting_pr_closed', 1), group('waiting_run_failed', 1)] })).toEqual({ waiting: 0, stuck: 2 })
    expect(diagnosedStuckParts({ stuck: 5, groups: [group('no_fix_old', 3), group('waiting_pr_closed', 2), group('no_fix', 4, 'moving')] })).toEqual({ waiting: 3, stuck: 2 })
    expect(diagnosedStuckParts({ stuck: 3, groups: [group('no_fix_old', 3)] })).toEqual({ waiting: 3, stuck: 0 })
  })
})

// Console walk r8 (2026-12-11, #4): header "Stuck 12", What's stuck 2 + 5 + 3 + 1 + 1, Home "9 stuck",
// but the boxes read "8 stuck · 1 waiting" + "2 stuck" and Merged (count 0, a held revert) sat under
// "Empty now", so the visible parts summed to 11.
it('says over which days the fixes at the last stop went live, and at no other stop', () => {
  const stop = (id: string, label: string, count: number) => ({ id, label, count, stuck: 0, oldestAt: '2026-12-01T00:00:00Z', groups: [] })
  const html = renderToStaticMarkup(createElement(PipelineFunnel, { stages: [stop('merged', 'Merged', 2), stop('deployed', 'Deployed', 1)] as never, selected: null, onSelect: () => {}, now: Date.parse('2027-01-02T00:00:00Z') }))
  const [before, last] = html.split('data-testid="pipeline-stage-deployed"')
  expect(last).toContain('last 7 days')
  expect(before).not.toContain('last 7 days')
  expect(before).toContain('oldest 32')
  expect(last).not.toContain('oldest')
})

describe('the stops add up to the Stuck total (r8 #4)', () => {
  const g = (id: string, count: number, stage: string) => ({ id, count, tone: 'stuck', stage, items: [] }) as never
  const stages = [
    { id: 'reported', label: 'Reported', count: 0, stuck: 0, oldestAt: null, groups: [] },
    { id: 'triaged', label: 'Diagnosed', count: 13, stuck: 9, oldestAt: null, groups: [g('waiting_pr_closed', 5, 'triaged'), g('parked_after_tries', 3, 'triaged'), g('no_fix_old', 1, 'triaged')] },
    { id: 'pr', label: 'Fix being written', count: 0, stuck: 0, oldestAt: null, groups: [] },
    { id: 'review', label: 'In review', count: 2, stuck: 2, oldestAt: null, groups: [g('agent_decide', 2, 'review')] },
    { id: 'ci', label: 'Tests', count: 0, stuck: 0, oldestAt: null, groups: [] },
    { id: 'train', label: 'Waiting to merge', count: 0, stuck: 0, oldestAt: null, groups: [] },
    { id: 'merged', label: 'Merged', count: 0, stuck: 1, stuckApart: 1, oldestAt: null, groups: [g('revert_held', 1, 'merged')] },
    { id: 'deployed', label: 'Deployed', count: 19, stuck: 0, oldestAt: null, groups: [] },
  ] as never as Parameters<typeof needsYouCount>[0]

  it('leads each stuck stage with its whole stuck count', () => {
    const leads = stages.map((s) => stageStuckWords(s)).filter((w) => w !== null).map((w) => Number.parseInt(w!.lead, 10))
    expect(leads).toEqual([9, 2, 1])
    expect(leads.reduce((a, b) => a + b, 0)).toBe(needsYouCount(stages).total)
    expect(needsYouCount(stages).total).toBe(12)
  })

  it('names the parts inside the lead, never beside it', () => {
    const [, diagnosed, , review, , , merged] = stages
    expect(stageStuckWords(diagnosed!)).toEqual({ lead: '9 stuck', part: '1 of them waiting over 3 days for a fix', decide: true })
    expect(stageStuckWords(review!)).toEqual({ lead: '2 stuck', part: null, decide: true })
    // Review r9 NEW 6: "MERGED 0 · 1 stuck · a revert to decide" read as one stuck out of none.
    expect(stageStuckWords(merged!)).toEqual({ lead: '1 stuck', part: 'a revert to decide, its bug counts in another stage', decide: true })
    expect(stageStuckWords({ id: 'merged', stuck: 3, stuckApart: 2, groups: [] } as never)!.part).toBe('2 of them reverts to decide, their bugs count in other stages')
    expect(stageStuckWords({ id: 'triaged', stuck: 3, groups: [g('no_fix_old', 3, 'triaged')] } as never)).toEqual({ lead: '3 stuck', part: 'all waiting over 3 days for a fix', decide: false })
    expect(stageStuckWords({ id: 'deployed', stuck: 0, groups: [] } as never)).toBeNull()
  })
})
