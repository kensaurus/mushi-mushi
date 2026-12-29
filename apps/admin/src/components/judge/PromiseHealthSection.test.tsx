/**
 * @vitest-environment jsdom
 */

/**
 * The Judge page's Promise health (owner's review 2026-12-09, P1-8): N1–N7, each with a status
 * word, its numbers in plain words, and a "Planned" mark where nothing computes a number (D15 rev 2,
 * lead on the owner's delegation, 2026-12-10: planned numbers are listed, never counted). Breakdown
 * numbers say how many are first reads (review r3 P0-1.3). No breakdown codes and no metric ids
 * reach the screen, and the page passes the comprehension guard. Review r7: Home's "Your users /
 * Everyone" switch, Your users by default; a number from reports says how many it rests on, and
 * Your users with no reports reads "Not measured", never 0% (S2); Mushi Mushi's own displays (S1).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PromiseHealthView } from './PromiseHealthSection'
import { metricScope, metricSplit, metricValue, noUserReportsLine, type PromiseHealthData, type PromiseHealthMetric } from '../../lib/promiseHealth'
import { promiseTile, tileStateWords } from '../../lib/promiseTiles'
import { comprehensionProblems, visibleText } from '../../lib/comprehension'

/**
 * What a row says on screen plus its tooltips: a metric's short name and a compact reason chip carry
 * the full words in `title` (text walls round 3), so the full name and reason are still checked here.
 */
function withTooltips(el: Element): string {
  return [el.textContent ?? '', ...[...el.querySelectorAll('[title]')].map((n) => n.getAttribute('title') ?? '')].join(' ')
}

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
  id, computed: true, planned: false, unit: 'count', value: 0, of: 3, windowDays: 7, lastAt: at, producedLately: true, state: 'ok', ...over,
})
const none = (id: string): PromiseHealthMetric => ({ id, computed: false, planned: true, unit: 'count', value: null, of: null, windowDays: null, lastAt: null, producedLately: false, state: 'not_checked' })

const DATA: PromiseHealthData = {
  projectId: 'p',
  generatedAt: at,
  freshDays: 7,
  promises: [
    { promise: 'N1', state: 'ok', measured: 1, total: 2, planned: 1, metrics: [m('intent_share', { unit: 'share', value: 0.94, of: 50 }), none('journey_completion')] },
    { promise: 'N2', state: 'partly_checked', measured: 1, total: 3, planned: 1, metrics: [none('rage_clicks_per_1000_sessions'), m('inp_p95', { unit: 'ms', value: 184, of: 8 }), m('lost_input_reports', { value: 0, of: 35, state: 'not_checked', detail: { first_read: 0, checked: 0 } })] },
    { promise: 'N3', state: 'needs_you', measured: 4, total: 6, planned: 2, metrics: [m('repair_paths', { value: 4, of: null, windowDays: 30, detail: { agent_fix: 3, owner_fix: 1, none: 0 } }), m('reporter_told', { unit: 'share', value: 0.5, of: 2, windowDays: 30 }), m('closed_untold', { value: 20, of: 32, windowDays: 30, state: 'needs_you', detail: { expired: 17, false_alarm: 3, other: 0 } }), m('dead_control_reports', { value: 2, detail: { first_read: 2, checked: 0 } }), none('recovery_after_error'), none('self_repair_rate')] },
    { promise: 'N4', state: 'needs_you', measured: 2, total: 4, planned: 2, metrics: [m('told_fixed_before_live', { value: 1, of: 2, windowDays: 30, state: 'needs_you' }), m('mismatch_reports', { value: 6, of: 35, detail: { first_read: 5, checked: 1 } }), none('not_fixed_replies'), none('comprehension_pages')] },
    { promise: 'N5', state: 'ok', measured: 2, total: 3, planned: 1, metrics: [m('body_reports'), m('habit_reports'), none('task_time')] },
    { promise: 'N6', state: 'needs_you', measured: 3, total: 6, planned: 0, metrics: [m('high_risk_unread', { value: null, of: null, producedLately: false, state: 'not_checked', windowDays: 30 }), m('held_shipped_without_person', { value: 62, of: 78, windowDays: 30, state: 'needs_you', detail: { in_batch: 71 } }), m('decisions_by_person', { unit: 'share', value: 0.25, of: 4, windowDays: 30, producedLately: false, state: 'not_checked' }), m('ai_vs_hand_regression', { unit: 'rate', value: 0.2, of: 20, windowDays: 30, detail: { hand_rate: null }, state: 'not_checked' }), m('shipped_clean_by_kind', { unit: 'kinds', value: 9, of: null, windowDays: null, allApps: true }), m('ambiguous_veto', { unit: 'rate', value: 0.312, of: 25, windowDays: 60, allApps: true, detail: { confident_rate: 0.41 } })] },
    { promise: 'N7', state: 'needs_you', measured: 3, total: 5, planned: 2, metrics: [m('breakdown_coverage', { unit: 'share', value: 0.054, of: 56, state: 'needs_you', detail: { first_read: 2, checked: 1 } }), m('diagnosis_agreement', { unit: 'share', value: 0, of: 15, windowDays: 14, state: 'needs_you' }), m('breakdown_agreement', { unit: 'share', value: 0.357, of: 14, detail: { first_read: 9, checked: 5 } }), none('both_sides_evidence'), none('layer_trace_agreement')] },
  ],
}

