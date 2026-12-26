/**
 * @vitest-environment jsdom
 *
 * "Run judge now" used to leave a green receipt and one reload 30 seconds later. The page now counts
 * the new grades until all bugs it sent are graded, and says how many are in when the rest never come.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ grades: 5, reload: vi.fn() }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null, has: () => true }) }))
vi.mock('../components/ProjectSwitcher', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useActiveProjectId: () => 'p1' }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path === '/v1/admin/judge/stats' ? { hasAnyProject: true, projectId: 'p1', totalEvaluations: state.grades, ungradedReports: 3 } : null,
    loading: false, error: null, errorCode: null, reload: state.reload, lastFetchedAt: null, isValidating: false,
  }),
}))
vi.mock('../lib/supabase', async (orig) => ({ ...(await orig<Record<string, unknown>>()), apiFetch: async () => ({ ok: true, data: { dispatched: 1, eligible: 3 } }) }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }), useRealtime: () => undefined }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ title, children }: { title: string; children?: ReactNode }) => createElement('div', null, title, children) }))

import { JudgePage } from './JudgePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers()
  state.grades = 5
  state.reload.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const render = () => act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/judge'] }, createElement(JudgePage))))
const press = (label: string) => act(async () => [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === label).pop()!.click())
const line = () => host.querySelector('[data-testid="judge-run"]')!.textContent

describe('Run judge now', () => {
  it('counts the new grades until every bug it sent is graded', async () => {
    await render()
    await press('Run judge now')
    await press('Run judge')
    expect(line()).toContain('Grading now: 0 of 3 done.')
    await act(async () => void vi.advanceTimersByTime(10_000))
    expect(state.reload).toHaveBeenCalled()
    state.grades = 7
    await render()
    expect(line()).toContain('Grading now: 2 of 3 done.')
    state.grades = 8
    await render()
    expect(line()).toContain('3 new grades are in.')
  })

  it('says how many are in when the rest do not come', async () => {
    await render()
    await press('Run judge now')
    await press('Run judge')
    state.grades = 6
    await render()
    await act(async () => void vi.advanceTimersByTime(10 * 60_000))
    expect(line()).toContain('1 of 3 graded after 10 minutes.')
  })
})
