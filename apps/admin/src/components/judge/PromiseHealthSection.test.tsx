/**
 * @vitest-environment jsdom
 */

/**
 * The Judge page's Promise health (owner's review 2026-12-09, P1-8): N1–N7, each with a status
 * word, its numbers in plain words, and a "Not computed yet" mark where nothing computes a number.
 * No breakdown codes and no metric ids reach the screen, and the page passes the comprehension guard.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PromiseHealthView } from './PromiseHealthSection'
import type { PromiseHealthData, PromiseHealthMetric } from '../../lib/promiseHealth'
import { comprehensionProblems, visibleText } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const at = '2026-12-08T12:00:00Z'
const m = (id: string, over: Partial<PromiseHealthMetric> = {}): PromiseHealthMetric => ({
  id, computed: true, unit: 'count', value: 0, of: 3, windowDays: 7, lastAt: at, producedLately: true, state: 'ok', ...over,
})
const none = (id: string): PromiseHealthMetric => ({ id, computed: false, unit: 'count', value: null, of: null, windowDays: null, lastAt: null, producedLately: false, state: 'not_checked' })

const DATA: PromiseHealthData = {
  projectId: 'p',
  generatedAt: at,
  freshDays: 7,
  promises: [
    { promise: 'N1', state: 'needs_you', measured: 1, total: 2, metrics: [m('intent_share', { unit: 'share', value: 0.054, of: 56, state: 'needs_you' }), none('journey_completion')] },
    { promise: 'N2', state: 'partly_checked', measured: 2, total: 3, metrics: [none('rage_clicks_per_1000_sessions'), m('inp_p95', { unit: 'ms', value: 184, of: 8 }), m('lost_input_reports')] },
    { promise: 'N3', state: 'needs_you', measured: 4, total: 6, metrics: [m('repair_paths', { value: 4, of: null, windowDays: 30, detail: { agent_fix: 3, owner_fix: 1, none: 0 } }), m('reporter_told', { unit: 'share', value: 0.5, of: 2, windowDays: 30 }), m('closed_untold', { value: 20, of: 32, windowDays: 30, state: 'needs_you', detail: { expired: 17, false_alarm: 3, other: 0 } }), m('dead_control_reports', { value: 2 }), none('recovery_after_error'), none('self_repair_rate')] },
    { promise: 'N4', state: 'needs_you', measured: 2, total: 4, metrics: [m('told_fixed_before_live', { value: 1, of: 2, windowDays: 30, state: 'needs_you' }), m('mismatch_reports', { value: 1 }), none('not_fixed_replies'), none('comprehension_pages')] },
    { promise: 'N5', state: 'ok', measured: 2, total: 3, metrics: [m('body_reports'), m('habit_reports'), none('task_time')] },
    { promise: 'N6', state: 'not_checked', measured: 0, total: 5, metrics: [m('high_risk_unread', { value: null, of: null, producedLately: false, state: 'not_checked', windowDays: 30 }), m('decisions_by_person', { unit: 'share', value: 0.25, of: 4, windowDays: 30, producedLately: false, state: 'not_checked' }), m('ai_vs_hand_regression', { unit: 'rate', value: 0.2, of: 20, windowDays: 30, detail: { hand_rate: null }, state: 'not_checked' }), m('shipped_clean_by_kind', { unit: 'kinds', value: 9, of: null, windowDays: null, allApps: true }), m('ambiguous_veto', { unit: 'rate', value: 0.312, of: 25, windowDays: 60, allApps: true, detail: { confident_rate: 0.41 } })] },
    { promise: 'N7', state: 'needs_you', measured: 3, total: 5, metrics: [m('breakdown_coverage', { unit: 'share', value: 0.054, of: 56, state: 'needs_you' }), m('diagnosis_agreement', { unit: 'share', value: 0, of: 15, windowDays: 14, state: 'needs_you' }), m('breakdown_agreement', { unit: 'share', value: 0.5, of: 2 }), none('both_sides_evidence'), none('layer_trace_agreement')] },
  ],
}

function render(data: PromiseHealthData | null, failed = false) {
  act(() => root.render(createElement(PromiseHealthView, { data, failed })))
}
const rows = () => Array.from(container.querySelectorAll('[data-testid="promise-health-row"]'))

// "body" is left out: N5 is "Respect body and habit" in plain words.
const CODES = /\b(ack|wait|con|reg|dup|exp|mis|dead|void|lang|hab|none|intent_share|breakdown_coverage|not_checked|needs_you)\b/

describe('PromiseHealthView', () => {
  it('shows N1–N7, each with one status word and its numbers', () => {
    render(DATA)
    expect(rows().map((r) => r.getAttribute('data-promise'))).toEqual(['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7'])
    for (const r of rows()) expect(r.querySelectorAll('[data-status-word]').length).toBe(1)
    const n7 = rows()[6]
    expect(n7.textContent).toContain('N7 Join what was felt with what was seen')
    expect(n7.textContent).toContain('Reports with a breakdown')
    expect(n7.textContent).toContain('5% of 56')
    expect(n7.querySelector('[data-status-word]')!.textContent).toContain('Needs you')
  })

  it('marks every number nothing computes as "Not computed yet", and never gives it a value', () => {
    render(DATA)
    const notComputed = Array.from(container.querySelectorAll('[data-computed="no"]'))
    expect(notComputed.length).toBe(9)
    for (const li of notComputed) expect(li.querySelector('[data-testid="promise-health-not-computed"]')!.textContent).toBe('Not computed yet')
    // A computed number with no value lately says so, never "0".
    const hr = container.querySelector('[data-metric="high_risk_unread"]')!
    expect(hr.textContent).toContain('No value lately')
    expect(rows()[5].querySelector('[data-status-word]')!.textContent).toContain('Not checked')
  })

  it('names breakdowns in plain words and keeps codes and ids off the screen', () => {
    render(DATA)
    const text = visibleText(container)
    expect(text).toContain(`Reports of "Numbers don't agree"`)
    expect(text.match(new RegExp(CODES.source, "g")) ?? []).toEqual([])
    expect(text).toContain('AI 20% of 20 · hand no fixes watched')
    expect(text).toContain('at most 31% of 25, against 41% when clear')
  })

  it('N7 reads the grader\'s diagnosis agreement; N3 counts closes nobody was told about; N2 says its slowest tap is from reports', () => {
    render(DATA)
    const text = visibleText(container)
    const agreement = container.querySelector('[data-metric="diagnosis_agreement"]')!
    expect(agreement.textContent).toContain('Diagnoses the grader agreed with')
    expect(agreement.textContent).toContain('0% of 15')
    expect(agreement.textContent).toContain('last 14 days')
    expect(agreement.querySelector('.text-danger')).not.toBeNull()
    expect(text).toContain('User reports closed without a fix and without telling the reporter')
    expect(container.querySelector('[data-metric="closed_untold"]')!.textContent).toContain('20 of 32')
    expect(container.querySelector('[data-metric="inp_p95"]')!.textContent).toContain('184 ms, from 8 reports')
  })

  it('a partly checked promise keeps the shared words: Not checked, with how many numbers were measured', () => {
    render(DATA)
    const n2 = rows()[1]
    expect(n2.getAttribute('data-state')).toBe('partly_checked')
    expect(n2.querySelector('[data-status-word]')!.getAttribute('data-status-word')).toBe('not_checked')
    // The count sits on the promise row itself, beside its word, not only in the metric lines.
    const head = n2.firstElementChild!
    expect(head.querySelector('[data-status-word]')).not.toBeNull()
    expect(head.textContent).toContain('2 of 3 measured lately')
    expect(n2.textContent).not.toContain('OK')
  })

  it('N2 shows rage taps per 1,000 visits as a count, with the visits it rests on and no target', () => {
    const n2 = DATA.promises.find((p) => p.promise === 'N2')!
    const rage = m('rage_clicks_per_1000_sessions', { unit: 'rate', value: 4.2, of: 3100 })
    render({ ...DATA, promises: DATA.promises.map((p) => (p === n2 ? { ...n2, metrics: [rage, ...n2.metrics.slice(1)] } : p)) })
    const line = container.querySelector('[data-metric="rage_clicks_per_1000_sessions"]')!
    expect(line.textContent).toContain('Rage taps per 1,000 visits')
    expect(line.textContent).toContain('4.2, from 3,100 visits (no target yet)')
    expect(line.textContent).not.toContain('%')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('passes the comprehension check', () => {
    render(DATA)
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('a failed read says Not checked, not an empty list', () => {
    render(null, true)
    expect(container.querySelector('[data-testid="promise-health-failed"]')!.textContent).toContain('Not checked')
    expect(comprehensionProblems(container)).toEqual([])
  })
})
