/**
 * FILE: apps/admin/src/components/NoTeam.test.tsx
 * PURPOSE: Without a connection, All apps told a person with a team to pick one. "No team" is said
 *          only after the teams were read, and Retry opens the team.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'

const read = { data: null as unknown, loading: false, error: null as string | null, reload: vi.fn() }
vi.mock('../lib/usePageData', () => ({ usePageData: () => ({ ...read }) }))

import { getActiveOrgIdSnapshot } from '../lib/activeOrg'
import { NoTeam } from './NoTeam'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const TEAM = '00000000-0000-4000-8000-000000000002'

it('says no team only when the teams were read, and opens the team after a failed read', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const draw = (now: Partial<typeof read>) => {
    Object.assign(read, { data: null, loading: false, error: null }, now)
    return act(async () => root.render(createElement(MemoryRouter, { key: 'one' }, createElement(NoTeam, null, 'No team selected'))))
  }
  await draw({ loading: true })
  expect(host.textContent).not.toContain('No team selected')
  await draw({ data: { organizations: [] } })
  expect(host.textContent).toBe('No team selected')
  await draw({ error: 'Failed to fetch (shop.test) (NETWORK_ERROR)' })
  expect(host.textContent).toMatch(/^Couldn't load your teams.*Retry$/)
  expect(getActiveOrgIdSnapshot()).toBeNull()
  await draw({ data: { organizations: [{ id: '00000000-0000-4000-8000-000000000003', role: 'guest' }, { id: TEAM, role: 'owner' }] } })
  expect(getActiveOrgIdSnapshot()).toBe(TEAM)
  act(() => root.unmount())
  host.remove()
})
