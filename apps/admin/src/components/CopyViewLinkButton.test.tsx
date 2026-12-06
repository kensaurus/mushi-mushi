/**
 * @vitest-environment jsdom
 *
 * The copy-link control in every page header showed only a chain icon
 * (Mushi report 3d5c1f99). It must carry a visible action label, copy the
 * filtered URL on click and say "Copied" once the write succeeds. Layout in
 * a narrow header is checked in a real browser: CopyViewLinkButton.browser.test.tsx.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('./ui', () => ({ Tooltip: ({ children }: { children: ReactNode }) => children }))

import { CopyViewLinkButton, copyLinkLabel } from './CopyViewLinkButton'

let container: HTMLDivElement
let root: Root
let startUrl: string

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  startUrl = window.location.href
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  window.history.replaceState(null, '', startUrl)
  Reflect.deleteProperty(navigator, 'clipboard')
  vi.unstubAllGlobals()
})

describe('CopyViewLinkButton', () => {
  // Owner 2026-12-06: an icon button beside the title; its words are the name and the tooltip.
  it('is an icon button named "Copy link to this ..." with no visible words', () => {
    act(() => root.render(createElement(CopyViewLinkButton)))
    const button = container.querySelector('button')
    expect(button?.getAttribute('aria-label')).toMatch(/^Copy link to this /)
    expect(button?.textContent?.trim()).toBe('')
  })

  // Whether the wider labelled button still fits a crowded header is a layout
  // question jsdom cannot answer: CopyViewLinkButton.browser.test.tsx measures
  // it in Chromium at 320–1024px.

  it('copies the filtered view URL and shows "Copied" after the write succeeds', async () => {
    window.history.replaceState(null, '', '/reports?status=open&severity=high#focus')
    const filteredUrl = window.location.href
    let resolveWrite: () => void = () => {}
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve
        }),
    )
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    act(() => root.render(createElement(CopyViewLinkButton)))
    const button = container.querySelector('button')!

    await act(async () => {
      button.click()
    })
    expect(writeText).toHaveBeenCalledWith(filteredUrl)
    // Not confirmed until the clipboard write resolves.
    expect(button.getAttribute('aria-label')).toMatch(/^Copy link to this /)

    await act(async () => {
      resolveWrite()
    })
    expect(button.getAttribute('aria-label')).toBe('View link copied')
  })

  // Scorecard 2026-12-03: Connect and Settings, which have no filters, offered to copy 'this filtered view'.
  it('says filtered view only when the URL carries a filter', () => {
    expect(copyLinkLabel('')).toBe('Copy link to this page')
    expect(copyLinkLabel('?project=p1&org=o1')).toBe('Copy link to this page')
    expect(copyLinkLabel('?project=p1&status=open')).toBe('Copy link to this filtered view')
    expect(copyLinkLabel('?tab=signals')).toBe('Copy link to this filtered view')
  })

  it('labels the button for the page it is on', () => {
    window.history.replaceState(null, '', '/settings?project=p1')
    act(() => root.render(createElement(CopyViewLinkButton)))
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('Copy link to this page')
  })
})
