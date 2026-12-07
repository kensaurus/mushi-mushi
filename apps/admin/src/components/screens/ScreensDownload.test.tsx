/**
 * @vitest-environment jsdom
 *
 * FILE: ScreensDownload.test.tsx
 * PURPOSE: Download is a button that saves at once. With nothing to save it
 *          is disabled for a pointer and a keyboard, and the counts sit beside
 *          it as muted text.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NOTHING_TO_DOWNLOAD, ScreensDownload } from './ScreensDownload'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const label = 'Download all 3 (with 1 not scored)'

describe('Screens download', () => {
  it('downloads at once, and stays disabled for pointer and keyboard when there is nothing to save', () => {
    const onDownload = vi.fn()
    const render = (disabled: boolean) =>
      act(() => root.render(createElement(ScreensDownload, { label, busy: null, disabled, onDownload })))
    render(false)
    expect(host.querySelector('summary')).toBeNull()
    expect(host.querySelector('details')).toBeNull()
    const go = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Download')!
    expect(go.disabled).toBe(false)
    expect(host.querySelector('p')?.className).toContain('text-fg-muted')
    expect(host.querySelector('p')?.textContent).toBe(label)
    act(() => go.click())
    expect(onDownload).toHaveBeenCalledTimes(1)

    render(true)
    const off = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Download')!
    expect(off.disabled).toBe(true)
    act(() => {
      off.click()
      off.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      off.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    })
    expect(onDownload).toHaveBeenCalledTimes(1)
  })

  // R4 run 3: a disabled Download gave no reason. The line beside it says why, and the button points to it.
  it('says why it is off when there is nothing to save', () => {
    act(() => root.render(createElement(ScreensDownload, { label: 'Download all', busy: null, disabled: true, onDownload: () => {} })))
    const line = host.querySelector('[data-testid="screens-download-line"]')!
    expect(line.textContent).toBe(NOTHING_TO_DOWNLOAD)
    const off = host.querySelector('button')!
    expect(off.getAttribute('aria-describedby')).toBe(line.id)
    act(() => root.render(createElement(ScreensDownload, { label, busy: null, disabled: false, onDownload: () => {} })))
    expect(host.querySelector('[data-testid="screens-download-line"]')!.textContent).toBe(label)
  })
})
