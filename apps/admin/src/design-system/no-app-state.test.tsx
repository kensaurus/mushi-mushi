/**
 * @vitest-environment jsdom
 *
 * One "this page needs an app" state (review r4, lead on the owner's delegation).
 *
 * Screens' signed-in check of 2026-12-10 (run 20261210-063248-n62a) judged every page of a
 * workspace with no apps. Pages said "No project selected. Switch to a project at the top", an
 * impossible next step with no apps, in ~50 hand-written variants ("Pick a project first",
 * "No projects — atlas empty", "Create a project before …"), and called an app a project while the
 * header said "app". Now:
 *
 *  1. lib/noAppCopy.ts says it: "No apps yet" + "Add your first app" (the create-app tab) when
 *     there are none; "Choose an app" only when there are; loading never reads as "no apps".
 *  2. components/NoAppState.tsx renders it, as a page empty state or a status banner.
 *  3. No console source says the old words again (comments aside). The list only shrinks.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const setup = vi.hoisted(() => ({ value: null as unknown }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => setup.value }))
vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: false })), invalidateApiCache: vi.fn() }))

import { appPresence, noAppCopy, pageSaysNoApp, ADD_FIRST_APP_TO } from '../lib/noAppCopy'
import { NoAppState } from '../components/NoAppState'
import { ACTIVE_PROJECT_STORAGE_KEY } from '../lib/activeProject'

const SRC = join(__dirname, '..')

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

/** The words that sent a person with no apps to a project switcher, or called an app a project. */
const OLD_WORDS =
  /\b(select|pick|choose|switch to) a project\b|\bno project selected\b|\bcreate a project\b|\bcreate your first project\b|\bno projects (yet|found|connected)\b|\bno projects —/i

/** A comment line, not copy. */
const COMMENT = /^\s*(\/\/|\/?\*)/

function setupWith(projects: unknown[] | null, extra: Record<string, unknown> = {}) {
  return {
    data: projects ? { projects } : null,
    resolved: projects != null,
    hasAnyProject: (projects?.length ?? 0) > 0,
    error: null,
    loading: projects == null,
    reload: vi.fn(),
    ...extra,
  }
}

describe('no-app words (lib/noAppCopy.ts)', () => {
  it('reads the header rule: the listed apps, else the last answer, else loading or failed', () => {
    expect(appPresence(setupWith([]))).toBe('none')
    expect(appPresence(setupWith([{}]))).toBe('some')
    expect(appPresence({ data: null, resolved: true, hasAnyProject: true, error: null })).toBe('some')
    expect(appPresence({ data: null, resolved: false, hasAnyProject: false, error: null })).toBe('loading')
    expect(appPresence({ data: null, resolved: false, hasAnyProject: false, error: 'timeout' })).toBe('error')
    // An answer without an app list (another read's payload) is not "no apps".
    expect(appPresence({ data: { approvals: [] } as never, resolved: true, hasAnyProject: false, error: null })).toBe('loading')
  })

  it('with no apps: "No apps yet" and one action, Add your first app, to the guided setup', () => {
    expect(noAppCopy('none', 'see its design system.')).toEqual({
      title: 'No apps yet',
      description: 'Add your first app to see its design system.',
      action: { label: 'Add your first app', to: '/onboarding' },
      retry: false,
    })
  })

  it('with apps: "Choose an app" in the switcher, and never a create action', () => {
    const c = noAppCopy('some', 'see its design system')
    expect(c.title).toBe('Choose an app')
    expect(c.description).toBe('Pick one in the app switcher at the top to see its design system.')
    expect(c.action).toBeNull()
  })

  it('never says "no apps" while the list is loading or failed', () => {
    expect(noAppCopy('loading').title).not.toMatch(/no apps/i)
    expect(noAppCopy('error')).toMatchObject({ title: 'Could not load your apps', retry: true })
  })
})

describe('pageSaysNoApp: a page\'s empty default is not an answer', () => {
  it('with an app picked, says "no app" only once its read answered', () => {
    expect(pageSaysNoApp({ projectId: 'p1', answered: false, hasAnyProject: false })).toBe(false)
    expect(pageSaysNoApp({ projectId: 'p1', answered: true, hasAnyProject: false })).toBe(true)
    expect(pageSaysNoApp({ projectId: 'p1', answered: true, hasAnyProject: true })).toBe(false)
  })
  it('with no app picked there is no read to wait for', () => {
    expect(pageSaysNoApp({ projectId: null, answered: false, hasAnyProject: false })).toBe(true)
  })
})

