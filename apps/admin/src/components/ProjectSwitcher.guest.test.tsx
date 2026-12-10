/**
 * @vitest-environment jsdom
 *
 * Review r5 (2026-12-10). Once the team switcher has opened a fresh viewer account on its guest
 * team (OrgSwitcher.guest.test.tsx), the team's app list is the one app it was given (the server
 * answers /v1/admin/setup under that team with exactly that app: project-viewer-team-scope.test.ts
 * and shell-read-budget.test.ts). The header then names that app and the URL opens it, so a
 * signed-in Screens check judges the app's pages, not an empty workspace.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ACME = '542b34e0-019e-41fe-b900-7b637717bb86'
const P1 = '6f1c2d3e-4a5b-4c6d-8e7f-8091a2b3c4d5'

const setup = vi.hoisted(() => ({ value: null as unknown }))

vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => setup.value }))
vi.mock('../lib/useProjectSnapshots', () => ({ useProjectSnapshots: () => ({ byId: new Map(), projects: [] }) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: null, loading: false, error: null, isValidating: false, reload: () => {} }),
}))
vi.mock('../lib/useCreateProject', () => ({ useCreateProject: () => ({ create: vi.fn(), creating: false, error: null }) }))
vi.mock('../lib/projectGroups', () => ({
  useProjectGroups: () => ({ data: { groups: [] } }),
  readActiveGroup: () => null,
  writeActiveGroup: () => {},
}))
vi.mock('../lib/toast', () => ({ useToast: () => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }) }))
vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async () => ({ ok: false })),
  invalidateApiCache: vi.fn(),
}))
vi.mock('./ProjectFavicon', () => ({ ProjectFavicon: () => null }))

import { ProjectSwitcher } from './ProjectSwitcher'
import { ACTIVE_PROJECT_STORAGE_KEY } from '../lib/activeProject'
import { setActiveOrgIdSnapshot } from '../lib/activeOrg'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
let search = ''

function LocationProbe() {
  search = useLocation().search
  return null
}

beforeEach(() => {
  window.localStorage.clear()
  // The guest team is the active team (the team switcher picked it on load).
  setActiveOrgIdSnapshot(ACME)
  setup.value = {
    loading: false,
    error: null,
    reload: vi.fn(),
    data: {
      projects: [
        { project_id: P1, project_name: 'checked app', project_slug: 'checked-app', organization_id: ACME, report_count: 3, required_complete: 2, required_total: 4, steps: [] },
      ],
      admin_endpoint_host: null,
    },
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('a fresh viewer account on its guest team', () => {
  it('lands on the app it was given: the header names it and the URL opens it', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(ProjectSwitcher), createElement(LocationProbe)))
    })
    const chip = host.querySelector('[data-testid="project-switcher-chip"]') as HTMLButtonElement
    expect(chip.textContent).toContain('checked app')
    expect(new URLSearchParams(search).get('project')).toBe(P1)
    expect(window.localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY)).toBe(P1)
  })
})
