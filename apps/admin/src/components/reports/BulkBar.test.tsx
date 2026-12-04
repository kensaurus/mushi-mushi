/**
 * @vitest-environment jsdom
 *
 * Live walk 2026-12-04 (P3, ADR 0104): the bulk bar had Set status, Dismiss
 * and Send to my worker, but no "Close as fixed" with a note. With the
 * "Agent says already fixed" filter it closes those reports in one request.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BulkBar } from './BulkBar'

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

const props = { count: 3, busy: false, onClear: vi.fn(), onSetStatus: vi.fn(), onSetSeverity: vi.fn(), onDismiss: vi.fn() }

describe('BulkBar "Close as fixed"', () => {
  it('shows the button and asks the page to open its dialog', async () => {
    const onCloseFixed = vi.fn()
    await act(async () => root.render(createElement(BulkBar, { ...props, onCloseFixed })))
    const btn = host.querySelector('[data-testid="bulk-close-fixed"]') as HTMLButtonElement
    expect(btn.textContent).toBe('Close as fixed')
    await act(async () => btn.click())
    expect(onCloseFixed).toHaveBeenCalledTimes(1)
  })

  it('is locked with the rest when the selection crosses apps', async () => {
    await act(async () => root.render(createElement(BulkBar, { ...props, onCloseFixed: vi.fn(), disabledReason: 'One app at a time.' })))
    expect((host.querySelector('[data-testid="bulk-close-fixed"]') as HTMLButtonElement).disabled).toBe(true)
  })
})
