/**
 * @vitest-environment jsdom
 *
 * "Create worker key" asks how long the key lives: 30 days unless changed,
 * one of the server's fixed lifetimes, or Never; the created view says when
 * the key stops working.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  calls: [] as Array<{ projectIds: string[]; label: string; days: number | null }>,
  expiresAt: null as string | null,
  allApps: undefined as Array<{ id: string; name: string; organization_role?: string }> | undefined,
}))

// Every app the person can open (GET /v1/admin/projects).
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: state.allApps ? { projects: state.allApps } : null, loading: false, error: null, isValidating: false }),
}))

vi.mock('../../lib/workers', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createWorkerKey: async (projectIds: string[], label: string, days: number | null = null) => {
    state.calls.push({ projectIds, label, days })
    return { ok: true, key: 'mushi_test', expiresAt: state.expiresAt }
  },
}))

import { WorkerKeyForm } from './WorkerKeyForm'
import { WORKER_KEY_LIFETIMES } from '../../lib/workers'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  state.calls = []
  state.expiresAt = null
  state.allApps = undefined
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const q = <T extends Element>(id: string) => container.querySelector<T>(`[data-testid="${id}"]`)

async function render() {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(WorkerKeyForm, { projects: [{ id: 'p1', name: 'glot.it' }] })))
  })
}

async function create() {
  await act(async () => {
    q<HTMLButtonElement>('worker-key-create')!.click()
  })
}

async function choose(value: string) {
  const select = q<HTMLSelectElement>('worker-key-expires')!
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
    setter.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('WorkerKeyForm lifetime', () => {
  it('offers exactly the server\'s lifetimes and Never, and defaults to 30 days', async () => {
    await render()
    const options = [...q<HTMLSelectElement>('worker-key-expires')!.options].map((o) => o.value)
    expect(options).toEqual(['1', '7', '30', '90', 'never'])
    expect(WORKER_KEY_LIFETIMES.filter((l) => l.days != null).map((l) => l.days)).toEqual([1, 7, 30, 90])
    state.expiresAt = '2026-12-03T00:00:00.000Z'
    await create()
    expect(state.calls).toEqual([{ projectIds: ['p1'], label: 'host', days: 30 }])
    expect(q('worker-key-expiry')!.textContent).toMatch(/^Stops working /)
    // The install writes the lanes file anew: a working machine only swaps its key.
    expect(q('worker-key-replace')!.querySelector('a')!.getAttribute('href')).toContain('/admin/pipeline#when-a-worker-key-ends')
  })

  it('sends the chosen lifetime, and none for Never', async () => {
    await render()
    await choose('7')
    await create()
    expect(state.calls[0]!.days).toBe(7)

    act(() => root.unmount())
    root = createRoot(container)
    await render()
    await choose('never')
    await create()
    expect(state.calls[1]!.days).toBeNull()
    expect(q('worker-key-expiry')!.textContent).toBe('Works until you revoke it.')
  })
})

// P4 walk (2026-12-04): on an app's page the form listed only that app, so a key for a machine that
// fixes several apps meant finding "All apps" first.
describe('WorkerKeyForm apps', () => {
  it("lists every app the person can open, this page's app first and ticked", async () => {
    state.allApps = [{ id: 'p3', name: 'yen-yen' }, { id: 'p1', name: 'glot.it' }, { id: 'p2', name: 'Solo Boss' }]
    await render()
    const labels = [...container.querySelectorAll('label')].map((l) => l.textContent?.trim()).filter((t) => t && !/name|Expires/i.test(t))
    expect(labels.slice(0, 3)).toEqual(['glot.it', 'Solo Boss', 'yen-yen'])
    await create()
    expect(state.calls[0]!.projectIds).toEqual(['p1'])
  })

  it('leaves out an app the person only views, also when it is the one on the page', async () => {
    state.allApps = [{ id: 'p1', name: 'glot.it', organization_role: 'viewer' }, { id: 'p2', name: 'Solo Boss', organization_role: 'member' }]
    await render()
    const labels = [...container.querySelectorAll('label')].map((l) => l.textContent?.trim()).filter((t) => t && !/name|Expires/i.test(t))
    expect(labels).toEqual(['Solo Boss'])
    expect(q<HTMLButtonElement>('worker-key-create')!.disabled).toBe(true)
  })
})
