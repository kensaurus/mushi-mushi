/**
 * FILE: apps/admin/src/lib/fixQueue.test.ts
 * PURPOSE: The Fixes queue's one sentence (ADR 0075 batch 2): each number has
 *          one name, and a zero part is left out rather than shown as "0".
 */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { agentSaysFixed, fixQueueHeadline, queueLook, queueRowsShown, queueRowLabel, sentryQuietClose, showAllLabel, type FixQueueData } from './fixQueue'

describe('fixQueueHeadline', () => {
  it('names each count once, in the order the page reads', () => {
    expect(fixQueueHeadline({ needs_you: 2, working: 1, done: 6 })).toBe(
      '2 bugs need your decision. 1 fix is being written. 6 bugs with a Mushi Mushi fix merged or live in the last 30 days.',
    )
  })

  it('says nothing needs you, and leaves out empty parts', () => {
    expect(fixQueueHeadline({ needs_you: 0, working: 0, done: 1 })).toBe('Nothing needs you. 1 bug with a Mushi Mushi fix merged or live in the last 30 days.')
    expect(fixQueueHeadline({ needs_you: 1, working: 0, done: 0 })).toBe('1 bug needs your decision.')
  })
})

describe('queueLook', () => {
  const at = (state: string, over: object = {}) => queueLook({ bug_state: { state, label: state, line: '', action: { kind: 'none' }, fix_offered: false, ...over } as unknown as FixQueueData['needs_you'][number]['bug_state'] })
  it('a serious bug waits for a person here; it is not "nobody knows why"', () => {
    expect(at('diagnosed')).toMatchObject({ place: 'you', mine: true })
    expect(at('diagnosed').word).toBe(queueRowLabel({ state: 'diagnosed', label: 'diagnosed' } as Parameters<typeof queueRowLabel>[0]))
  })
  it('ink is for your move only', () => {
    expect(['ready_to_review', 'fix_failed', 'needs_you'].map((s) => at(s).mine)).toEqual([true, true, true])
    expect(['drafting', 'merged', 'live'].map((s) => at(s).mine)).toEqual([false, false, false])
  })
})

// Scorecard 2026-12-02: twelve equal "Live" rows buried what needs you.
describe('queueRowsShown', () => {
  it('shows the newest three fixed rows until opened, and every row that needs you', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => i)
    expect(queueRowsShown('done', twelve, false)).toEqual([0, 1, 2])
    expect(queueRowsShown('done', twelve, true)).toHaveLength(12)
    expect(queueRowsShown('needs_you', twelve, false)).toHaveLength(12)
  })
})

// Lead review 2026-12-06: under the "Needs you" heading, each row said "Needs you" again.
describe('queueRowLabel', () => {
  const needs = (agent_verdict?: string) => ({ state: 'needs_you' as const, label: 'Needs you', line: '', agent_verdict })
  const asked = (agent_verdict: string) => ({ ...needs(agent_verdict), line: 'The coding agent needs your decision: "Which plan gets it?"', agent_reason: 'Which plan gets it?' })
  it('names the decision a Needs-you row asks for', () => {
    expect(queueRowLabel(asked('needs_human'))).toBe('Question')
    expect(queueRowLabel(asked('not_actionable'))).toBe('Question')
    expect(queueRowLabel(needs('already_fixed'))).toBe('Maybe fixed')
    expect(queueRowLabel(needs('not_a_bug'))).toBe('No code bug')
  })
  // Report 818d37be: a row said "Question" above findings that asked for nothing.
  it('an agent that asked for nothing leaves no question', () => {
    const notes = { line: 'The coding agent asked you for nothing. Read its notes, then try again or close the bug.', agent_reason: 'The list stays empty.' }
    expect(queueRowLabel({ ...needs('needs_human'), ...notes })).toBe('Agent stopped')
    expect(queueRowLabel({ ...needs('not_actionable'), ...notes })).toBe('Agent stopped')
  })
  it('a bug that is here only because it is serious says so', () => {
    expect(queueRowLabel({ state: 'diagnosed', label: 'Diagnosed', line: '' })).toBe('Serious bug')
  })
  it('a bug whose fix was closed says that, not that it is serious', () => {
    expect(queueRowLabel({ state: 'diagnosed', label: 'Diagnosed', line: '', close_offered: true })).toBe('Fix closed')
  })
  it('keeps the server label for other rows', () => {
    expect(queueRowLabel(needs())).toBe('Needs you')
    expect(queueRowLabel({ state: 'drafting', label: 'Writing the fix', line: '' })).toBe('Writing the fix')
  })
})

