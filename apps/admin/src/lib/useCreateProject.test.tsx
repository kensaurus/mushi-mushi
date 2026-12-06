/**
 * @vitest-environment jsdom
 *
 * UW-3 (user walk, 2026-12-06), the in-tab path: right after creating an app, its ?project= was not in
 * a project directory read made before it existed, so the switcher took it for an unreachable link and
 * "recovered" to the previous team's last app while the team gate switched back: "Project not found"
 * and stacked "Switched to team ..." toasts. Creating an app now files it under its team at once and
 * drops the cached directory, so the next read is fresh. The toasts say "app" (UW-8).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ORG = '33333333-3333-4333-8333-333333333333'
const NEW = '583290b5-1111-4222-8333-444455556666'
const m = vi.hoisted(() => ({ invalidate: vi.fn(), toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('./supabase', () => ({
  apiFetch: vi.fn(async () => ({ ok: true, data: { id: NEW, slug: 'demo', apiKey: null, organizationId: ORG } })),
  invalidateApiCache: m.invalidate,
}))
vi.mock('./toast', () => ({ useToast: () => m.toast }))

import { useCreateProject } from './useCreateProject'
import { knownProjectTeam, lastTeamProject, PROJECT_DIRECTORY_PATH } from './crossTeamProject'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let create: ((name: string) => Promise<unknown>) | null = null
function Probe() {
  create = useCreateProject().create
  return null
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  window.localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('creating an app (UW-3, UW-8)', () => {
  it('files the new app under its team and drops the cached project directory', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(Probe)))
    })
    await act(async () => {
      await create!('demo')
    })
    expect(knownProjectTeam(NEW)).toBe(ORG)
    expect(lastTeamProject(ORG)).toBe(NEW)
    expect(m.invalidate).toHaveBeenCalledWith(PROJECT_DIRECTORY_PATH)
    expect(m.toast.success).toHaveBeenCalledWith('App created', 'demo')
  })
})
