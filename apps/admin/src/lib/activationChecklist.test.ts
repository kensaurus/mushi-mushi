/**
 * FILE: apps/admin/src/lib/activationChecklist.test.ts
 * PURPOSE: Home's "First steps" checklist shows only while an activation step
 *          is open and nothing else holds the page, with one action: the next
 *          open step's.
 */
import { describe, expect, it } from 'vitest'
import { activationChecklist, type ActivationStepsPayload } from './activationChecklist'

type Step = ActivationStepsPayload['a1']
const open: Step = { done: false, at: null }
const done: Step = { done: true, at: '2026-11-30T12:00:00Z' }
const steps = (a1: Step, a2: Step, a3: Step): ActivationStepsPayload => {
  const ids = ['a1', 'a2', 'a3'] as const
  const all = { a1, a2, a3 }
  const next = ids.find((id) => !all[id].done) ?? null
  return { ...all, complete: next === null, next }
}

describe('activationChecklist', () => {
  it('a new account: three open lines, the action is the report button in your app (A1 = your own app)', () => {
    const v = activationChecklist(steps(open, open, open), { otherNextStepShown: false })
    expect(v?.rows.map((r) => [r.id, r.done])).toEqual([['a1', false], ['a2', false], ['a3', false]])
    expect(v?.doneCount).toBe(0)
    expect(v?.next).toEqual({ id: 'a1', label: 'Add the report button', to: '/onboarding?tab=sdk' })
  })

  it('one action only, for the next open step', () => {
    expect(activationChecklist(steps(done, open, open), { otherNextStepShown: false })?.next.id).toBe('a2')
    const v = activationChecklist(steps(done, done, open), { otherNextStepShown: false })
    expect(v?.next).toEqual({ id: 'a3', label: 'Fix a bug', to: '/reports' })
    expect(v?.doneCount).toBe(2)
  })

  it('A1 open but A2 done: A1 is still the next step', () => {
    expect(activationChecklist(steps(open, done, open), { otherNextStepShown: false })?.next.id).toBe('a1')
  })

  it('is hidden once all three are done', () => {
    expect(activationChecklist(steps(done, done, done), { otherNextStepShown: false })).toBeNull()
  })

  it('is hidden while another "do this next" holds the page', () => {
    expect(activationChecklist(steps(open, open, open), { otherNextStepShown: true })).toBeNull()
  })

  it('is hidden when the server sent no steps (older server or a failed read)', () => {
    expect(activationChecklist(null, { otherNextStepShown: false })).toBeNull()
    expect(activationChecklist(undefined, { otherNextStepShown: false })).toBeNull()
  })
})

// J6 (user-walk 2026-12-06): 8 reports in, yet "Get a bug report from one of your users" open.
describe('why a first step is still open', () => {
  const a2Open: ActivationStepsPayload = {
    a1: { done: true, at: '2026-12-06T00:00:00Z' },
    a2: { done: false, at: null },
    a3: { done: false, at: null },
    complete: false,
    next: 'a2',
  }
  it('says the reports were the owner\'s own, with the count', () => {
    const view = activationChecklist({ ...a2Open, a2OwnReports: 8 }, { otherNextStepShown: false })!
    expect(view.rows.find((r) => r.id === 'a2')!.why).toBe(
      "Your 8 reports came from you or from localhost, so they don't count. Share the app and ask someone to tap the bug button.",
    )
  })
  it('says nothing when there are no reports, or the step is done', () => {
    expect(activationChecklist(a2Open, { otherNextStepShown: false })!.rows.find((r) => r.id === 'a2')!.why).toBeUndefined()
    const a2Done = { ...a2Open, a2: { done: true, at: '2026-12-06T01:00:00Z' }, next: 'a3' as const, a2OwnReports: 8 }
    expect(activationChecklist(a2Done, { otherNextStepShown: false })!.rows.find((r) => r.id === 'a2')!.why).toBeUndefined()
  })
})