describe('<NoAppState />', () => {
  let root: Root
  let host: HTMLDivElement
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })
  const render = (node: Parameters<typeof createElement>[0], props: Record<string, unknown>) =>
    act(() => root.render(createElement(MemoryRouter, null, createElement(node, props))))

  it('an empty workspace gets "No apps yet" and the Add your first app link, in both shapes', () => {
    setup.value = setupWith([])
    for (const layout of ['empty', 'banner'] as const) {
      render(NoAppState, { purpose: 'see its screens', layout })
      expect(host.textContent).toContain('No apps yet')
      expect(host.textContent).toContain('Add your first app to see its screens.')
      expect(host.textContent).not.toMatch(/project|switch/i)
      const add = host.querySelector<HTMLAnchorElement>('[data-testid="no-app-add"]')
      expect(add?.getAttribute('href')).toBe(ADD_FIRST_APP_TO)
      expect(add?.textContent).toContain('Add your first app')
    }
  })

  it('a team with apps is asked to choose one, with no create action', () => {
    setup.value = setupWith([{ project_id: 'p1' }])
    render(NoAppState, { purpose: 'see its screens' })
    expect(host.textContent).toContain('Choose an app')
    expect(host.querySelector('[data-testid="no-app-add"]')).toBeNull()
  })

  it('shows once per screen: a banner and a body state together give one "No apps yet" (Explore)', () => {
    setup.value = setupWith([])
    const both = () =>
      createElement('div', null,
        createElement(NoAppState, { layout: 'banner', purpose: 'map its code', fallback: 'none' }),
        createElement(NoAppState, { purpose: 'map its code' }),
      )
    act(() => root.render(createElement(MemoryRouter, null, both())))
    expect(host.textContent!.match(/No apps yet/g)).toHaveLength(1)
    expect(host.querySelectorAll('[data-testid="no-app-add"]')).toHaveLength(1)
    // The one left shows when the first goes.
    act(() => root.render(createElement(MemoryRouter, null, createElement('div', null, createElement(NoAppState, { purpose: 'map its code' })))))
    expect(host.textContent!.match(/No apps yet/g)).toHaveLength(1)
  })

  it("uses the page's own answer while the app list has not come back", () => {
    setup.value = setupWith(null)
    render(NoAppState, { purpose: 'see its screens' })
    expect(host.textContent).toContain('Loading your apps')
    render(NoAppState, { purpose: 'see its screens', fallback: 'none' })
    expect(host.textContent).toContain('No apps yet')
  })

  // Screens check r8 (run f27bd011, /anti-gaming): "No apps yet" under "Loading team" with an app picked.
  it('never takes a page\'s "none" over an app picked in this browser while the list loads', () => {
    window.localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, '1000000f-0000-4000-8000-000000000000')
    try {
      setup.value = setupWith(null)
      render(NoAppState, { purpose: 'see its screens', layout: 'banner', fallback: 'none' })
      expect(host.textContent).toContain('Loading your apps')
      expect(host.textContent).not.toContain('No apps yet')
      expect(host.querySelector('[data-testid="no-app-add"]')).toBeNull()
      // The list's own answer still wins once it is in.
      setup.value = setupWith([])
      render(NoAppState, { purpose: 'see its screens', layout: 'banner', fallback: 'none' })
      expect(host.textContent).toContain('No apps yet')
    } finally {
      window.localStorage.removeItem(ACTIVE_PROJECT_STORAGE_KEY)
    }
  })
})

describe('no console source says the old words', () => {
  it('none of "Select a project", "No project selected", "Create a project", "No projects —" …', () => {
    const hits: string[] = []
    for (const p of sourceFiles(SRC)) {
      const path = relative(SRC, p).split(sep).join('/')
      readFileSync(p, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (!COMMENT.test(line) && OLD_WORDS.test(line)) hits.push(`${path}:${i + 1}: ${line.trim()}`)
        })
    }
    expect(hits).toEqual([])
  })
})
