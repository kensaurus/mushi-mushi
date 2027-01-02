/**
 * @vitest-environment jsdom
 *
 * The parts of an open bug (ADR 0169): its head on the picture, long and missing values, what a screen reader gets.
 */

import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BugGround, type GroundBug } from '../ground/BugGround'
import { BugTale } from './BugTale'
import { SureAndWhy } from './SureAndWhy'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(544)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})
const draw = (node: ReactNode) => act(() => root.render(<MemoryRouter>{node}</MemoryRouter>))
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe('the head of a bug', () => {
  const bug = (over: Record<string, unknown> = {}) => ({ status: 'classified', severity: 'high', source: 'sentry', bug_state: null, ...over }) as GroundBug
  const head = (over: Record<string, unknown> = {}, title = 'Pay button dead') => draw(<BugGround id="t" bug={bug(over)} title={title} when={{ received: '2026-10-02T10:00:00Z' }} />)

  it('names an agent or the team as the sender, never "User report"', () => {
    const filed = { source: 'api', metadata_source: 'admin_file' }
    head({ ...filed, reporter_kind: 'agent' })
    expect($('bug-source')!.textContent).toBe('From an agent')
    head({ ...filed, reporter_kind: 'operator' })
    expect($('bug-source')!.textContent).toBe('From your team')
    // An older row without the kind, and a source that names itself.
    head({ source: 'widget' })
    expect($('bug-source')!.textContent).toBe('User report')
    head({ source: 'sentry', reporter_kind: 'machine' })
    expect($('bug-source')!.textContent).toBe('Sentry')
  })

  it('says how bad it is, who sent it, and in words what the picture shows', () => {
    head()
    expect($('severity-block')!.textContent).toBe('High')
    expect($('bug-source')!.textContent).toBe('Sentry')
    expect($('bug-way')!.dataset.step).toBe('classified')
    expect($('bug-way')!.querySelector('.sr-only')!.textContent).toBe('Status: Sorted, step 2 of 5. Cause not found yet')
    expect($('bug-way-held')!.textContent).toBe('Cause not found yet')
    expect(host.querySelector('svg.ground-land')!.getAttribute('aria-hidden')).toBe('true')
    head({ status: 'reopened', stage2_analysis: { rootCause: 'x' } })
    expect($('bug-way-held')!.textContent).toBe('It came back. Likely cause found')
  })

  it.each([
    ['new', 'Received', 1],
    ['classified', 'Sorted', 2],
    ['reopened', 'Sorted', 2],
    ['fixing', 'Fixing', 3],
    // ADR 0139: Live, never "Fixed", and then Confirmed once it is shown to work.
    ['fixed', 'Live', 4],
    ['verified', 'Confirmed', 5],
  ])('%s: names the step for a screen reader and marks it among the visible names', (status, label, step) => {
    head({ status })
    expect($('bug-way')!.querySelector('.sr-only')!.textContent).toContain(`Status: ${label}, step ${step} of 5`)
    const current = host.querySelector('[data-current="true"] .ground-step')!
    expect(current.textContent).toBe(label)
    expect(current.closest('[aria-hidden="true"]')).not.toBeNull()
    expect($('bug-way')!.textContent).not.toMatch(/fixed/i)
  })

  // The server says "drafting" also of a bug somebody marked by hand (bug-state.ts): no fix is being written there.
  it('claims no fix is being written: the step alone says Fixing', () => {
    const line = 'Someone marked this as being fixed. No fix is running in Mushi Mushi.'
    head({ status: 'fixing', bug_state: { state: 'drafting', label: 'Drafting', line, action: { kind: 'none', label: '' }, fix_offered: true } })
    expect($('bug-way')!.dataset.step).toBe('fixing')
    expect($('bug-way-held')).toBeNull()
    expect($('bug-way')!.querySelector('.sr-only')!.textContent).toBe('Status: Fixing, step 3 of 5')
    expect(host.textContent).not.toMatch(/written/i)
  })

  it('says Live only when the server does: closed without a shipped fix is on level ground', () => {
    const state = (name: string, label: string) => ({ bug_state: { state: name, label, line: '', action: { kind: 'none', label: '' }, fix_offered: false } })
    const land = () => host.querySelector('svg.ground-land')!.innerHTML
    head({ status: 'fixed', ...state('closed', 'Closed') })
    expect($('bug-way')).toBeNull()
    expect($('bug-way-shut')!.textContent).toBe('Closed')
    const level = land()
    head({ status: 'dismissed', ...state('closed', 'Closed') })
    expect($('bug-way-shut')!.textContent).toBe('Dismissed')
    expect(land()).toBe(level)
    for (const [name, label, step] of [['live', 'Live', 'live'], ['closed', 'Confirmed', 'confirmed'], ['live', 'Confirmed', 'confirmed'], ['merged', 'Merged', 'fixing']] as const) {
      head({ status: 'fixed', ...state(name, label) })
      expect($('bug-way')!.dataset.step, `${name} ${label}`).toBe(step)
    }
    // An older server sends no state: the stored status is all there is.
    head({ status: 'fixed' })
    expect($('bug-way')!.dataset.step).toBe('live')
  })

  it('a dismissed bug is on no step, and a setup task has no severity', () => {
    head({ status: 'dismissed' })
    expect($('bug-way')).toBeNull()
    expect($('bug-way-shut')!.textContent).toBe('Dismissed')
    head({ source: 'sdk_health' })
    expect($('severity-block')).toBeNull()
    expect($('bug-source')!.textContent).toBe('Setup task')
  })

  it('keeps a title of any length and script whole', () => {
    for (const title of ['x'.repeat(200), 'ปุ่มจ่ายเงินไม่ทำงาน', '支払いボタンが動かない']) {
      head({}, title)
      expect(host.querySelector('h3')!.textContent).toBe(title)
    }
  })
})

