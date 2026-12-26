/**
 * @vitest-environment jsdom
 */

/** Health > Wasted check time (ADR 0162): the open app and all apps on one page, and what it says when one of them is missing. */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ project: 'p1' as string | null, ci: null as unknown, ciError: null as string | null, apps: null as unknown }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: path?.includes('/orgs/') ? state.apps : path ? state.ci : null, loading: false, error: path?.includes('/orgs/') ? null : state.ciError, reload: vi.fn() }),
}))
vi.mock('../lib/supabase', () => ({ apiFetchMutate: vi.fn() }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('../lib/fixGate', () => ({ useMayChangeApp: () => () => true }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => state.project }))
vi.mock('../components/OrgSwitcher', () => ({ useActiveOrgId: () => 'o1' }))
vi.mock('../components/NoAppState', () => ({ NoAppState: () => createElement('p', null, 'Choose an app') }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ title }: { title: string }) => createElement('h1', null, title) }))

import { CheckTimePage } from './CheckTimePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const app = (n: number) => ({ projectId: `p${n}`, name: `App ${n}`, slug: `app-${n}`, enabled: true, connected: true, mayChange: true, running: null, restUntil: null, failed: null, look: null, finds: 0, machineHoursWeek: 0 })
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  window.sessionStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  Object.assign(state, { project: 'p1', ciError: null, ci: { enabled: false, look: null, failedAt: null, finds: [], rules: [], connected: true, running: null }, apps: { apps: [app(1), app(2)] } })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const render = () => act(() => root.render(createElement(MemoryRouter, null, createElement(CheckTimePage))))

describe('Wasted check time', () => {
  it('has the open app, all apps, and one filled button', () => {
    render()
    expect(host.querySelector('[data-testid="mushi-page-check-time"] h1')!.textContent).toBe('Wasted check time')
    expect(host.querySelectorAll('[data-app]')).toHaveLength(2)
    expect([...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent)).toEqual(['Check now'])
  })
  it('without an open app the list of all apps is still there', () => {
    state.project = null
    render()
    expect(host.textContent).toContain('Choose an app')
    expect(host.querySelectorAll('[data-app]')).toHaveLength(2)
  })
  it('a server without it says so', () => {
    Object.assign(state, { ci: null, ciError: 'No such route. (NOT_FOUND)', apps: null })
    render()
    expect(host.textContent).toContain('This server cannot look at your checks yet')
  })
})
