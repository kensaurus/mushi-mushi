/**
 * @vitest-environment jsdom
 */

/**
 * Whose voice the promise numbers test (owner's console audit, 2026-12-16): the baseline app and why,
 * the builders line on Mushi Mushi's own app, and the owner's pick on Promises.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BaselineAnswer } from '../../lib/northStar'

const api = vi.hoisted(() => ({ calls: [] as Array<{ path: string; body: unknown }> }))
vi.mock('../../lib/supabase', () => ({
  apiFetch: vi.fn(async (path: string, init?: { body?: string }) => {
    api.calls.push({ path, body: init?.body ? JSON.parse(init.body) : null })
    return { ok: true, data: {} }
  }),
}))
const self = vi.hoisted(() => ({ id: '' }))
vi.mock('../../lib/projectMushiEnv', () => ({ isMushiSelfProject: (id: string | null) => Boolean(id) && id === self.id }))

import { NorthStarLine } from './NorthStarLine'
import { baselineLine } from '../../lib/northStar'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SELF = '10000000-0000-4000-8000-000000000001'
const GLOT = '10000000-0000-4000-8000-000000000002'
const answer: BaselineAnswer = {
  baseline: { projectId: GLOT, name: 'glot.it', userReports: 37, why: 'most_user_reports' },
  isThis: false,
  canSet: true,
  apps: [{ projectId: GLOT, name: 'glot.it', userReports: 37 }, { projectId: SELF, name: 'mushi-mushi', userReports: 1 }],
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  api.calls = []
  self.id = SELF
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe('NorthStarLine', () => {
  it("on Mushi Mushi's own app: says its users are its builders, then names the baseline and why", async () => {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(NorthStarLine, { projectId: SELF, baseline: answer }))))
    expect(q('north-star-builders')!.textContent).toBe("This app's users are its builders, so these numbers test Mushi Mushi, not your users.")
    expect(q('north-star-baseline')!.textContent).toContain('Your north-star baseline is glot.it, because it has the most, 37 reports from its users in 30 days.')
    expect(q('north-star-baseline')!.querySelector('a')!.getAttribute('href')).toBe(`/promises?project=${GLOT}`)
    // Home shows no picker.
    expect(q('north-star-picker')).toBeNull()
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('on the baseline app itself, and when the owner chose it', () => {
    expect(baselineLine({ ...answer, isThis: true })).toBe('Your north-star baseline: this app, because it has the most, 37 reports from its users in 30 days.')
    expect(baselineLine({ ...answer, baseline: { ...answer.baseline!, why: 'owner_chose' } })).toBe("Your north-star baseline is glot.it, because you chose it. This app's numbers count its own reports.")
    expect(baselineLine({ ...answer, baseline: null })).toMatch(/^No app has reports from its users/)
    expect(baselineLine(null)).toBeNull()
  })

  it('on Promises the owner picks another app, or lets the data pick', async () => {
    self.id = ''
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(NorthStarLine, { projectId: GLOT, baseline: answer, editable: true }))))
    expect(q('north-star-builders')).toBeNull()
    // The pick sits in a drawer (IA rule 5): nothing to fill in on the page itself.
    expect(q('north-star-select')).toBeNull()
    await act(async () => q('north-star-change')!.click())
    const select = document.body.querySelector('[data-testid="north-star-select"]') as HTMLSelectElement
    await act(async () => {
      select.value = SELF
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => (document.body.querySelector('[data-testid="north-star-save"]') as HTMLElement).click())
    expect(api.calls).toEqual([{ path: `/v1/admin/projects/${GLOT}/north-star-baseline`, body: { baselineProjectId: SELF } }])
  })

  it('no picker for someone who is not the owner', async () => {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(NorthStarLine, { projectId: GLOT, baseline: { ...answer, canSet: false }, editable: true }))))
    expect(q('north-star-change')).toBeNull()
  })
})
