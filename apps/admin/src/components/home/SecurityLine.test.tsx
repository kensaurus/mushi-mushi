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
import { securityEvidence, securityHeadline, securitySteps, type SecurityLineData } from '../../lib/securityLine'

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
    expect(container.querySelector('h2')!.textContent).toBe('30 security findings are open on this app')
    expect(container.querySelector('[data-testid="home-security-evidence"]')!.textContent).toBe('Not rated yet, so some may be false alarms.')
    expect([...container.querySelectorAll('[data-testid="status-pill"]')].map((e) => e.textContent)).toEqual(['3 fixes wait for a merge', '2 not started', '25 held on purpose'])
    expect(container.querySelector('[data-testid="home-security-open"]')!.getAttribute('href')).toBe('/reports?project=p1&risk_kind=security&status=unresolved&sort=severity&dir=desc')
  })

  it('is never red before someone rated a finding, and is once one was checked', async () => {
    await render(LIVE)
    expect(container.querySelector('[data-testid="home-security-line"]')!.getAttribute('data-tone')).toBe('warn')
    expect(container.innerHTML).not.toMatch(/danger|st-failed/)
    await render({ ...LIVE, suspected: 10, notRated: 20 })
    expect(container.querySelector('[data-testid="home-security-line"]')!.getAttribute('data-tone')).toBe('warn')
    await render({ ...LIVE, verified: 1, notRated: 29 })
    expect(container.querySelector('[data-testid="home-security-line"]')!.getAttribute('data-tone')).toBe('danger')
  })

  it('shows nothing when none is open, and says so when they could not be read', async () => {
    await render({ ...LIVE, open: 0, notRated: 0, held: 0, fixWaiting: 0, notStarted: 0 })
    expect(container.textContent).toBe('')
    await render(null)
    expect(container.textContent).toBe('')
    await render(null, 'boom')
    expect(container.textContent).toContain('Could not read this app’s security findings')
  })

  it('says what it cannot count yet: audit filings nobody sorted, linked, and never a quiet 0', async () => {
    await render({ ...LIVE, open: 11, notRated: 11, held: 9, fixWaiting: 0, notStarted: 2, unsorted: 7 })
    const more = container.querySelector('[data-testid="home-security-unsorted"]')!
    expect(more.textContent).toBe('+ 7 filed by audits, not sorted yet')
    expect(more.getAttribute('href')).toBe('/reports?project=p1&audit_filed=unsorted&status=unresolved')
    await render({ ...LIVE, open: 0, notRated: 0, held: 0, fixWaiting: 0, notStarted: 0, unsorted: 4 })
    expect(container.querySelector('[data-testid="home-security-unsorted-only"]')!.textContent).toBe('◷ Security findings: none counted yet+ 4 filed by audits, not sorted yet')
    // Not read, or an older server: nothing is claimed either way.
    await render({ ...LIVE, open: 0, notRated: 0, held: 0, fixWaiting: 0, notStarted: 0, unsorted: null })
    expect(container.textContent).toBe('')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('words one finding as one, and the levels once they exist', () => {
    const one = { ...LIVE, open: 1, notRated: 1, held: 0, notStarted: 0, fixWaiting: 1 }
    expect(securityHeadline(one)).toBe('1 security finding is open on this app')
    expect(securityEvidence(one)).toBe('Not rated yet, so it may be a false alarm.')
    expect(securitySteps(one).map((s) => s.label)).toEqual(['1 fix waits for a merge'])
    expect(securityEvidence({ ...LIVE, reproduced: 3, verified: 20, suspected: 1, notRated: 6 })).toBe('3 reproduced · 20 read against the code by a second model · 1 only suspected · 6 not rated yet')
  })
})
