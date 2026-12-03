/**
 * @vitest-environment jsdom
 *
 * "Create worker key" asks how long the key lives: 30 days unless changed,
 * one of the server's fixed lifetimes, or Never; the created view says when
 * the key stops working.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  calls: [] as Array<{ projectIds: string[]; label: string; days: number | null }>,
  expiresAt: null as string | null,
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
    root.render(createElement(WorkerKeyForm, { projects: [{ id: 'p1', name: 'glot.it' }] }))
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
