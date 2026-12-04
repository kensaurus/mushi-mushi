/**
 * @vitest-environment jsdom
 *
 * The lockfile helper on Connect (ADR 0108): its one-click PR shows once the
 * person opens the helper, and it is not a second primary button beside the
 * page's "Upgrade to …" (ADR 0069 control budget; release 2 review).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: { state: 'missing' } })), apiFetchMutate: vi.fn() }))

import { LockfileHelperDisclosure } from './SdkUpgradeCTA'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const addButton = () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Add it for me'))

describe('LockfileHelperDisclosure', () => {
  it('adds no control while closed, and shows the one-click PR once opened, as a secondary button', () => {
    act(() => root.render(createElement(LockfileHelperDisclosure, { projectId: 'p1' })))
    expect(addButton()).toBeUndefined()
    const details = container.querySelector('details') as HTMLDetailsElement
    act(() => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })
    const btn = addButton()
    expect(btn).toBeDefined()
    expect(btn!.className).not.toMatch(/\bbg-brand\b/)
  })

  it('without an app there is no one-click PR, only the YAML to copy', () => {
    act(() => root.render(createElement(LockfileHelperDisclosure, {})))
    const details = container.querySelector('details') as HTMLDetailsElement
    act(() => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })
    expect(addButton()).toBeUndefined()
  })
})
