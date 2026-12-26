/**
 * @vitest-environment jsdom
 *
 * The bug panel's progress steps, drawn as the bug's way (signal/BugWay), and a screen reader hears the
 * step once.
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
/** The marks on the line, in the order of the steps, and the line as far as the bug has come. */
const marks = () => [...host.querySelectorAll<HTMLElement>('[role="img"] > span')].map((m) => m.className)
const line = () => host.querySelectorAll('[role="img"] > svg path')[2]!.getAttribute('class')

describe('StatusStepper', () => {
  it('has a mark for every step, and one of them holds the icon of where it is', () => {
    show('fixing')
    expect(marks()).toHaveLength(5)
    expect(host.querySelectorAll('[role="img"] > span > svg')).toHaveLength(1)
  })

  it.each([
    ['new', 'Received', 1],
    ['classified', 'Sorted', 2],
    ['reopened', 'Sorted', 2],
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

  it('draws where it has been in ink; only a confirmed bug is green, and all of it', () => {
    show('fixing')
    expect(marks().map((c) => /bg-[\w-]+/.exec(c)![0])).toEqual(['bg-fg', 'bg-fg', 'bg-fg', 'bg-surface-raised', 'bg-surface-raised'])
    show('fixed')
    expect(line()).toBe('stroke-fg')
    expect(marks().some((c) => c.includes('bg-ok'))).toBe(false)
    show('verified')
    expect(line()).toBe('stroke-ok')
    expect(marks().every((c) => c.includes('bg-ok'))).toBe(true)
  })

  it('says Dismissed in words, with its mark, instead of steps', () => {
    show('dismissed')
    expect(host.querySelector('[role="img"]')).toBeNull()
    expect(host.textContent).toBe('Dismissed')
    expect(host.querySelector('[data-testid="status-mark"]')?.getAttribute('data-status')).toBe('cancelled')
  })
})
