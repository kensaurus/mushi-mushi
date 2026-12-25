/**
 * @vitest-environment jsdom
 *
 * A link to an app the account can't open (2026-12-23, live console): the switcher quietly put
 * another app in the address, and the page under it was that app's. Now the address stays and the
 * page's place says so.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { TEAM_ID, SECOND_TEAM_ID, SECOND_APP_ID } = vi.hoisted(() => ({ TEAM_ID: '542b34e0-019e-41fe-b900-7b637717bb86', SECOND_TEAM_ID: '642b34e0-019e-41fe-b900-7b637717bb86', SECOND_APP_ID: '77777777-7777-4777-8777-777777777777' }))
const TEAM = TEAM_ID
const MINE = '6f1c2d3e-4a5b-4c6d-8e7f-8091a2b3c4d5'
const UNKNOWN = '99999999-9999-4999-8999-999999999999'
const OTHER_TEAMS = '88888888-8888-4888-8888-888888888888'

const h = vi.hoisted(() => ({ projects: [] as unknown[], readable: true, reload: () => {} }))

vi.mock('../lib/useSetupStatus', () => ({
  useSetupStatus: () => ({ loading: false, resolved: true, error: null, hasAnyProject: h.projects.length > 0, reload: h.reload, data: { projects: h.projects, admin_endpoint_host: null } }),
}))
vi.mock('../lib/useProjectSnapshots', () => ({ useProjectSnapshots: () => ({ byId: new Map(), projects: [] }) }))
vi.mock('../lib/usePageData', () => ({ usePageData: () => ({ data: null, loading: false, error: null, isValidating: false, reload: () => {} }) }))
vi.mock('../lib/useCreateProject', () => ({ useCreateProject: () => ({ create: vi.fn(), creating: false, error: null }) }))
vi.mock('../lib/projectGroups', () => ({ useProjectGroups: () => ({ data: { groups: [] } }), readActiveGroup: () => null, writeActiveGroup: () => {} }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }) }))
// The server's list of what this account can open, in all its teams: neither ID below is on it.
vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async (path: string) =>
    path === '/v1/admin/workspace/projects' && h.readable
      ? { ok: true, data: { teams: [{ id: TEAM_ID, name: 'mine', role: 'owner', isPersonal: true }, { id: SECOND_TEAM_ID, name: 'second', role: 'member', isPersonal: false }], projects: [{ id: SECOND_APP_ID, name: 'second app', organizationId: SECOND_TEAM_ID }] } }
      : { ok: false, error: { code: 'INTERNAL', message: 'x' } },
  ),
  invalidateApiCache: vi.fn(),
}))
vi.mock('./ProjectFavicon', () => ({ ProjectFavicon: () => null }))

import { AppNotOpen } from './AppNotOpen'
import { ProjectSwitcher } from './ProjectSwitcher'
import { getActiveOrgIdSnapshot, setActiveOrgIdSnapshot } from '../lib/activeOrg'
import { markOpenable, markReportLost, useUnopenableApp } from '../lib/unopenableApp'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
let search = ''

/** Layout's own rule: this in place of the page. */
function Page() {
  search = useLocation().search
  return useUnopenableApp() ? createElement(AppNotOpen) : createElement('button', null, 'Report an issue')
}

async function open(address: string) {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [address], key: address }, createElement(ProjectSwitcher), createElement(Page)))
  })
}

beforeEach(() => {
  window.localStorage.clear()
  setActiveOrgIdSnapshot(TEAM)
  h.projects = [{ project_id: MINE, project_name: 'my app', project_slug: 'my-app', organization_id: TEAM, report_count: 3, required_complete: 2, required_total: 4, steps: [] }]
  h.readable = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  markOpenable(UNKNOWN)
  markOpenable(OTHER_TEAMS)
})

const chip = () => host.querySelector('[data-testid="project-switcher-chip"]')!.textContent!.trim()
const notOpen = () => host.querySelector('[data-testid="app-not-open"]')

describe('an address that names an app', () => {
  it('says the same for an ID nobody has and for another team\'s app, and never shows another app', async () => {
    const said: string[] = []
    for (const id of [UNKNOWN, OTHER_TEAMS]) {
      await open(`/reports?project=${id}`)
      expect(new URLSearchParams(search).get('project')).toBe(id)
      expect(host.textContent).not.toContain('Report an issue')
      expect(host.textContent).not.toContain('my app')
      said.push(notOpen()!.textContent!)
    }
    expect(said[0]).toContain("You can't open this app")
    expect(said[1]).toBe(said[0])
    expect(notOpen()!.querySelector('a')!.getAttribute('href')).toBe('/portfolio')
  })

  it('opens an app on the list, and picks one when the address names none', async () => {
    await open(`/reports?project=${MINE}`)
    expect(notOpen()).toBeNull()
    expect(host.textContent).toContain('my app')
    await open('/reports')
    expect(notOpen()).toBeNull()
    expect(new URLSearchParams(search).get('project')).toBe(MINE)
  })

  it('reads everything again on the way back to the app this browser already had', async () => {
    await open(`/reports?project=${MINE}`)
    const again = vi.fn()
    window.addEventListener('mushi:project-data-epoch', again)
    let go: (to: string) => void = () => {}
    const Go = () => {
      go = useNavigate()
      return null
    }
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: [`/reports?project=${UNKNOWN}`], key: 'back' }, createElement(ProjectSwitcher), createElement(Page), createElement(Go)))
    })
    expect(notOpen()).not.toBeNull()
    expect(again).not.toHaveBeenCalled()
    await act(async () => go(`/reports?project=${MINE}`))
    expect(notOpen()).toBeNull()
    expect(again).toHaveBeenCalledTimes(1)
    window.removeEventListener('mushi:project-data-epoch', again)
  })

  it('a workspace with no apps says it too, with adding an app as the way on', async () => {
    h.projects = []
    await open(`/reports?project=${UNKNOWN}`)
    expect(notOpen()!.querySelector('a')!.getAttribute('href')).toBe('/onboarding')
  })

  it('concludes nothing from a list that could not be read', async () => {
    h.readable = false
    await open(`/reports?project=${UNKNOWN}`)
    expect(notOpen()).toBeNull()
    // Not known yet, and still never another app's name.
    expect(chip()).toBe('Choose an app')
  })

  it('an app of the account\'s other team opens: the team is switched, nothing is refused', async () => {
    await open(`/reports?project=${SECOND_APP_ID}`)
    expect(notOpen()).toBeNull()
    expect(getActiveOrgIdSnapshot()).toBe(SECOND_TEAM_ID)
  })

  it('leaves one report\'s page alone: it finds its own app', async () => {
    await open(`/reports/abc?project=${UNKNOWN}`)
    expect(notOpen()).toBeNull()
    expect(chip()).toBe('Choose an app')
    // …until it has looked and there is no such report: then there is no app to go to.
    act(() => markReportLost('abc'))
    expect(notOpen()).not.toBeNull()
  })
})