describe('a bug the agent says is already fixed (F10/F17, owner walk 2026-12-09)', () => {
  const needs = (agent_verdict: string, close_offered?: boolean) => ({ state: 'needs_you' as const, label: 'Needs you', line: '', agent_verdict, ...(close_offered ? { close_offered } : {}) })

  it('reads Maybe fixed, from the verdict or from notes that say the default branch has it', () => {
    expect(queueRowLabel(needs('already_fixed'))).toBe('Maybe fixed')
    expect(queueRowLabel(needs('needs_human', true))).toBe('Maybe fixed')
    expect(queueRowLabel(needs('not_actionable', true))).toBe('Maybe fixed')
    expect(queueRowLabel(needs('needs_human'))).toBe('Agent stopped')
  })

  it('leads its row with the close', () => {
    expect(agentSaysFixed(needs('already_fixed'))).toBe(true)
    expect(agentSaysFixed(needs('not_actionable', true))).toBe(true)
    expect(agentSaysFixed(needs('not_actionable'))).toBe(false)
    expect(agentSaysFixed({ agent_verdict: undefined, close_offered: true })).toBe(false)
  })
})

describe('a verdict row whose Sentry issue went quiet (F8, owner walk 2026-12-09)', () => {
  const quiet = (state: 'archived' | 'resolved') => ({ state: 'needs_you' as const, label: 'Needs you', line: '', agent_verdict: 'not_actionable', sentry_quiet: { state, since: '2026-12-04T10:25:57Z' } })

  it('says where it was settled', () => {
    expect(queueRowLabel(quiet('archived'))).toBe('Archived in Sentry')
    expect(queueRowLabel(quiet('resolved'))).toBe('Resolved in Sentry')
  })

  it('leads with the matching close: archived is not a code bug, resolved is fixed', () => {
    expect(sentryQuietClose(quiet('archived'))).toMatchObject({ as: 'dismissed' })
    expect(sentryQuietClose(quiet('resolved'))).toMatchObject({ as: 'fixed' })
    expect(sentryQuietClose({ agent_verdict: 'not_actionable', sentry_quiet: null })).toBeNull()
  })
})

// Console walk r8 (2026-12-11, #1): "Shipped by a Mushi fix, last 30 days 74" over "Show all 50".
describe('showAllLabel', () => {
  it('never calls a cut list "all"', () => {
    expect(showAllLabel(50, 74)).toBe('Show the newest 50 of 74')
    expect(showAllLabel(12, 12)).toBe('Show all 12')
  })
})

/**
 * What needs a person is decided once, on the server; the console only counts and names it. The server's
 * own answer goes through the console's words here, so the two cannot say different things. Loaded at run
 * time: a static import from outside src/ breaks the admin typecheck (rootDir).
 */
describe("the console says what the server's queue holds", () => {
  type Build = (rows: object[], opts: { doneSince: string }) => FixQueueData
  const server = async () =>
    ((await import(/* @vite-ignore */ pathToFileURL(resolve(__dirname, '../../../../packages/server/supabase/functions/_shared/fix-queue.ts')).href)) as { buildFixQueue: Build }).buildFixQueue
  const at = '2026-12-20T00:00:00Z'
  const row = (id: string, state: string, over: object = {}) => ({
    report_id: id, title: `Bug ${id}`, at, attempt: null, severity: 'medium',
    bug_state: { state, label: state, line: '', action: { kind: 'none', label: '' }, fix_offered: true }, ...over,
  })
  const serious = (id: string, over: object = {}) => row(id, 'diagnosed', { severity: 'critical', from_person: true, cause_known: true, group_id: 'g', ...over })
  const inOnePr = (id: string, into: string | null) => row(id, 'ready_to_review', { attempt: { id: `a-${id}`, created_at: at, combined_into: into } })

  it('a serious bug nobody decided about is one row, and so is a pull request that fixes several', async () => {
    const queue = (await server())(
      [serious('s1'), serious('s2'), inOnePr('p1', null), inOnePr('p2', 'a-p1'), inOnePr('p3', 'a-p1'), row('plain', 'diagnosed')],
      { doneSince: '2026-12-01T00:00:00Z' },
    )
    expect(queue.needs_you.map((r) => [queueRowLabel(r.bug_state), r.repeats ?? null, r.combined?.line ?? null])).toEqual([
      ['Serious bug', 2, null],
      ['ready_to_review', null, '3 fixes in this PR'],
    ])
    expect(fixQueueHeadline(queue.counts)).toBe('2 bugs need your decision.')
  })

  it('only the server moves a serious bug here: a less severe one, a finding of a machine and an unknown cause stay on Bugs', async () => {
    const queue = (await server())(
      [serious('a', { severity: 'medium' }), serious('b', { from_person: false }), serious('c', { cause_known: false })],
      { doneSince: '2026-12-01T00:00:00Z' },
    )
    expect(fixQueueHeadline(queue.counts)).toBe('Nothing needs you.')
  })
})
