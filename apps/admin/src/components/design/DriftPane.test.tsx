/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/design/DriftPane.test.tsx
 * PURPOSE: An unscored deviance run reads "Not scored" with a reason — never
 *          0, which would claim a perfectly on-system codebase. A real 0 is
 *          still shown as 0.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesignActionSettingsView, DevianceRun } from '../../lib/recipeTypes'

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiFetchMutate: vi.fn() }))
vi.mock('../../lib/supabase', () => api)

import { DriftPane } from './DriftPane'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function run(overrides: Partial<DevianceRun>): DevianceRun {
  return {
    runId: 'run-1',
    status: 'pass',
    score: 12,
    scannedFiles: 40,
    scannedLines: 5000,
    matchedFiles: 40,
    truncated: false,
    commitSha: 'abcdef1234567',
    startedAt: '2026-10-01T00:00:00Z',
    completedAt: '2026-10-01T00:00:30Z',
    breakdown: [],
    counts: {},
    storedFindings: 3,
    error: null,
    ...overrides,
  }
}

describe('DriftPane', () => {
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

  const pane = (r: DevianceRun | null, settings: Partial<DesignActionSettingsView> = {}, files = 2) =>
    createElement(DriftPane, {
      projectId: 'p1',
      deviance: { latest: r, trend: [{ at: '2026-10-01T00:00:00Z', score: 40, status: 'warn' }, { at: '2026-10-05T00:00:00Z', score: null, status: 'error' }, { at: '2026-10-09T00:00:00Z', score: 22, status: 'pass' }], topFindings: [] },
      rules: [{ id: 'off_token_color', enabled: true, severity: 'warn', allowValues: [], allowFiles: [], fromManifest: true }, { id: 'off_token_font', enabled: false, severity: 'warn', allowValues: [], allowFiles: [], fromManifest: false }],
      files,
      running: false,
      onRun: vi.fn(),
      runFirst: false,
      settings: { data: { threshold: 20, failCi: false, autofix: false, autofixEnabled: true, canEdit: true, ...settings }, loading: false, error: null, reload: vi.fn() } as never,
      onRules: vi.fn(),
      notice: null,
    })
  function render(r: DevianceRun | null, settings?: Partial<DesignActionSettingsView>, files?: number) {
    act(() => {
      root.render(createElement(MemoryRouter, null, pane(r, settings, files)))
    })
  }
  const button = (text: string) => Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.trim() === text).at(-1)

  it('renders score: null as "Not scored" with the reason, not 0', () => {
    render(run({ score: null, scannedFiles: 0, matchedFiles: 0 }))
    const score = container.querySelector('[data-testid="deviance-score"]')
    expect(score?.textContent).toContain('Not scored')
    expect(score?.textContent).toContain('matched no files')
    expect(score?.textContent).not.toMatch(/\b0\b/)
  })

  it('renders "Not scored" when there is no run at all', () => {
    render(null)
    expect(container.querySelector('[data-testid="deviance-score"]')?.textContent).toContain('Not scored')
  })

  it('still shows a genuine 0 as 0', () => {
    render(run({ score: 0 }))
    const score = container.querySelector('[data-testid="deviance-score"]')
    expect(score?.textContent).toContain('0')
    expect(score?.textContent).not.toContain('Not scored')
  })

  it('warns when the scan was truncated', () => {
    render(run({ truncated: true }))
    expect(container.textContent).toContain('The scan stopped early at its size limit')
  })

  it('draws the last checks, and says how many ended without a score', () => {
    render(run({}))
    expect(container.querySelectorAll('[data-testid="drift-trend"] [data-check="scored"]')).toHaveLength(2)
    expect(container.textContent).toContain('1 check without a score')
  })

  it('says how many rules are on and what a high score does', () => {
    render(run({}))
    expect(container.textContent).toContain('1 of 2 rules is on. 1 comes from your mushi.recipe.json.')
    expect(container.textContent).toContain('Nothing happens by itself when the score rises.')
    render(run({}), { failCi: true, autofix: true, autofixEnabled: false })
    expect(container.textContent).toContain('Above 20, your CI check fails and a fix starts for new drift.')
    expect(container.textContent).toContain('Autofix is off for this app, so no fix starts.')
  })

  it('sends findings only after a yes, and only for people who may', async () => {
    render(run({}), { canEdit: false })
    expect(button('Send findings to agent')).toBeUndefined()
    render(run({}), {}, 0)
    expect(button('Send findings to agent')).toBeUndefined()
    api.apiFetchMutate.mockResolvedValue({ ok: true, data: { action: 'dispatched', sent: [{ file: 'a', reportId: 'r', findings: 1, dispatchId: 'd', refused: null }], remainingFiles: 3 } })
    render(run({}))
    act(() => button('Send findings to agent')!.click())
    expect(api.apiFetchMutate).not.toHaveBeenCalled()
    await act(async () => {
      button('Send findings')!.click()
      await Promise.resolve()
    })
    expect(api.apiFetchMutate).toHaveBeenCalledWith('/v1/admin/projects/p1/design/dispatch-findings', { method: 'POST', body: JSON.stringify({ maxFiles: 5 }) })
    expect(container.textContent).toContain('Sent 1 file to the agent. 3 more files left.')
  })
})
