/**
 * @vitest-environment jsdom
 *
 * Mushi Mushi health with no app said two things at once: "No LLM activity" with "Open setup wizard",
 * and "No apps yet" with "Add your first app" (2026-12-24).
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ hasApp: false }))
vi.mock('../lib/usePageData', async () => {
  const { EMPTY_HEALTH_STATS } = await import('../components/health/HealthStatsTypes')
  return {
    usePageData: (path: string | null) => ({
      data: !path ? null : path.includes('/health/stats') ? { ...EMPTY_HEALTH_STATS, hasAnyProject: h.hasApp } : path.includes('/health/llm') ? { totalCalls: 0 } : null,
      loading: false, isValidating: false, error: null, lastFetchedAt: null, reload: () => {},
    }),
  }
})
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ data: { projects: [] }, resolved: true, hasAnyProject: h.hasApp, error: null, activeProject: null, reload: () => {} }) }))
vi.mock('../lib/realtime', () => ({ useRealtime: () => {} }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => null }))

import { HealthPage } from './HealthPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
window.matchMedia = ((media: string) => ({ matches: false, media, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia

async function text(hasApp: boolean): Promise<string> {
  h.hasApp = hasApp
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/health'] }, createElement(HealthPage))))
  const t = host.textContent!
  act(() => root.unmount())
  return t
}

it('with no app: one message, "Add your first app"', async () => {
  const t = await text(false)
  expect(t.match(/Add your first app/g)?.length).toBeGreaterThan(0)
  expect(t).not.toContain('Open setup wizard')
  expect(t).not.toContain('No LLM activity')
})

it('with an app and no AI calls: the next step stays', async () => {
  expect(await text(true)).toContain('Open setup wizard')
})
