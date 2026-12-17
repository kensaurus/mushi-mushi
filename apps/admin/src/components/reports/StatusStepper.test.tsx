/**
 * @vitest-environment jsdom
 *
 * The bug panel's progress steps. Each bar must be able to grow (2026-10-04: every bar was 0 px wide,
 * because Tooltip's wrapper, not the bar, is the flex item), and a screen reader hears the step once.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StatusStepper } from './StatusStepper'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const show = (status: string) => act(() => root.render(createElement(StatusStepper, { status })))
const bars = () => [...host.querySelectorAll<HTMLElement>('[role="img"] > span > [aria-hidden="true"]')]

describe('StatusStepper', () => {
  it('gives every bar a wrapper that grows', () => {
    show('fixing')
    expect(bars()).toHaveLength(5)
    for (const bar of bars()) {
      expect(bar.className).toContain('w-full')
      expect(bar.parentElement?.className).toContain('flex-1')
    }
  })

  it.each([
    ['new', 'Received', 1],
    ['classified', 'Classified', 2],
    ['reopened', 'Classified', 2],
    ['fixing', 'Fixing', 3],
    // ADR 0139: Live, never "Fixed", and then Confirmed once it is shown to work.
    ['fixed', 'Live', 4],
    ['verified', 'Confirmed', 5],
  ])('%s: names the step once, and marks it among the visible names', (status, label, step) => {
    show(status)
    expect(host.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(`Status: ${label}, step ${step} of 5`)
    const current = host.querySelector('[data-current="true"]')!
    expect(current.textContent).toBe(label)
    expect(current.closest('[aria-hidden="true"]')).not.toBeNull()
    expect(host.textContent).not.toMatch(/fixed/i)
    expect(host.textContent).not.toContain(`${step}/5`)
  })

  it('draws done in green, the step it is on in the accent; only a confirmed bug is all done', () => {
    show('fixing')
    expect(bars().map((b) => /bg-[\w-]+/.exec(b.className)![0])).toEqual(['bg-ok', 'bg-ok', 'bg-accent', 'bg-edge-subtle', 'bg-edge-subtle'])
    show('fixed')
    expect(bars().map((b) => b.className.includes('bg-ok'))).toEqual([true, true, true, false, false])
    show('verified')
    expect(bars().every((b) => b.className.includes('bg-ok'))).toBe(true)
  })

  it('says Dismissed in words, with its mark, instead of steps', () => {
    show('dismissed')
    expect(host.querySelector('[role="img"]')).toBeNull()
    expect(host.textContent).toBe('Dismissed')
    expect(host.querySelector('[data-testid="status-mark"]')?.getAttribute('data-status')).toBe('cancelled')
  })
})
