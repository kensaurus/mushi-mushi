/**
 * FILE: apps/admin/src/lib/queueLead.test.ts
 * PURPOSE: What Kenji says first on the Fixes queue (ADR 0167), and which bugs keep their button in the pane.
 */

import { describe, expect, it } from 'vitest'
import type { FixQueueRow } from './fixQueue'
import { queueLead } from './queueLead'

const row = (state: string, more: object = {}, title = 'The save button does nothing'): FixQueueRow =>
  ({ report_id: 'r1', title, bug_state: { state, label: state, line: '', action: { kind: 'none', label: '' }, fix_offered: true, ...more }, attempt: null, at: null }) as unknown as FixQueueRow
const say = (rows: FixQueueRow[], done = 0, working = 0, n = rows.length) => queueLead({ needs_you: rows, counts: { needs_you: n, working, done } }, () => '/reports/r1')

describe('queueLead', () => {
  it('says one bug by what it waits for, and brings its button when that is a link', () => {
    expect(say([row('needs_you', { line: 'Mushi Mushi stopped after 8 fixes. Read the evidence.', action: { kind: 'triage', label: 'Read the evidence' } })], 9)).toEqual({
      headline: 'One bug waits for your decision.',
      facts: 'Mushi Mushi stopped after 8 fixes. 9 bugs with a Mushi Mushi fix shipped in the last 30 days.',
      action: { label: 'Read the evidence', to: '/reports/r1' },
    })
    expect(say([row('ready_to_review', { action: { kind: 'review_pr', label: 'Review #7', url: 'https://example.test/7' } })])).toMatchObject({ headline: 'One fix waits for your review.', action: { external: true } })
    expect(say([row('fix_failed', { action: { kind: 'retry', label: 'Try again' } })])).toMatchObject({ headline: 'One fix failed and waits for you.', action: { label: 'Retry' } })
  })

  it('leaves a decision with a form, and the fix prompt, with the bug', () => {
    expect(say([row('needs_you', { agent_verdict: 'needs_human', action: { kind: 'triage', label: 'x' } })])!.action).toBeUndefined()
    expect(say([row('needs_you', { agent_verdict: 'already_fixed' })])).toMatchObject({ headline: 'One bug may be fixed already. Check it and close it.' })
    expect(say([row('diagnosed', { action: { kind: 'fix', label: 'Fix it' } })])!.action).toBeUndefined()
  })

  it('uses the page\'s own number for more than one', () => {
    expect(say([row('needs_you', { line: 'Why.' }), row('needs_you')], 9)).toMatchObject({ headline: '2 bugs need you. Start with the first one.', facts: '“The save button does nothing”' })
    expect(say([row('needs_you')], 9)!.facts).toBe('“The save button does nothing”')
  })

  it('says that nothing waits, and nothing at all on an empty queue or a count without its row', () => {
    expect(say([], 6, 1)).toEqual({ headline: 'Nothing needs you right now.', facts: '1 fix is being written. 6 bugs with a Mushi Mushi fix shipped in the last 30 days.' })
    expect(say([])).toBeNull()
    expect(say([], 6, 0, 2)).toBeNull()
    // Fixes that stopped for safety wait for a person over the list.
    expect(queueLead({ needs_you: [], counts: { needs_you: 0, working: 0, done: 6 }, stops: [{}] }, () => '')).toBeNull()
  })
})
