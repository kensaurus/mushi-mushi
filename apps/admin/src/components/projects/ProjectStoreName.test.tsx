/**
 * @vitest-environment jsdom
 *
 * The store's name for an app on Your apps (ADR 0126; owner, 2026-12-06:
 * "help her take photo" became "Cheezu" in the stores). "Use Cheezu" renames
 * through the same PATCH as Rename; "Follow the store name" sends
 * `{ nameFollowsStore }`; nothing shows before a store title is known or to
 * someone who cannot rename.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from './project-models'

const state = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: state.apiFetch }))
vi.mock('../../lib/toast', () => {
  const toast = { success: vi.fn(), error: vi.fn() }
  return { useToast: () => toast }
})

import { ProjectStoreName } from './ProjectStoreName'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.apiFetch.mockReset()
  state.apiFetch.mockResolvedValue({ ok: true, data: { project: { id: 'p1', name: 'Cheezu', slug: 'help-her-take-photo' } } })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function project(over: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    name: 'help her take photo',
    slug: 'help-her-take-photo',
    can_delete: true,
    store_names: { app_store: 'help her take photo', google_play: 'Cheezu – Disposable Camera' },
    store_name_suggestions: ['Cheezu'],
    name_follows_store: false,
    ...over,
  } as Project
}

function render(p: Project, onChanged = vi.fn()) {
  act(() => root.render(createElement(ProjectStoreName, { project: p, onChanged })))
  return onChanged
}

describe('ProjectStoreName', () => {
  it('offers the store name in one click, through the rename PATCH, and reloads', async () => {
    const onChanged = render(project())
    expect(host.textContent).toContain('The store calls it')
    const use = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Use Cheezu')!
    expect(use.title).toContain('slug and URLs stay the same')
    await act(async () => use.click())
    expect(state.apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p1', { method: 'PATCH', body: JSON.stringify({ name: 'Cheezu' }) })
    expect(onChanged).toHaveBeenCalled()
  })

  it('switches following the store name with nameFollowsStore', async () => {
    render(project())
    const sw = host.querySelector<HTMLButtonElement>('button[role="switch"]')!
    expect(sw.getAttribute('aria-checked')).toBe('false')
    expect(sw.getAttribute('aria-label')).toBe('Follow the store name for help her take photo')
    await act(async () => sw.click())
    expect(state.apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p1', { method: 'PATCH', body: JSON.stringify({ nameFollowsStore: true }) })
  })

  it('shows only the switch when the name already matches the store', () => {
    render(project({ name: 'Cheezu', store_name_suggestions: [], name_follows_store: true }))
    expect(host.textContent).not.toContain('The store calls it')
    expect(host.querySelector('button[role="switch"]')!.getAttribute('aria-checked')).toBe('true')
  })

  it('shows nothing before a store title is known, or to someone who cannot rename', () => {
    render(project({ store_names: {}, store_name_suggestions: [] }))
    expect(host.innerHTML).toBe('')
    render(project({ can_delete: false }))
    expect(host.innerHTML).toBe('')
  })
})
