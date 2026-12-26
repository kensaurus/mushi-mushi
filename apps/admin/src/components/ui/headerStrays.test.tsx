/**
 * @vitest-environment jsdom
 *
 * Batch 2 leftovers on /skills (owner shots, 2026-12-06):
 * - a stray "• —" sat left of "How this page works": the freshness line drew its dot and a dash
 *   before any data came. It now draws nothing until it has a time.
 * - a stray dot sat above "How this page works": the help trigger's unread mark. Help is not
 *   news; the trigger draws no dot (opening still marks the page's help read).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FreshnessPill } from './layout'
import { PageHelpPopover } from './help-popover'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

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

describe('header strays', () => {
  it('without live updates it says since when, as a note, and turns red only once the numbers are old', () => {
    const show = (minutes: number) => {
      act(() => root.render(createElement(FreshnessPill, { at: new Date(Date.now() - minutes * 60_000).toISOString(), channel: 'dropped' })))
      return host.querySelector<HTMLElement>('[role="status"]')!
    }
    expect(show(1).textContent).toMatch(/^Updates paused, last \d\d:\d\d$/)
    expect(show(1).className).not.toContain('danger')
    expect(show(1).dataset.notice).toBeUndefined()
    expect(show(20).className).toContain('text-danger-foreground')
    expect(show(20).dataset.notice).toBe('live updates stopped')
  })

  it('the freshness line draws nothing until it has a time', () => {
    act(() => root.render(createElement(FreshnessPill, { at: null })))
    expect(host.innerHTML).toBe('')
    act(() => root.render(createElement(FreshnessPill, { at: null, isValidating: true })))
    expect(host.innerHTML).toBe('')
    act(() => root.render(createElement(FreshnessPill, { at: new Date().toISOString() })))
    expect(host.textContent).toContain('Updated just now')
  })

  it('"How this page works" has no unread dot, even on a page whose help was never opened', () => {
    act(() =>
      root.render(
        createElement(MemoryRouter, { initialEntries: ['/skills'] }, createElement(PageHelpPopover, { title: 'Agent skills', whatIsIt: 'Skills.' })),
      ),
    )
    const trigger = host.querySelector('[data-testid="help-popover-trigger"]')!
    expect(trigger.textContent).toBe('?How this page works')
    expect(trigger.querySelector('.rounded-full.bg-brand')).toBeNull()
  })
})
