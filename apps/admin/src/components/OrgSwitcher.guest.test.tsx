/**
 * @vitest-environment jsdom
 *
 * Review r5 (2026-12-10). The viewer account of a signed-in Screens check is on its own empty
 * Personal team and was given one app (P1) in team Acme, which GET /v1/org lists as a guest
 * team. A fresh browser opens on Acme, not on the empty Personal team (the 2026-12-10 run judged
 * every page of an empty workspace), and the switcher shows Acme read only: no team page, no
 * team-wide app list.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PERSONAL = '450e6ba8-cf2b-4841-bb38-08141e1ebe77'
const ACME = '542b34e0-019e-41fe-b900-7b637717bb86'
const P1 = '6f1c2d3e-4a5b-4c6d-8e7f-8091a2b3c4d5'

const { readProjectDirectory, orgs } = vi.hoisted(() => ({
  readProjectDirectory: vi.fn(),
  // One object per test, as usePageData keeps its answer stable between renders.
  orgs: { data: { organizations: [] as Array<Record<string, unknown>> } },
}))

vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: orgs.data, loading: false, error: null, reload: () => {} }),
}))
vi.mock('../lib/crossTeamProject', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readProjectDirectory,
}))
vi.mock('../lib/useCreateOrganization', () => ({ useCreateOrganization: () => ({ create: vi.fn(), creating: false }) }))
vi.mock('../lib/env', async (orig) => ({ ...(await orig<Record<string, unknown>>()), checkEnv: () => ({ mode: 'cloud' }) }))

import { OrgSwitcher } from './OrgSwitcher'
import { getActiveOrgIdSnapshot, setActiveOrgIdSnapshot } from '../lib/activeOrg'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const personal = { id: PERSONAL, slug: 'personal', name: 'Personal workspace', plan_id: 'free_cloud', role: 'owner', is_personal: true }
const guest = { id: ACME, slug: null, name: 'Acme', plan_id: null, billing_mode: null, is_personal: false, created_at: null, role: 'guest' }

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  window.localStorage.clear()
  readProjectDirectory.mockReset()
  readProjectDirectory.mockResolvedValue({
    status: 'ok',
    directory: {
      teams: [
        { id: PERSONAL, name: 'Personal workspace', role: 'owner', isPersonal: true },
        { id: ACME, name: 'Acme', role: 'guest', isPersonal: false },
      ],
      projects: [{ id: P1, name: 'checked app', organizationId: ACME }],
    },
  })
  orgs.data = { organizations: [personal, guest] }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render(path = '/') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(OrgSwitcher)))
  })
  // The directory read resolves after the first effect.
  await act(async () => {
    await Promise.resolve()
  })
}

describe('a fresh viewer account with an app shared from another team', () => {
  it('opens on the guest team that has the app, not on its empty Personal team', async () => {
    await render()
    expect(readProjectDirectory).toHaveBeenCalledTimes(1)
    expect(getActiveOrgIdSnapshot()).toBe(ACME)
  })

  it('keeps a team picked before (stored), and reads no directory', async () => {
    setActiveOrgIdSnapshot(PERSONAL)
    await render()
    expect(readProjectDirectory).not.toHaveBeenCalled()
    expect(getActiveOrgIdSnapshot()).toBe(PERSONAL)
  })

  it('keeps the guest team when it is the active team (it is a valid team)', async () => {
    await render(`/?org=${ACME}`)
    expect(getActiveOrgIdSnapshot()).toBe(ACME)
    expect(readProjectDirectory).not.toHaveBeenCalled()
  })

  it('stays on the first team when the user has no guest team', async () => {
    orgs.data = { organizations: [personal] }
    await render()
    expect(readProjectDirectory).not.toHaveBeenCalled()
    expect(getActiveOrgIdSnapshot()).toBe(PERSONAL)
  })

  it('shows the guest team read only: Guest, no team page, no team-wide app list', async () => {
    await render(`/?org=${ACME}`)
    const chip = host.querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement
    expect(chip.textContent).toContain('Acme')
    expect(chip.textContent).toContain('Guest')
    await act(async () => chip.click())
    const panel = host.querySelector('[data-testid="org-switcher-panel"]') as HTMLElement
    expect([...panel.querySelectorAll('[data-testid="org-switcher-meta"]')].map((m) => m.textContent)).toEqual([
      'Owner · Free',
      'Guest · read only',
    ])
    expect(panel.textContent).not.toContain('View team page')
    expect(panel.textContent).not.toContain("All this team's apps")
  })
})