describe('Tried, Should, Got', () => {
  it('cuts what does not fit and opens it on request', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(80)
    draw(<BugTale tale={{ tried: null, should: null, got: 'a '.repeat(359).trim() }} />)
    expect(host.querySelectorAll('dt')).toHaveLength(1)
    const all = $('show-all')!
    expect([all.textContent, host.querySelector('dd > div')!.className.includes('line-clamp-4')]).toEqual(['Show all', true])
    act(() => all.click())
    expect([$('show-all')!.textContent, host.querySelector('dd > div')!.className.includes('line-clamp-4')]).toEqual(['Show less', false])
  })

  it('offers nothing where nothing is cut', () => {
    draw(<BugTale tale={{ tried: 'Short.', should: null, got: null }} />)
    expect($('show-all')).toBeNull()
  })
})

describe('how sure, and why', () => {
  it('draws the steps with their words, and none where nobody rated it', () => {
    draw(<SureAndWhy sure={{ step: 1, of: 4, word: 'One sign', hint: null, contradiction: null }} signs={['index']} cause="none" why={null} />)
    expect(host.querySelectorAll('[data-testid="bug-sure-steps"] [data-on]')).toHaveLength(1)
    expect($('bug-sure-steps')!.textContent).toBe('Step 1 of 4.')
    expect($('bug-signs')!.textContent).toBe('Trace')
    draw(<SureAndWhy sure={{ step: 0, of: 4, word: 'Guess', hint: null, contradiction: null }} signs={[]} cause="none" why={null} />)
    expect(host.querySelectorAll('[data-testid="bug-sure-steps"] [data-on]')).toHaveLength(0)
    expect($('bug-sure-steps')!.textContent).toBe('None of 4 steps yet.')
    draw(<SureAndWhy sure={null} signs={[]} cause="none" why={null} />)
    expect($('bug-sure-steps')).toBeNull()
    expect($('bug-how-sure')!.textContent).toBe('Not rated yet')
    expect($('bug-signs')!.textContent).toBe('No words, picture or trace came with it.')
    draw(<SureAndWhy sure={null} signs={null} cause="none" why={null} />)
    expect($('bug-signs')).toBeNull()
  })
})
