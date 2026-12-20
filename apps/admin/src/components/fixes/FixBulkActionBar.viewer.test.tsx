/**
 * @vitest-environment jsdom
 *
 * Lead, 2026-12-18: a viewer may not start a fix, so the Fixes page passes no retry handler and the
 * bulk bar shows no Retry; the page wires every retry through its fix gate (lib/fixGate).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FixBulkActionBar } from './FixBulkActionBar'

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

function show(onRetrySelected?: () => void) {
  act(() => {
    root.render(createElement(FixBulkActionBar, {
      visibleCount: 3, filterLabel: null, allVisibleSelected: false, someVisibleSelected: true, onToggleSelectAll: vi.fn(),
      selectedCount: 2, mergeableCount: 0, failedCount: 2, onMergeSelected: vi.fn(), onRetrySelected, onClear: vi.fn(),
    }))
  })
}
const retry = () => [...host.querySelectorAll('button')].find((b) => /^Retry/.test(b.textContent ?? ''))

describe('FixBulkActionBar', () => {
  it('offers Retry with a handler, and none without one', () => {
    show(vi.fn())
    expect(retry()).toBeDefined()
    show(undefined)
    expect(retry()).toBeUndefined()
  })
})

describe('the Fixes page', () => {
  const page = readFileSync(resolve(__dirname, '../../pages/FixesPage.tsx'), 'utf8')
  it('passes every retry only when the reader may start a fix, and the line to a viewer', () => {
    expect(page).toContain('const fixGate = useFixGate(activeProjectId)')
    expect(page).toContain("const mayStartFix = fixGate === 'can'")
    expect(page).toContain('...(failedFixes.length > 0 && mayStartFix')
    expect(page).toMatch(/onRetry=\{mayStartFix \? \(list, label, otherAgent\) =>/)
    expect(page).toContain("retryNote={fixGate === 'viewer' ? FIX_VIEWER_LINE : null}")
    expect(page).toMatch(/onRetrySelected=\{mayStartFix \? \(\) =>/)
    expect(page).toContain('onRetry={mayStartFix ? requestRetryOne : undefined}')
  })
})
