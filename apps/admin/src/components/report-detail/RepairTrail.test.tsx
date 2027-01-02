/**
 * @vitest-environment jsdom
 */

/**
 * The bug page's repair line (docs/experience/repair.md): who noticed it, how it was fixed and who
 * decided, when it reached the code and the app, and whether the reporter was told. Words and
 * marks only, never the view's codes; hidden while the report is open.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { RepairTrail } from './RepairTrail'
import type { ReportRepairView } from './types'
import { comprehensionProblems } from '../../lib/comprehension'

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

function render(repair: ReportRepairView | null | undefined) {
  act(() => root.render(createElement(RepairTrail, { repair, timeZone: 'UTC' })))
}
const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`)

const AI_FIX: ReportRepairView = {
  initiator: 'user',
  repairer: 'agent',
  path: 'agent_fix',
  timing: 'later',
  visibility: 'narrated',
  decided_by: 'person',
  shipped_at: '2026-12-01T10:00:00Z',
  live_at: '2026-12-02T12:00:00Z',
  repaired_at: '2026-12-02T12:00:00Z',
  told_merged_at: '2026-12-01T10:05:00Z',
  told_fixed_at: '2026-12-02T12:10:00Z',
}

const CODES = /\b(agent_fix|owner_fix|narrated|acknowledged|silent|end_user|fold_agent|mushi_policy|later|never)\b/

describe('RepairTrail', () => {
  it('says who noticed, how it was fixed, when, and that the reporter heard each step', () => {
    render(AI_FIX)
    expect(byTestId('repair-noticed')!.textContent).toContain('A user')
    expect(byTestId('repair-fixed')!.textContent).toContain('An AI fix · merged by a person')
    const steps = Array.from(byTestId('repair-when')!.querySelectorAll('[data-step]')).map((s) => [s.getAttribute('data-step'), s.getAttribute('data-done'), s.textContent])
    expect(steps).toEqual([
      ['In the code', 'true', '● In the code 1 Dec'],
      ['In the app', 'true', '● In the app 2 Dec'],
    ])
    expect(byTestId('repair-told')!.querySelector('dd')!.textContent).toBe('●● Told each step')
    expect(container.textContent).not.toMatch(CODES)
    expect(comprehensionProblems(container)).toEqual([])
  })

  // R4-2: a console merge nobody verified never reads as a person's.
  it('says whether the person who merged was verified', () => {
    render({ ...AI_FIX, decided_evidence: 'person_verified' })
    expect(byTestId('repair-fixed')!.textContent).toContain('merged by a person (verified)')
    render({ ...AI_FIX, decided_by: 'external', decided_evidence: 'console_unverified' })
    expect(byTestId('repair-fixed')!.textContent).toContain('merged in the console (not verified)')
    // Stored before the check existed: also not verified.
    render({ ...AI_FIX, decided_by: 'person', decided_evidence: 'console_session' })
    expect(byTestId('repair-fixed')!.textContent).toContain('merged in the console (not verified)')
    render({ ...AI_FIX, decided_by: 'person', decided_evidence: 'github_login' })
    expect(byTestId('repair-fixed')!.textContent).toContain('merged by a GitHub account')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it("says an agent's own account merged it, never a person", () => {
    render({ ...AI_FIX, decided_by: 'agent', decided_evidence: 'agent_account' })
    expect(byTestId('repair-fixed')!.textContent).toContain('merged by an agent account (Claude)')
    expect(byTestId('repair-fixed')!.textContent).not.toContain('by a person')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('marks a fix not seen in the app yet, and a reporter told once or not at all', () => {
    render({ ...AI_FIX, live_at: null, visibility: 'acknowledged', decided_by: 'fold_agent' })
    expect(byTestId('repair-fixed')!.textContent).toContain('shipped in a batch')
    const app = byTestId('repair-when')!.querySelector('[data-step="In the app"]')!
    expect(app.getAttribute('data-done')).toBe('false')
    expect(app.getAttribute('title')).toBe('Mushi Mushi has not seen a production deploy with the fix.')
    expect(byTestId('repair-told')!.querySelector('dd')!.textContent).toBe('●○ Told once')

    render({ ...AI_FIX, visibility: 'silent' })
    expect(byTestId('repair-told')!.querySelector('dd')!.textContent).toBe('○○ Not told')
    expect(byTestId('repair-told')!.querySelector('dd')!.className).toContain('text-warn')
  })

  it('a fix marked by the team and a close without a fix read in words with their day', () => {
    render({ ...AI_FIX, initiator: 'owner', repairer: 'owner', path: 'owner_fix', visibility: null, decided_by: null, shipped_at: null, live_at: null, repaired_at: '2026-12-03T09:00:00Z', told_merged_at: null, told_fixed_at: null })
    expect(byTestId('repair-noticed')!.textContent).toContain('Your team')
    expect(byTestId('repair-fixed')!.textContent).toContain('Closed by your team')
    expect(byTestId('repair-when')!.textContent).toBe('When3 Dec')
    // Nobody to tell on the team's own report.
    expect(byTestId('repair-told')).toBeNull()

    render({ ...AI_FIX, path: 'none', repairer: null, timing: 'never', visibility: 'acknowledged', decided_by: null, repaired_at: null })
    expect(byTestId('repair-fixed')!.textContent).toContain('Closed without a fix')
    expect(byTestId('repair-when')!.textContent).toContain('Date not recorded')
    expect(byTestId('repair-told')!.querySelector('dd')!.textContent).toBe('● Told')
    expect(container.textContent).not.toMatch(CODES)
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('says who was asked if the fix works, or that nobody was and why', () => {
    const asked = (over: Partial<ReportRepairView>) => (render({ ...AI_FIX, ...over }), byTestId('repair-asked')?.textContent ?? null)
    expect(asked({})).toBe('Asked the person who reported it')
    expect(asked({ initiator: null, visibility: null })).toBe('Asked the person who reported it')
    expect(asked({ initiator: 'owner', visibility: null })).toBe('Asked your teammate who reported it')
    // Merged, not in the app yet: nobody was asked so far.
    expect(asked({ visibility: 'acknowledged', told_fixed_at: null })).toBeNull()
    expect(asked({ initiator: 'agent', visibility: null, told_merged_at: null, told_fixed_at: null })).toBe('Filed by an agent, so nobody was asked')
    // Older rows were sent to the agent's own device: still no person.
    expect(asked({ initiator: 'agent', visibility: null })).toBe('Filed by an agent, so nobody was asked')
    expect(asked({ initiator: 'system', visibility: null, told_fixed_at: null })).toBe('Found by an automatic check, so nobody was asked')
    // Closed without a fix: there is nothing to try.
    expect(asked({ initiator: 'agent', path: 'none', visibility: null })).toBeNull()
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('leaves out who noticed when the report has no reporter kind', () => {
    render({ ...AI_FIX, initiator: null, visibility: null, told_merged_at: null, told_fixed_at: null })
    expect(byTestId('repair-noticed')).toBeNull()
    expect(byTestId('repair-told')).toBeNull()
    expect(byTestId('repair-fixed')).not.toBeNull()
  })

  it('is hidden while the report is open, with no row, or with a path it does not know', () => {
    render({ ...AI_FIX, path: null, repairer: null, timing: null, visibility: null })
    expect(byTestId('repair-trail')).toBeNull()
    render(null)
    expect(byTestId('repair-trail')).toBeNull()
    render(undefined)
    expect(byTestId('repair-trail')).toBeNull()
    render({ ...AI_FIX, path: 'guided' })
    expect(byTestId('repair-trail')).toBeNull()
  })
})
