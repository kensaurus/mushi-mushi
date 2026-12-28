/**
 * FILE: apps/admin/src/components/home/TaskCell.test.tsx
 * PURPOSE: The number a task shows in its cell is said once, is never made up, and a broken thing is red.
 */

import { describe, expect, it } from 'vitest'
import { needCount, needTone } from './TaskCell'

describe('needCount', () => {
  it('takes the number out of the words, so it is said once', () => {
    expect(needCount({ count: 3, text: '3 bugs need you' })).toEqual({ shown: '3', text: 'bugs need you', heard: '3 ' })
    expect(needCount({ count: 1204, text: '1,204 rules wait for your OK.' })).toEqual({ shown: '1,204', text: 'rules wait for your OK.', heard: '1,204 ' })
  })
  it('names the unit to a screen reader when the words do not hold the number', () => {
    expect(needCount({ count: 2, unit: 'fixes', text: 'Turn on an authenticator app' })).toEqual({ shown: '2', text: 'Turn on an authenticator app', heard: '2 fixes: ' })
  })
  it('shows the number the line under the words explains', () => {
    expect(needCount({ count: 31, text: 'Read the fixes', detail: '31 not read since shipping.' })).toEqual({ shown: '31', text: 'Read the fixes', heard: null })
  })
  it('shows no number that nothing explains, and never makes one up', () => {
    expect(needCount({ count: 2, text: 'Safety stop: spend is over the cap (1 more stop)' }).shown).toBeNull()
    expect(needCount({ text: '3 bugs need you' })).toEqual({ shown: null, text: '3 bugs need you', heard: null })
    // "31" is not the start of "310 bugs".
    expect(needCount({ count: 31, text: '310 bugs need you' }).shown).toBeNull()
  })
})

describe('needTone', () => {
  it('is red for what is broken now, amber for what waits, blue for the rest', () => {
    expect(needTone({ id: 'ci_red', impact: 72 })).toBe('danger')
    expect(needTone({ id: 'critical_waiting', impact: 90 })).toBe('danger')
    expect(needTone({ id: 'fixes_need_you', impact: 75 })).toBe('warn')
    expect(needTone({ id: 'gate_held_ships', impact: 0 })).toBe('warn')
    expect(needTone({ id: 'sdk_upgrade', impact: 30 })).toBe('info')
  })
})
