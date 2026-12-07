/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/ScreensPage.captureRetry.test.tsx
 * PURPOSE: 2026-12-05, yen-yen on Screens: a phone capture that failed on the
 *          person's computer ("the emulator did not finish starting in 5
 *          minutes") led the Overview with "Choose the screenshots again", the
 *          button for an upload. Now that line says "Capture again", and the
 *          press starts the capture on the phone card, once.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: null as unknown, automation: null as unknown, posts: [] as Array<{ path: string; body: unknown }> }))

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async () => ({ ok: true, data: null }),
  apiFetchMutate: async (path: string, init?: { body?: string }) => {
    state.posts.push({ path, body: init?.body ? JSON.parse(init.body) : null })
    return { ok: true, data: { actionsUrl: 'https://github.com/acme/shop/actions', runId: '20261205-060616-1db4', capturedOn: 'k' } }
  },
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path?.includes('/ux-scorecard')
      ? state.data
      : path?.includes('/ux-captures/automation')
        ? state.automation
        : path === '/v1/admin/projects'
          ? { projects: [{ id: 'p1', name: 'yen-yen' }] }
          : null,
    loading: false,
    error: null,
    isValidating: false,
    reload: () => {},
    lastFetchedAt: null,
  }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: h } = await import('react')
  return { PageHeaderBar: ({ title, children }: { title: string; children?: unknown }) => h('header', null, h('h1', null, title), children as never) }
})

import { ScreensPage } from './ScreensPage'

const landed = {
  local_run_id: '20261205-021626-28w0',
  status: 'done',
  started_at: new Date(Date.now() - 3_600_000).toISOString(),
  platform: 'web',
  start_url: 'https://kensaur.us/yen-yen',
  detail: 'viewport 412x915',
  saved: 22,
  counts: { typical: 8, pages: 23 },
}
const failedCapture = {
  local_run_id: '20261205-051142-v6pg',
  status: 'failed',
  started_at: new Date().toISOString(),
  platform: 'android',
  start_url: null,
  detail: 'Phone app capture on k',
  capture_source: 'adb',
  error: 'The capture failed while starting the emulator: the emulator did not finish starting in 5 minutes',
  saved: 0,
  counts: { pages: 25 },
  appCapture: { planned: 25, known: 25 },
}
const scorecard = { run: landed, runs: [failedCapture, landed], rows: [], causes: [], reports: [], viewport: '412x915', fixesSince: null, moved: null }
const automation = (workerRun: unknown) => ({
  repo: 'acme/shop',
  connected: true,
  workflowPath: '.github/workflows/mushi-screens.yml',
  actionsUrl: null,
  installed: true,
  pr: null,
  keyState: 'set',
  variableState: 'set',
  workflowVersion: 2,
  worker: { state: 'ready', hostname: 'k', line: 'Captures run on your computer k.' },
  workerRun,
})
const failedRun = { runId: '20261205-051142-v6pg', status: 'failed', step: 'failed', startedAt: failedCapture.started_at, pages: 25, why: 'The capture failed while starting the emulator.' }

let host: HTMLDivElement
let root: Root
let path = ''
function Where() {
  const l = useLocation()
  path = `${l.pathname}${l.search}`
  return null
}
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.posts = []
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const mount = () => act(() => root.render(createElement(MemoryRouter, { initialEntries: ['/screens'] }, createElement(ScreensPage), createElement(Where))))
const byTest = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const capturePosts = () => state.posts.filter((p) => p.path.endsWith('/ux-captures/automation/run'))

describe('a phone capture that failed on the computer', () => {
  it('says "Capture again" on the Overview, and the press starts one capture on the phone card', async () => {
    state.data = scorecard
    state.automation = automation(failedRun)
    mount()
    const line = byTest('screens-failed-check')!
    expect(line.textContent).toContain('The capture failed while starting the emulator')
    const again = byTest('screens-failed-retry')!
    expect(again.textContent).toBe('Capture again')
    await act(async () => again.click())
    expect(path).toContain('view=add')
    expect(capturePosts()).toEqual([{ path: '/v1/admin/projects/p1/ux-captures/automation/run', body: { platform: 'android' } }])
    // The line has done its job; the card says the capture started.
    expect(byTest('screens-failed-check')).toBeNull()
    expect(document.querySelector('[data-testid="screens-auto-capture"]')!.textContent).toContain('Capture started.')
  })

  it('starts nothing when the card is already building one; it only brings the card into view', async () => {
    state.data = scorecard
    state.automation = automation({ ...failedRun, status: 'x', step: 'building', why: null })
    mount()
    await act(async () => byTest('screens-failed-retry')!.click())
    expect(path).toContain('view=add')
    expect(capturePosts()).toEqual([])
  })
})
