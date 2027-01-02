/**
 * FILE: apps/admin/src/components/settings/panelLoadErrors.test.tsx
 * PURPOSE: A panel that could not read its data says so as every page does: in plain words, with Retry.
 *          These seven wrote "Failed to fetch (host) NETWORK_ERROR" themselves. The raw words stay in Details.
 */
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'

const LOST = { code: 'NETWORK_ERROR', message: 'Failed to fetch (shop.test)' }
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))
vi.mock('../../lib/supabase', async (original) => ({ ...(await original<object>()), apiFetch: async () => ({ ok: false, error: LOST }) }))
vi.mock('../../lib/useEntitlements', async (original) => ({ ...(await original<object>()), isByokLocked: () => false }))
vi.mock('../ProjectSwitcher', async (original) => ({ ...(await original<object>()), useActiveProjectId: () => 'p1' }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: null, loading: false, error: `${LOST.message} (${LOST.code})`, reload: () => {} }),
}))

import { McpAccountKeysList } from '../mcp/McpAccountKeysList'
import { McpConnectedApps } from '../mcp/McpConnectedApps'
import { AutofixModePanel } from './AutofixModePanel'
import { BrowserbasePanel } from './BrowserbasePanel'
import { ByokPanel } from './ByokPanel'
import { FirecrawlPanel } from './FirecrawlPanel'
import { GeneralPanel } from './GeneralPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it.each(Object.entries({ AutofixModePanel, BrowserbasePanel, ByokPanel, FirecrawlPanel, GeneralPanel, McpAccountKeysList, McpConnectedApps }))('%s', async (_, Panel) => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Panel as unknown as ComponentType<{ projectId: string }>, { projectId: 'p1' }))))
  const alert = host.querySelector('[role="alert"]')!
  alert.querySelector('details')?.remove()
  expect(alert.textContent).toMatch(/^Couldn't load .*Check your internet connection\..*Retry$/)
  act(() => root.unmount())
  host.remove()
})
