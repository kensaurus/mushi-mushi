/**
 * @vitest-environment jsdom
 *
 * The header's "All apps" scope (lib/projectScope.ts): stored choice, `?apps=`
 * precedence, the route registry, and that all-apps mode keeps the concrete
 * project for pages that show one app.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PROJECT_SCOPE_EVENT,
  PROJECT_SCOPE_STORAGE_KEY,
  adoptLinkedAppScope,
  allAppsSupportFor,
  combinedFetchScope,
  getStoredProjectScopeMode,
  openAppOnly,
  resolveProjectScopeMode,
  scopeChipTitle,
  setStoredProjectScopeMode,
  useProjectScope,
  useSetProjectScopeMode,
  type ProjectScope,
} from './projectScope'
import { PHONE_QUERY } from './phone'
import { ACTIVE_PROJECT_STORAGE_KEY, getActiveProjectIdSnapshot } from './activeProject'

const PROJECT_A = '450e6ba8-cf2b-4841-bb38-08141e1ebe77'
const PROJECT_B = '542b34e0-019e-41fe-b900-7b637717bb86'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  window.localStorage.clear()
})

describe('stored scope', () => {
  it('defaults to one app and persists All apps', () => {
    expect(getStoredProjectScopeMode()).toBe('project')
    setStoredProjectScopeMode('all')
    expect(window.localStorage.getItem(PROJECT_SCOPE_STORAGE_KEY)).toBe('all')
    expect(getStoredProjectScopeMode()).toBe('all')
    setStoredProjectScopeMode('project')
    expect(window.localStorage.getItem(PROJECT_SCOPE_STORAGE_KEY)).toBeNull()
  })

  it('fires its event only on a real change', () => {
    const listener = vi.fn()
    window.addEventListener(PROJECT_SCOPE_EVENT, listener)
    setStoredProjectScopeMode('all')
    setStoredProjectScopeMode('all')
    setStoredProjectScopeMode('project')
    window.removeEventListener(PROJECT_SCOPE_EVENT, listener)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('does not touch the active project', () => {
    window.localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, PROJECT_A)
    setStoredProjectScopeMode('all')
    expect(window.localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY)).toBe(PROJECT_A)
  })
})

describe('adoptLinkedAppScope', () => {
  it('leaves All apps for a link that names one app', () => {
    setStoredProjectScopeMode('all')
    expect(adoptLinkedAppScope(`?project=${PROJECT_A}`)).toBe(true)
    expect(getStoredProjectScopeMode()).toBe('project')
  })

  it('keeps All apps when the link says so, names no valid app, or nothing is stored', () => {
    setStoredProjectScopeMode('all')
    expect(adoptLinkedAppScope(`?project=${PROJECT_A}&apps=all`)).toBe(false)
    expect(adoptLinkedAppScope('?project=not-a-uuid')).toBe(false)
    expect(adoptLinkedAppScope('')).toBe(false)
    expect(getStoredProjectScopeMode()).toBe('all')
    setStoredProjectScopeMode('project')
    expect(adoptLinkedAppScope(`?project=${PROJECT_A}`)).toBe(false)
    expect(getStoredProjectScopeMode()).toBe('project')
  })
})

describe('a phone', () => {
  const width = window.matchMedia
  afterEach(() => { window.matchMedia = width })
  const on = (phone: boolean) => { window.matchMedia = ((q: string) => ({ matches: phone && q === PHONE_QUERY, media: q })) as never }

  it('combines Home and the Fixes queue, and nothing else more than a wide screen', () => {
    for (const [path, search, kind] of [['/dashboard', '', 'combined'], ['/fixes', '', 'combined'], ['/fixes', '?view=queue', 'combined'], ['/fixes', '?view=prs', 'single'], ['/reports/123', '', 'single'], ['/lessons', '', 'single']] as const) expect(allAppsSupportFor(path, search, true), path + search).toBe(kind)
    expect([allAppsSupportFor('/dashboard', ''), allAppsSupportFor('/fixes', '')]).toEqual(['single', 'single'])
  })

  it('a notice that opens one bug keeps All apps; a link to a list of one app, or a wide screen, does not', () => {
    const link = `?project=${PROJECT_A}&from=notice`
    on(true)
    setStoredProjectScopeMode('all')
    expect(adoptLinkedAppScope(link, '/reports/abc')).toBe(false)
    expect(getStoredProjectScopeMode()).toBe('all')
    expect(adoptLinkedAppScope(link, '/reports')).toBe(true)
    on(false)
    setStoredProjectScopeMode('all')
    expect(adoptLinkedAppScope(link, '/reports/abc')).toBe(true)
  })
})

describe('combinedFetchScope', () => {
  it('drops the project pin only in All apps mode', () => {
    expect(combinedFetchScope('all')).toBe('enumeration')
    expect(combinedFetchScope('project')).toBe('project')
  })
})

describe('resolveProjectScopeMode', () => {
  it('lets ?apps=all win, ignores other values, else uses storage', () => {
    expect(resolveProjectScopeMode('all', 'project')).toBe('all')
    expect(resolveProjectScopeMode(null, 'all')).toBe('all')
    expect(resolveProjectScopeMode(null, 'project')).toBe('project')
    expect(resolveProjectScopeMode('bogus', 'project')).toBe('project')
  })
})

describe('allAppsSupportFor', () => {
  it('combines on /ci, says nothing on account-wide pages, one app elsewhere', () => {
    expect(allAppsSupportFor('/ci')).toBe('combined')
    expect(allAppsSupportFor('/portfolio')).toBe('account')
    expect(allAppsSupportFor('/projects')).toBe('account')
    expect(allAppsSupportFor('/org/acme/settings/members')).toBe('account')
    expect(allAppsSupportFor('/providers')).toBe('account')
    expect(allAppsSupportFor('/revenue')).toBe('account')
    expect(allAppsSupportFor('/users')).toBe('account')
    expect(allAppsSupportFor('/docs-bridge')).toBe('account')
    expect(allAppsSupportFor('/feedback')).toBe('account')
    // Report 5b386672: Ops lists every app's events, never one app's.
    expect(allAppsSupportFor('/ops')).toBe('account')
    // /checks mixes this app's tests with Providers (every app) and Mushi Mushi health.
    expect(allAppsSupportFor('/checks')).toBe('mixed')
    expect(allAppsSupportFor('/projects/abc/qa-coverage/s1')).toBe('single')
    expect(allAppsSupportFor('/reports')).toBe('combined')
    expect(allAppsSupportFor('/reports/123')).toBe('single')
    expect(allAppsSupportFor('/fixes')).toBe('single')
    // ADR 0075 batch 2: Pipeline is a view of Fixes and still combines every app; the other views stay one app.
    expect(allAppsSupportFor('/fixes', '?view=pipeline')).toBe('combined')
    expect(allAppsSupportFor('/fixes', '?view=prs')).toBe('single')
    expect(allAppsSupportFor('/fixes', '?view=attempts')).toBe('single')
    expect(allAppsSupportFor('/cinema')).toBe('single')
  })

  // /org/:slug/settings/members lands on /team?view=members: the team's
  // members are never one app's, but billing and AI spend still read one.
  it('treats the Team members view as account-wide, the other Team views as one app', () => {
    expect(allAppsSupportFor('/team', '?view=members&org=o1')).toBe('account')
    expect(allAppsSupportFor('/team', '?view=billing')).toBe('single')
    // The hub drops ?view= for its first view, Members.
    expect(allAppsSupportFor('/team', '')).toBe('account')
  })
})

describe('scopeChipTitle', () => {
  it('keeps the open app on /checks and does not call the page one app', () => {
    const chip = scopeChipTitle('mixed', true, 'lets-talk')
    expect(chip.name).toBe('lets-talk')
    expect(chip.title).not.toContain('one app at a time')
    expect(chip.title).toContain('lets-talk')
  })

  it('says All apps on a combined page and names the one app on a single page', () => {
    expect(scopeChipTitle('combined', true, 'lets-talk').name).toBe('All apps')
    expect(scopeChipTitle('account', true, 'lets-talk').name).toBe('All apps')
    expect(scopeChipTitle('single', true, 'lets-talk')).toEqual({
      name: 'lets-talk',
      title: 'This page shows one app at a time: lets-talk. All apps stays on elsewhere.',
    })
    expect(scopeChipTitle('mixed', false, 'lets-talk')).toEqual({ name: 'lets-talk', title: 'App: lets-talk' })
  })
})

describe('useProjectScope', () => {
  let root: Root
  let host: HTMLDivElement
  const seen: { scope: ProjectScope | null; search: string; hash: string; set: ((m: 'all' | 'project') => void) | null } = {
    scope: null,
    search: '',
    hash: '',
    set: null,
  }

  function Probe() {
    seen.scope = useProjectScope()
    seen.set = useSetProjectScopeMode()
    const location = useLocation()
    seen.search = location.search
    seen.hash = location.hash
    return null
  }

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  async function render(url: string) {
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(Probe)))
    })
  }

  it('returns the URL project in one-app mode', async () => {
    window.localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, PROJECT_B)
    await render(`/ci?project=${PROJECT_A}`)
    expect(seen.scope).toEqual({ mode: 'project', projectId: PROJECT_A })
  })

  it('falls back to the stored project when the URL has none', async () => {
    window.localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, PROJECT_B)
    await render('/ci')
    expect(seen.scope).toEqual({ mode: 'project', projectId: PROJECT_B })
  })

  it('reads All apps from ?apps=all', async () => {
    await render(`/ci?project=${PROJECT_A}&apps=all`)
    expect(seen.scope).toEqual({ mode: 'all' })
  })

  it('reads All apps from storage when the URL drops the param (in-app links)', async () => {
    setStoredProjectScopeMode('all')
    await render(`/ci?project=${PROJECT_A}`)
    expect(seen.scope).toEqual({ mode: 'all' })
  })

  // Router's own setter navigates to a bare "?…" and dropped the hash, so a
  // link to /settings?tab=ci-cost lost its section (console sweep, 2026-10-28).
  it('keeps the #section of the link when it changes the scope param', async () => {
    await render(`/settings?tab=general&project=${PROJECT_A}#ci-cost`)
    await act(async () => seen.set!('all'))
    expect(new URLSearchParams(seen.search).get('apps')).toBe('all')
    expect(new URLSearchParams(seen.search).get('tab')).toBe('general')
    expect(seen.hash).toBe('#ci-cost')
  })

  it('switches in storage and the URL together, keeping ?project=', async () => {
    await render(`/ci?project=${PROJECT_A}`)
    await act(async () => seen.set!('all'))
    expect(seen.scope).toEqual({ mode: 'all' })
    expect(getStoredProjectScopeMode()).toBe('all')
    const params = new URLSearchParams(seen.search)
    expect(params.get('apps')).toBe('all')
    expect(params.get('project')).toBe(PROJECT_A)

    await act(async () => seen.set!('project'))
    expect(seen.scope).toEqual({ mode: 'project', projectId: PROJECT_A })
    expect(getStoredProjectScopeMode()).toBe('project')
    expect(new URLSearchParams(seen.search).has('apps')).toBe(false)
  })
})

describe('openAppOnly', () => {
  it('leaves All apps and pins the chosen app', () => {
    setStoredProjectScopeMode('all')
    window.localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, PROJECT_A)
    openAppOnly(PROJECT_B)
    expect(getStoredProjectScopeMode()).toBe('project')
    expect(window.localStorage.getItem(PROJECT_SCOPE_STORAGE_KEY)).toBeNull()
    expect(getActiveProjectIdSnapshot()).toBe(PROJECT_B)
  })

  it('ignores an id that is not an app id, leaving the scope as it was', () => {
    setStoredProjectScopeMode('all')
    openAppOnly('__unassigned__')
    expect(getStoredProjectScopeMode()).toBe('all')
  })
})