function render(data: PromiseHealthData | null, failed = false) {
  act(() => root.render(createElement(PromiseHealthView, { data, failed })))
}
/** In promise order; the list itself puts what needs you first (2026-12-24). */
const rows = () => Array.from(container.querySelectorAll('[data-testid="promise-health-row"]')).sort((a, b) => a.getAttribute('data-promise')!.localeCompare(b.getAttribute('data-promise')!))
/** What is on screen with each promise picked in turn: the others' numbers are folded. */
function textOfEveryPromise(): string {
  return DATA.promises.map(({ promise }) => {
    act(() => (container.querySelector(`[data-promise="${promise}"] [data-testid="promise-health-pick"]`) as HTMLButtonElement).click())
    return visibleText(container)
  }).join('\n')
}

// "body" is left out: N5 is "Respect body and habit" in plain words.
const CODES = /\b(ack|wait|con|reg|dup|exp|mis|dead|void|lang|hab|none|intent_share|breakdown_coverage|not_checked|needs_you)\b/

describe('PromiseHealthView', () => {
  it('shows N1–N7, each with one status word and its numbers', () => {
    render(DATA)
    expect(rows().map((r) => r.getAttribute('data-promise'))).toEqual(['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7'])
    for (const r of rows()) expect(r.querySelectorAll('[data-testid="promise-health-state"]').length).toBe(1)
    const n7 = rows()[6]
    expect(n7.textContent).toContain('Does Mushi Mushi find the right cause?')
    expect(n7.textContent).not.toContain('N7')
    expect(n7.textContent).toContain('Reports with a breakdown')
    expect(n7.textContent).toContain('5% of 56')
    expect(n7.querySelector('[data-testid="promise-health-state"]')!.textContent).toContain('Needs you')
  })

  it('marks every number nothing computes as "Planned", never as a status word, and never gives it a value', () => {
    render(DATA)
    const notComputed = Array.from(container.querySelectorAll('[data-computed="no"]'))
    expect(notComputed.length).toBe(9)
    for (const li of notComputed) {
      expect(li.getAttribute('data-planned')).toBe('yes')
      expect(li.querySelector('[data-status-word]')).toBeNull()
      // Its name alone, under the one line that says why: no value beside it.
      expect(li.children).toHaveLength(1)
      expect(li.closest('[data-testid="promise-health-unmeasured"]')!.textContent).toMatch(/^○?Planned: nothing counts these yet/)
    }
    expect(container.textContent).not.toContain('Not computed yet')
    // A computed number with no value lately says so, never "0".
    const hr = container.querySelector('[data-metric="high_risk_unread"]')!
    expect(withTooltips(hr)).toContain('Not checked: no value in the last 30 days')
    expect(rows()[5].querySelector('[data-testid="promise-health-state"]')!.textContent).toContain('Needs you')
  })

  it('names breakdowns in plain words and keeps codes and ids off the screen', () => {
    render(DATA)
    const text = textOfEveryPromise()
    expect(text).toContain(`Reports of "Numbers don't agree"`)
    expect(text.match(new RegExp(CODES.source, "g")) ?? []).toEqual([])
    expect(text).toContain('AI 20% of 20 · hand no fixes watched')
    expect(text).toContain('at most 31% of 25, against 41% when clear')
  })

  it('N7 reads the grader\'s diagnosis agreement; N3 counts closes nobody was told about; N2 says its slowest tap is from reports', () => {
    render(DATA)
    const agreement = container.querySelector('[data-metric="diagnosis_agreement"]')!
    expect(withTooltips(agreement)).toContain('Diagnoses the grader agreed with')
    expect(agreement.textContent).toContain('0% of 15')
    expect(agreement.textContent).toContain('last 14 days')
    expect(agreement.querySelector('.text-danger')).not.toBeNull()
    // The short name is on screen; the full name is its tooltip and screen-reader name (text walls round 3).
    const untold = container.querySelector('[data-metric="closed_untold"] [data-testid="promise-health-name"]')!
    expect(untold.textContent).toContain('Closed without a fix or a word')
    expect(untold.getAttribute('title')).toBe('User reports closed without a fix and without telling the reporter')
    expect(container.querySelector('[data-metric="closed_untold"]')!.textContent).toContain('20 of 32')
    expect(container.querySelector('[data-metric="inp_p95"]')!.textContent).toContain('184 ms, from 8 reports')
  })

  // Console walk r8 (2026-12-11, #1): "Bugs repaired 149" counted 13 closes without a fix, beside
  // Timeline's "Live, last 30 days 139". The bugs with a fix (Timeline's number, one server rule) lead.
  it('N3 names the bugs with a fix and the closes without one, never one "repaired" total', () => {
    const repair = m('repair_paths', { value: 149, of: null, windowDays: 30, detail: { agent_fix: 79, owner_fix: 57, none: 13, with_fix: 136 } })
    expect(metricValue(repair)).toBe('136 with a fix · 13 closed without one')
    // An older server without with_fix: the two fix paths.
    expect(metricValue(m('repair_paths', { value: 4, of: null, windowDays: 30, detail: { agent_fix: 3, owner_fix: 1, none: 0 } }))).toBe('4 with a fix · 0 closed without one')
  })

  // Review r4 P0-2, T13: N4 read "Meets target" on Home and "Not checked" here. Every Judge row now
  // shows the state promiseTile works out, the one Home and Promises show.
  it('each promise reads the same state as Home and Promises (promiseTile), in the same words (T13)', () => {
    const now = Date.now()
    render(DATA)
    const tiles = DATA.promises.map((p) => promiseTile(p, now))
    expect(rows().map((r) => r.getAttribute('data-state'))).toEqual(tiles.map((t) => t.state))
    rows().forEach((r, i) => expect(r.querySelector('[data-testid="promise-health-state"]')!.textContent).toContain(tileStateWords(tiles[i]!)))
  })


  it('P0-1.3: breakdown numbers say how many are first reads; the grader\'s breakdown agreement says when most are', () => {
    render(DATA)
    // Review r7 S4: below the first-read gate a breakdown's name covers its checked reports only,
    // and its first reads are named by their family.
    const mis = container.querySelector('[data-metric="mismatch_reports"]')!
    expect(mis.textContent).toContain('1 checked, out of 35 with a breakdown')
    expect(mis.querySelector('[data-testid="promise-health-split"]')!.textContent).toBe('+ 5 first reads sorted only as Reality')
    expect(container.querySelector('[data-metric="dead_control_reports"] [data-testid="promise-health-split"]')!.textContent).toBe('+ 2 first reads sorted only as Failure')
    expect(container.querySelector('[data-metric="breakdown_coverage"] [data-testid="promise-health-split"]')!.textContent).toBe('first read 2 · checked 1')
    const agreed = container.querySelector('[data-metric="breakdown_agreement"]')!
    expect(agreed.textContent).toContain('36% of 14')
    expect(agreed.querySelector('[data-testid="promise-health-split"]')!.textContent).toBe('first read 9 · checked 5 · most are first reads')
    // Nothing to split: no split shown.
    expect(container.querySelector('[data-metric="lost_input_reports"] [data-testid="promise-health-split"]')).toBeNull()
  })

  it('review r7 S4: the first-read gate decides whether a first read is named by its breakdown or its family', () => {
    const mis = m('mismatch_reports', { value: 6, of: 35, detail: { first_read: 5, checked: 1 } })
    // Below the gate (the committed record today): family only for first reads.
    expect(metricValue(mis)).toBe('1 checked, out of 35 with a breakdown')
    expect(metricSplit(mis)).toBe('+ 5 first reads sorted only as Reality')
    expect(metricSplit(m('habit_reports', { value: 1, of: 9, detail: { first_read: 1, checked: 0 } }))).toBe('+ 1 first read sorted only as Body and habit')
    expect(metricSplit(m('mismatch_reports', { value: 1, of: 35, detail: { first_read: 0, checked: 1 } }))).toBe('')
    // At or above the gate: the full words, as before.
    expect(metricValue(mis, true)).toBe('6 of 35')
    expect(metricSplit(mis, true)).toBe('first read 5 · checked 1')
    // Numbers that name no breakdown keep their split either way; a count with no split is unchanged.
    const cov = m('breakdown_coverage', { unit: 'share', value: 0.5, of: 10, detail: { first_read: 3, checked: 2 } })
    expect(metricSplit(cov)).toBe('first read 3 · checked 2')
    expect(metricValue(m('body_reports', { value: 2, of: 3 }))).toBe('2 of 3')
    // Mushi Mushi's own displays are check findings: predictions, outside the first-read gate.
    expect(metricSplit(m('mushi_own_displays', { value: 2, of: 12, windowDays: 14, detail: { first_read: 1, checked: 1 } }))).toBe('first read 1 · checked 1')
  })

  it('a number whose total was not read never reads "of 0" (review r7, the unread-zero guard)', () => {
    const noTotal = (id: string, unit: PromiseHealthMetric['unit'], detail?: Record<string, number | null>) => m(id, { unit, value: 0.2, of: null, ...(detail ? { detail } : {}) })
    for (const metric of [
      noTotal('held_shipped_without_person', 'count'),
      noTotal('ai_vs_hand_regression', 'rate', { hand_rate: 0.1 }),
      noTotal('rage_clicks_per_1000_sessions', 'rate'),
      noTotal('ambiguous_veto', 'rate', { confident_rate: 0.4 }),
      noTotal('mushi_own_displays', 'count'),
    ]) {
      const words = metricValue(metric)
      expect({ id: metric.id, words }).toEqual({ id: metric.id, words: 'Not checked: the total was not read' })
      expect(words).not.toMatch(/\bof 0\b|from 0\b/)
    }
    // With a total they read as before.
    expect(metricValue(m('held_shipped_without_person', { value: 2, of: 5 }))).toBe('2 held, out of 5 fixes shipped')
    expect(metricValue(m('rage_clicks_per_1000_sessions', { unit: 'rate', value: 0, of: 25 }))).toBe('0, from 25 visits that count rage taps (no target yet)')
    // Review r8 #13: against every visit this week, as Signals says "23 of 942 sessions".
    expect(metricValue(m('rage_clicks_per_1000_sessions', { unit: 'rate', value: 0, of: 27, detail: { rage_clicks: 0, all_sessions: 952 } }))).toBe('0, from 27 of 952 visits that count rage taps (no target yet)')
    // Ordinary visits and reporters are never said alike (owner's recheck, 2026-12-16).
    expect(metricValue(m('visit_lcp_p75', { unit: 'ms', value: 2440, of: 151, detail: { all_sessions: 206 } }))).toBe('2.4 s, from 151 of 206 visits')
    expect(metricValue(m('visit_cls_p75', { unit: 'score', value: 0.04, of: 1 }))).toBe('0.04, from 1 visit')
    expect(metricValue(m('lcp_p75', { unit: 'ms', value: 4800, of: 8 }))).toBe('4.8 s, from 8 reports')
    expect(metricValue(m('visit_lcp_p75', { unit: 'ms', value: null, of: 0, state: 'not_checked' }))).toBe('Not measured: only websites on @mushi-mushi/web 1.48 or later send it')
    expect(metricValue(m('mushi_own_displays', { value: 1, of: 1, windowDays: 14 }))).toBe('1 open, from 1 finding in the newest signed-in check')
  })

  it('N6 high-risk count says when unread fixes have an unknown risk (review r3)', () => {
    const hr = (over: Partial<PromiseHealthMetric>) => m('high_risk_unread', { windowDays: 30, ...over })
    expect(metricValue(hr({ value: 0, of: 0, state: 'not_checked', detail: { unclassified: 2 } }))).toBe('0 of 0 · risk unknown for 2 unread fixes')
    expect(metricValue(hr({ value: 1, of: 3, state: 'needs_you', detail: { unclassified: 1 } }))).toBe('1 of 3 · risk unknown for 1 unread fix')
    expect(metricValue(hr({ value: 0, of: 3, detail: { unclassified: 0 } }))).toBe('0 of 3')
  })

  it("N6 decisions by a verified person say how many came from the console unverified, and from an agent's own account", () => {
    const dp = (detail: Record<string, number>) => m('decisions_by_person', { unit: 'share', value: 0.25, of: 8, windowDays: 30, detail })
    expect(metricValue(dp({ console_unverified: 0, agent: 0 }))).toBe('25% of 8')
    expect(metricValue(dp({ console_unverified: 2, agent: 0 }))).toBe('25% of 8 · 2 from the console, not verified')
    expect(metricValue(dp({ console_unverified: 2, agent: 3 }))).toBe('25% of 8 · 2 from the console, not verified · 3 by an agent account (Claude)')
    expect(metricValue(dp({ agent: 1 }))).toBe('25% of 8 · 1 by an agent account (Claude)')
  })

  it("N6 counts held fixes shipped without a person's decision, out of the fixes shipped", () => {
    render(DATA)
    const held = container.querySelector('[data-metric="held_shipped_without_person"]')!
    expect(withTooltips(held)).toContain('Went live without an OK, unsigned (held only)')
    expect(held.textContent).toContain('62 held, out of 78 fixes shipped')
    expect(held.textContent).toContain('last 30 days')
    expect(held.querySelector('.text-danger')).not.toBeNull()
  })

  it('N2 shows rage taps per 1,000 visits as a count, with the visits it rests on and no target', () => {
    const n2 = DATA.promises.find((p) => p.promise === 'N2')!
    const rage = m('rage_clicks_per_1000_sessions', { unit: 'rate', value: 4.2, of: 3100 })
    render({ ...DATA, promises: DATA.promises.map((p) => (p === n2 ? { ...n2, metrics: [rage, ...n2.metrics.slice(1)] } : p)) })
    const line = container.querySelector('[data-metric="rage_clicks_per_1000_sessions"]')!
    expect(withTooltips(line)).toContain('Rage taps per 1,000 visits')
    expect(line.textContent).toContain('4.2, from 3,100 visits that count rage taps (no target yet)')
    expect(line.textContent).not.toContain('%')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('passes the comprehension check', () => {
    render(DATA)
    expect(comprehensionProblems(container)).toEqual([])
  })

  it("review r7: Your users by default, Everyone on the same switch as Home's, from one answer", () => {
    const users = m('intent_share', { unit: 'share', value: 1, of: 2, audience: 'users', reports: 2 })
    const all = m('intent_share', { unit: 'share', value: 0.5, of: 12, audience: 'everyone', reports: 12, state: 'needs_you' })
    const withN1 = (metric: PromiseHealthMetric) => DATA.promises.map((p) => (p.promise === 'N1' ? { ...p, metrics: [metric, ...p.metrics.slice(1)] } : p))
    render({ ...DATA, audience: 'users', promises: withN1(users), everyone: withN1(all) })
    const radios = Array.from(container.querySelectorAll('[role="radio"]'))
    expect(radios.map((r) => r.textContent)).toEqual(['Your users', 'Everyone'])
    expect(radios[0]!.getAttribute('aria-checked')).toBe('true')
    const line = () => container.querySelector('[data-metric="intent_share"]')!.textContent
    expect(line()).toContain('100% of 2')
    expect(line()).toContain('(Your users, last 7 days, 2 reports)')
    expect(container.querySelector('[data-testid="promise-health"]')!.getAttribute('data-audience')).toBe('users')
    act(() => (radios[1] as HTMLButtonElement).click())
    expect(line()).toContain('50% of 12')
    expect(line()).toContain('(Everyone, last 7 days, 12 reports)')
    expect(line()).not.toContain('Your users')
    expect(container.querySelector('[data-testid="promise-health"]')!.getAttribute('data-audience')).toBe('everyone')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('an older server without the Everyone count shows no switch', () => {
    render(DATA)
    expect(container.querySelector('[role="radio"]')).toBeNull()
  })

  it('Your users with no reports in the window reads "Not measured", never 0%', () => {
    const empty = (id: string, unit: PromiseHealthMetric['unit']) => m(id, { unit, value: null, of: 0, audience: 'users', reports: 0, state: 'not_checked' })
    expect(metricValue(empty('intent_share', 'share'))).toBe('Not measured: no reports from your users in 7 days')
    expect(metricValue(empty('mismatch_reports', 'count'))).toBe('Not measured: no reports from your users in 7 days')
    expect(metricScope(empty('intent_share', 'share'))).toBe('Your users, last 7 days')
    // Everyone with no reports at all, and Your users with reports but none diagnosed, keep their words.
    // Review 2026-12-14 M5: never a bare "Nothing measured yet"; each says why.
    expect(metricValue(m('intent_share', { unit: 'share', value: null, of: 0, audience: 'everyone', reports: 0 }))).toBe('Not measured: nothing to count in the last 7 days')
    expect(metricValue(m('mismatch_reports', { value: null, of: 0, audience: 'users', reports: 4 }))).toBe('Not measured: nothing to count in the last 7 days')
    // The grader's agreement counts graded reports: none graded is not "no reports".
    expect(metricValue(m('breakdown_agreement', { unit: 'share', value: null, of: 0, audience: 'users', reports: 0 }))).toBe('Not measured: no graded reports from your users in 7 days')
    expect(metricScope(m('breakdown_agreement', { unit: 'share', value: 1, of: 1, audience: 'users', reports: 1 }))).toBe('Your users, last 7 days, 1 graded report')
    const n1 = DATA.promises[0]!
    render({ ...DATA, promises: [{ ...n1, state: 'not_checked', metrics: [empty('intent_share', 'share'), n1.metrics[1]!] }, ...DATA.promises.slice(1)] })
    const line = container.querySelector('[data-metric="intent_share"]')!.textContent!
    // Review r8 #28: the full reason is said once for the section. Review r9 #28: the row still says
    // why in short (a bare "Not measured" ×9 was not understandable where it stood).
    expect(line).toContain('Not measured: no user reports')
    expect(line).not.toContain('0%')
    expect(container.querySelector('[data-testid="promise-health-no-user-reports"]')!.textContent).toContain('No reports from your users in the last 7 days, so 1 number that counts reports is not measured.')
  })

  it('review r8 #28: "no reports from your users" is said once for the section, with the next step', () => {
    const empty = (id: string, unit: PromiseHealthMetric['unit']) => m(id, { unit, value: null, of: 0, audience: 'users', reports: 0, state: 'not_checked' })
    const ids = ['intent_share', 'inp_p95', 'lost_input_reports', 'dead_control_reports', 'mismatch_reports', 'body_reports', 'habit_reports', 'breakdown_coverage']
    const promises = DATA.promises.map((p, i) => (i === 0 ? { ...p, metrics: ids.map((id) => empty(id, id === 'intent_share' || id === 'breakdown_coverage' ? 'share' : 'count')) } : p))
    render({ ...DATA, audience: 'users', promises, everyone: DATA.promises })
    const text = container.textContent ?? ''
    expect(text.match(/no reports from your users/gi)?.length).toBe(1)
    expect(container.querySelector('[data-testid="promise-health-no-user-reports"]')!.textContent).toContain(
      'No reports from your users in the last 7 days, so 8 numbers that count reports are not measured. Choose Everyone to count reports from your team, agents and checks too.',
    )
    for (const id of ids) expect(container.querySelector(`[data-promise="N1"] [data-metric="${id}"]`)!.closest('[data-testid="promise-health-unmeasured"]')!.textContent).toContain('Not measured: no user reports')
    expect(noUserReportsLine(DATA.promises)).toBeNull()
    // No switch on screen (an older server): no "Choose Everyone".
    expect(noUserReportsLine(promises, { canSwitch: false })).toBe('No reports from your users in the last 7 days, so 8 numbers that count reports are not measured.')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it("review r7 S1: N4 counts Mushi Mushi's own displays from a signed-in Screens check, or says it needs one", () => {
    const own = (over: Partial<PromiseHealthMetric>) => m('mushi_own_displays', { windowDays: 14, ...over })
    expect(metricValue(own({ value: null, of: null, state: 'not_checked', detail: { signed_in_checks: 0 } }))).toBe('Not measured: needs a signed-in Screens check')
    expect(metricValue(own({ value: 2, of: 12, state: 'needs_you' }))).toBe('2 open, from 12 findings in the newest signed-in check')
    expect(metricValue(own({ value: null, of: null, state: 'not_checked' }))).toBe('Not checked: no value in the last 14 days')
    expect(metricValue(own({ value: null, of: null, state: 'not_checked', notMeasuredReason: 'read_failed' }))).toBe('Not checked: it could not be read just now')
    const n4 = DATA.promises[3]!
    render({ ...DATA, promises: DATA.promises.map((p) => (p === n4 ? { ...n4, metrics: [n4.metrics[0]!, n4.metrics[1]!, own({ value: null, of: null, state: 'not_checked', detail: { signed_in_checks: 0 } }), ...n4.metrics.slice(2)] } : p)) })
    const line = container.querySelector('[data-metric="mushi_own_displays"]')!
    expect(withTooltips(line)).toContain("Mushi Mushi's own screens: open findings where numbers don't agree")
    expect(line.textContent).toContain('Not measured: needs a signed-in Screens check')
    expect(comprehensionProblems(container)).toEqual([])
  })

  // Review 2026-12-14 M5 (T6): every number with no value says why, whatever the reason; an older
  // server that sends no reason still gets one.
  it.each(['read_failed', 'empty_window', 'no_user_reports', 'no_signed_in_check', 'too_few', 'first_reads_only', 'risk_unknown', 'not_lately', undefined] as const)(
    'a number with no value says why (%s)',
    (reason) => {
      for (const id of ['intent_share', 'breakdown_agreement', 'mushi_own_displays', 'held_shipped_without_person', 'shipped_clean_by_kind']) {
        const words = metricValue(m(id, { value: null, of: null, state: 'not_checked', notMeasuredReason: reason, audience: 'users', reports: 0, windowDays: id === 'shipped_clean_by_kind' ? null : 14 }))
        expect(words, `${id} ${reason}`).toMatch(/^(Not measured|Not checked): \S/)
      }
    },
  )

  it('a failed read says Not checked, not an empty list', () => {
    render(null, true)
    expect(container.querySelector('[data-testid="promise-health-failed"]')!.textContent).toContain('Not checked')
    expect(comprehensionProblems(container)).toEqual([])
  })
})

describe('the list of promises (2026-12-24)', () => {
  it('puts what needs you first and opens the first one; a press shows another', () => {
    render({ ...DATA, promises: DATA.promises.map((p) => (p.promise === 'N1' ? { ...p, state: 'not_checked', measured: 0, metrics: [none('journey_completion')] } : p)) })
    const list = () => Array.from(container.querySelectorAll('[data-testid="promise-health-row"]'))
    const states = list().map((r) => r.getAttribute('data-state'))
    expect(states[0]).toBe('needs_you')
    expect(list().at(-1)!.getAttribute('data-promise')).toBe('N1')
    expect(states.at(-1)).toBe('planned')
    const shown = () => list().filter((r) => !r.querySelector('[data-testid="promise-health-state"]')!.closest('[hidden]')).map((r) => r.getAttribute('data-promise'))
    expect(shown()).toEqual([list()[0]!.getAttribute('data-promise')])
    act(() => (container.querySelector('[data-promise="N5"] [data-testid="promise-health-pick"]') as HTMLButtonElement).click())
    expect(shown()).toEqual(['N5'])
  })

  it('says each promise in one plain line under its name', () => {
    render(DATA)
    expect(container.querySelector('[data-promise="N3"] [data-testid="promise-health-line"]')!.textContent).toBe('Every error says what happened and the next step.')
    expect(container.querySelectorAll('[data-testid="promise-health-line"]')).toHaveLength(7)
  })
})
