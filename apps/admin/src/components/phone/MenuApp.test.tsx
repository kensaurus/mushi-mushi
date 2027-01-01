/**
 * @vitest-environment jsdom
 */

/** ADR 0176: a phone's menu names the app under its team; pressing it shuts the menu and opens the header's one app list. */

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ mode: 'single', openList: vi.fn() }))
vi.mock('../../lib/projectScope', () => ({ useProjectScopeMode: () => mocks.mode, requestOpenProjectSwitcher: mocks.openList }))
vi.mock('../../lib/useProjectSnapshots', () => ({ useProjectSnapshots: () => ({ byId: new Map() }) }))

import type { SetupProject } from '../../lib/useSetupStatus'
import { MenuApp } from './MenuApp'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('names the app, or all of them, and opens the one list of apps', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const shut = vi.fn()
  const draw = (app: SetupProject | null) => act(() => root.render(<MenuApp app={app} onOpen={shut} />))
  draw({ project_id: 'p1', project_name: 'Little Shop', project_slug: 'shop', steps: [] } as unknown as SetupProject)
  const line = host.querySelector<HTMLButtonElement>('[data-testid="menu-app"]')!
  expect(line.textContent).toContain('Little Shop')
  act(() => line.click())
  expect([shut.mock.calls.length, mocks.openList.mock.calls.length]).toEqual([1, 1])
  mocks.mode = 'all'
  draw({ project_id: 'p1', project_name: 'Little Shop', project_slug: 'shop', steps: [] } as unknown as SetupProject)
  expect(host.textContent).toContain('All apps')
  draw(null)
  expect(host.textContent).toBe('')
  act(() => root.unmount())
})
