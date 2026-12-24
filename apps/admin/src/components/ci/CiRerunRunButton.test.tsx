/**
 * @vitest-environment jsdom
 *
 * "Re-run" on several stopped runs: a refusal does not stop the others, the answer says how many
 * are queued and why the rest are not, and the next press takes only those.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ asked: [] as string[], refuse: [] as string[] }))
vi.mock('../../lib/supabase', () => ({
  apiFetch: vi.fn(),
  apiFetchMutate: async (path: string) => {
    const id = path.split('/').at(-2)!
    mocks.asked.push(id)
    return mocks.refuse.includes(id) ? { ok: false, error: { code: 'X', message: 'GitHub said no.' } } : { ok: true, data: {} }
  },
}))

import { CiRerunRunButton } from './CiJobDebug'

let host: HTMLDivElement
let root: Root
const button = () => host.querySelector<HTMLButtonElement>('[data-testid="ci-rerun-run"]')
const press = () => act(async () => button()!.click())

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  mocks.asked = []
  host = document.createElement('div')
  root = createRoot(host)
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(CiRerunRunButton, { jobIds: ['a', 'b', 'c'], projectId: 'p1' }))))
})
afterEach(() => act(() => root.unmount()))

it('tries every run, then only the refused ones', async () => {
  mocks.refuse = ['a']
  await press()
  expect(mocks.asked).toEqual(['a', 'b', 'c'])
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('2 of 3 runs queued; 1 not: GitHub said no.')
  expect(button()!.textContent).toBe('Try the other 1 again')
  mocks.refuse = []
  mocks.asked = []
  await press()
  expect(mocks.asked).toEqual(['a'])
  expect(host.textContent).toContain('Re-run queued')
})

it('none queued is an error, with every run to try again', async () => {
  mocks.refuse = ['a', 'b', 'c']
  await press()
  expect(host.querySelector('[role="alert"]')!.textContent).toBe('GitHub said no.')
  expect(button()!.textContent).toBe('Re-run')
})
