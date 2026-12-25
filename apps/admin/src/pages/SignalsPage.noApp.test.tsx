/**
 * @vitest-environment jsdom
 *
 * Signals with no app says so once; "All apps" still reads the other teams' signals when the team
 * in view has no app of its own.
 */

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ scope: 'project' }))
vi.mock('../lib/usePageData', () => ({ usePageData: () => ({ data: { openSignals: 12 }, loading: false, error: null, reload: () => {} }) }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ data: { projects: [] }, resolved: true, hasAnyProject: false, error: null, activeProject: null, reload: () => {} }) }))
vi.mock('../lib/projectScope', async (real) => ({ ...(await real<object>()), useProjectScopeMode: () => h.scope }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => null }))
vi.mock('../components/reports/SignalsList', () => ({ SignalsList: () => createElement('p', null, 'the list') }))

import { SignalsPage } from './SignalsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

window.matchMedia = ((media: string) => ({ matches: false, media, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia

function text(scope: string): string {
  h.scope = scope
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(MemoryRouter, null, createElement(SignalsPage))))
  const t = host.textContent!
  act(() => root.unmount())
  return t
}

it('no number on the tab beside "No apps yet"', () => {
  expect(text('project')).not.toContain('12')
  expect(text('all')).toContain('12')
})

it('says "No apps yet" for one team, and lists for all apps', () => {
  expect(text('project')).toContain('No apps yet')
  expect(text('project')).not.toContain('the list')
  expect(text('all')).toContain('the list')
  expect(text('all')).not.toContain('No apps yet')
})
