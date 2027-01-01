/**
 * @vitest-environment jsdom
 */

/**
 * Home's first line (owner's review r5, 2026-12-17): open security findings, how sure, what is being
 * done, one link. Never red and never "real" until someone rated them; never silent when unread.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { comprehensionProblems } from '../../lib/comprehension'
import { SecurityLine } from './SecurityLine'
import { parseSecurityFixState, SECURITY_FIX_STATE_WORDS, securityEvidence, securityNeeds, securitySteps, securityUnit, type SecurityLineData } from '../../lib/securityLine'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Mushi Mushi's own app on 2026-12-17. */
const LIVE: SecurityLineData = { open: 30, reproduced: 0, verified: 0, suspected: 0, notRated: 30, held: 25, beingFixed: 0, fixWaiting: 3, waitingForRelease: 0, notStarted: 2 }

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
const render = (data: SecurityLineData | null, error: string | null = null) =>
  act(async () => root.render(createElement(MemoryRouter, null, createElement(SecurityLine, { projectId: 'p1', read: { data, error } }))))

describe('Home security line', () => {
  it('says how many, that they are not rated, what is being done, and opens the same rows worst first', async () => {
    await render(LIVE)
    expect(container.querySelector('h2')!.textContent).toBe('Possible security problems')
    expect(container.textContent).toContain('30open, not rated yet')
    // What is being done and the caution are behind the (i), and read by a screen reader.
    expect(container.querySelector('button')!.getAttribute('aria-label')).toBe('3 fixes wait for a merge, 2 not started, 25 held on purpose. Not rated yet, so some may be false alarms')
    expect(container.querySelector('[data-testid="stacked-share-bar"]')!.getAttribute('aria-label')).toBe('How sure they are: not rated 30')
    expect(container.querySelector('[data-testid="home-security-line"] a')!.getAttribute('href')).toBe('/reports?project=p1&risk_kind=security&status=unresolved&sort=severity&dir=desc')
  })

  it('is never red before someone rated a finding, and is once one was checked', async () => {
    await render(LIVE)
    expect(container.querySelector('[data-testid="home-security-line"] svg')!.getAttribute('data-tone')).toBe('warn')
    expect(container.innerHTML).not.toMatch(/danger|st-failed|part-red/)
    await render({ ...LIVE, suspected: 10, notRated: 20 })
    expect(container.querySelector('[data-testid="home-security-line"] svg')!.getAttribute('data-tone')).toBe('warn')
    await render({ ...LIVE, verified: 1, notRated: 29 })
    expect(container.querySelector('[data-testid="home-security-line"] svg')!.getAttribute('data-tone')).toBe('danger')
  })

  it('shows a measured 0 when none is open, a busy tile while reading, and says so when they could not be read', async () => {
    await render({ ...LIVE, open: 0, notRated: 0, held: 0, fixWaiting: 0, notStarted: 0 })
    expect(container.querySelector('[data-testid="home-security-clear"]')!.textContent).toContain('0open')
    await render(null)
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(container.textContent).not.toMatch(/\d/)
    await render(null, 'boom')
    expect(container.textContent).toContain('—Could not be read just now. There may be some open.')
  })

  it('says what it cannot count yet: audit filings nobody sorted, linked, and never a quiet 0', async () => {
    await render({ ...LIVE, open: 11, notRated: 11, held: 9, fixWaiting: 0, notStarted: 2, unsorted: 7 })
    const more = container.querySelector('[data-testid="home-security-unsorted"]')!
    expect(more.textContent).toBe('+ 7 filed by audits, not sorted yet')
    expect(more.getAttribute('href')).toBe('/reports?project=p1&audit_filed=unsorted&status=unresolved')
    await render({ ...LIVE, open: 0, notRated: 0, held: 0, fixWaiting: 0, notStarted: 0, unsorted: 4 })
    const only = container.querySelector('[data-testid="home-security-unsorted-only"]')!.textContent
    expect(only).toContain('—None counted yet')
    expect(only).toContain('+ 4 filed by audits, not sorted yet')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('words one finding as one, and the levels once they exist', () => {
    const one = { ...LIVE, open: 1, notRated: 1, held: 0, notStarted: 0, fixWaiting: 1 }
    expect(securityUnit(one)).toBe('open, not rated yet')
    expect(securityUnit({ ...LIVE, reproduced: 3, notRated: 0, verified: 27 })).toBe('open, 3 reproduced')
    expect(securityEvidence(one)).toBe('Not rated yet, so it may be a false alarm.')
    expect(securitySteps(one).map((s) => s.label)).toEqual(['1 fix waits for a merge'])
    expect(securityEvidence({ ...LIVE, reproduced: 3, verified: 20, suspected: 1, notRated: 6 })).toBe('3 reproduced · 20 read against the code by a second model · 1 only suspected · 6 not rated yet')
  })

  it('puts the steps a person can take in Needs you, most serious first, each opening exactly its own rows', () => {
    // mushi-mushi live 2026-12-19: 32 open, 3 fixes written, 20 high-severity with no fix started (review J2).
    const d: SecurityLineData = { ...LIVE, open: 32, fixWaiting: 3, notStarted: 27, notStartedHigh: 20, notStartedCritical: 0 }
    const rows = securityNeeds(d, 'p1')
    expect(rows.map((r) => [r.id, r.count, r.unit])).toEqual([
      ['security_high_not_started', 20, 'problems'],
      ['security_fixes_waiting', 3, 'fixes'],
    ])
    expect(rows[0]!.text).toBe('Start the high-severity security problems nobody has started')
    expect(rows[0]!.action.to).toBe('/reports?project=p1&risk_kind=security&status=unresolved&fix_state=not_started&severity=high&sort=severity&dir=desc')
    expect(rows[1]!.text).toBe('Merge the security fixes that are ready')
    expect(rows[1]!.action.to).toBe('/reports?project=p1&risk_kind=security&status=unresolved&fix_state=fix_waiting&sort=severity&dir=desc')
    // One is said as one, and the button says what opens (2026-12-25: "findings", "1 finding", "Open").
    expect(rows.map((r) => r.action.label)).toEqual(['Open the problems', 'Open the fixes'])
    expect(securityNeeds({ ...d, notStartedHigh: 1, fixWaiting: 1 }, 'p1').map((r) => [r.text, r.action.label])).toEqual([
      ['Start the high-severity security problem nobody has started', 'Open the problem'],
      ['Merge the security fix that is ready', 'Open the fix'],
    ])
    // Critical leads when there is one.
    expect(securityNeeds({ ...d, notStartedCritical: 1 }, 'p1')[0]).toMatchObject({ id: 'security_critical_not_started', count: 1, unit: 'problem' })
    expect(securityNeeds({ ...d, notStartedCritical: 1 }, 'p1')[0]!.action.to).toContain('fix_state=not_started&severity=critical')
  })

  it('the landing list says what the row said', () => {
    const to = securityNeeds({ ...LIVE, notStartedHigh: 0 }, 'p1')[0]!.action.to
    const state = parseSecurityFixState(new URLSearchParams(to.split('?')[1]).get('fix_state'))
    expect(state).toBe('fix_waiting')
    expect(SECURITY_FIX_STATE_WORDS[state as 'fix_waiting']).toBe('security fixes ready to merge')
    expect(parseSecurityFixState('made-up')).toBe('')
  })

  it('with nothing higher, the remaining new findings; with nothing at all, no row', () => {
    // An older server sends no severity split: the plain row, as before.
    expect(securityNeeds({ ...LIVE, fixWaiting: 0 }, 'p1')).toMatchObject([{ id: 'security_not_started', count: 2, unit: 'problems' }])
    expect(securityNeeds({ ...LIVE, fixWaiting: 0 }, 'p1')[0]!.action.to).toContain('fix_state=not_started')
    expect(securityNeeds({ ...LIVE, fixWaiting: 0, notStarted: 0 }, 'p1')).toEqual([])
    expect(securityNeeds(null, 'p1')).toEqual([])
  })
})
