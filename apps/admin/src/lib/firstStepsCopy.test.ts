/**
 * First steps that follow the starting point (ADR 0128 decision 4): every row id the server
 * sends has words and one action here; optional rows never count; a finished goal shows nothing;
 * a row this console does not know hides the card rather than showing a blank line.
 */
import { describe, expect, it } from 'vitest'
import { FIRST_STEPS_COPY, GOAL_GUIDE, firstStepsChecklist, type FirstStepsPayload } from './firstStepsCopy'
import { GOAL_IDS } from './startingPoint'

/** The server's row ids per goal (packages/server/supabase/functions/_shared/goal-steps.ts). */
const SERVER_ROWS: Record<(typeof GOAL_IDS)[number], string[]> = {
  web: ['sdk', 'a1', 'github', 'a2', 'a3'],
  pr_check: ['github', 'check_on', 'check_posted', 'check_screens', 'check_block'],
  mobile: ['sdk', 'a1', 'native', 'a2', 'a3'],
  agent: ['editor', 'sdk', 'a1', 'fix_context', 'a3'],
  self_host: ['model_key', 'worker', 'a1', 'a3'],
  explore: ['a1', 'a2', 'a3'],
}

const row = (id: string, done = false, optional = false) => ({ id, done, at: done ? '2026-12-07T00:00:00Z' : null, ...(optional ? { optional: true as const } : {}) })

describe('FIRST_STEPS_COPY', () => {
  it('has words, an action and a guide for every goal and every row the server sends', () => {
    for (const goal of GOAL_IDS) {
      expect(Object.keys(FIRST_STEPS_COPY[goal]).sort()).toEqual([...SERVER_ROWS[goal]].sort())
      for (const id of SERVER_ROWS[goal]) {
        expect(FIRST_STEPS_COPY[goal][id]!.label.length).toBeGreaterThan(5)
        expect(FIRST_STEPS_COPY[goal][id]!.action.to.startsWith('/')).toBe(true)
      }
      expect(GOAL_GUIDE[goal].path.startsWith('/')).toBe(true)
    }
  })
})

describe('firstStepsChecklist', () => {
  const prCheck = (rows: ReturnType<typeof row>[], next: string | null, complete = false): FirstStepsPayload => ({ goal: 'pr_check', rows, next, complete })

  it("shows the goal's rows with the next step's one action, counting required rows only", () => {
    const view = firstStepsChecklist(
      prCheck([row('github', true), row('check_on'), row('check_posted'), row('check_screens', false, true), row('check_block', false, true)], 'check_on'),
      null,
      { otherNextStepShown: false },
    )!
    expect(view.rows.map((r) => r.id)).toEqual(['github', 'check_on', 'check_posted', 'check_screens', 'check_block'])
    expect(view.doneCount).toBe(1)
    expect(view.total).toBe(3)
    expect(view.next).toEqual({ id: 'check_on', label: 'Turn on Mushi check', to: '/fixes?view=prs#mushi-check' })
    expect(view.guide.path).toBe('/admin/fixes#mushi-check-on-every-pull-request')
  })

  it('shows nothing once the goal is complete, even with optional rows open', () => {
    expect(
      firstStepsChecklist(prCheck([row('github', true), row('check_on', true), row('check_posted', true), row('check_screens', false, true), row('check_block', false, true)], null, true), null, { otherNextStepShown: false }),
    ).toBeNull()
  })

  it('yields to another "do this next" on the page', () => {
    expect(firstStepsChecklist(prCheck([row('github')], 'github'), null, { otherNextStepShown: true })).toBeNull()
  })

  it('hides rather than shows a blank line for a row it has no words for', () => {
    expect(firstStepsChecklist(prCheck([row('github'), row('something_new')], 'github'), null, { otherNextStepShown: false })).toBeNull()
  })

  it("says why the user's-report step is open when every report was the owner's own", () => {
    const view = firstStepsChecklist(
      { goal: 'web', rows: [row('sdk', true), row('a1', true), row('github', true), row('a2'), row('a3')], next: 'a2', complete: false },
      { a1: { done: true, at: 'x' }, a2: { done: false, at: null }, a3: { done: false, at: null }, complete: false, next: 'a2', a2OwnReports: 3 },
      { otherNextStepShown: false },
    )!
    expect(view.rows.find((r) => r.id === 'a2')!.why).toContain('Your 3 reports came from you or from localhost')
  })
})
