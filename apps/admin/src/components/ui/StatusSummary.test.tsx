/**
 * @vitest-environment jsdom
 */
/**
 * StatusSummary (console IA rule 2): every row links to where its part lives, OK rows included.
 * On Security only 2 of 5 "Ready to ship?" rows linked anywhere (owner, 2026-12-07).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StatusSummary } from './StatusSummary'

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

describe('StatusSummary', () => {
  it('links every row, OK ones too, to its tab, anchor or page', () => {
    const rows = [
      { id: 'data', label: 'Supabase data', state: 'needs_you' as const, line: '1 open finding', to: '/security?tab=findings', linkText: 'Findings' },
      { id: 'probes', label: 'Endpoint probes', state: 'not_checked' as const, line: 'Not set up', to: '#set-up-probes', linkText: 'Set up probes' },
      { id: 'gate', label: 'Quality gate on AI fixes', state: 'ok' as const, line: 'No AI fix waits', to: '/fixes', linkText: 'Open Fixes' },
    ]
    act(() => root.render(createElement(MemoryRouter, null, createElement(StatusSummary, { label: 'Ready to ship?', tone: 'warn', headline: 'Not proven ready', rows }))))
    const hrefs = rows.map((r) => host.querySelector(`[data-testid="status-summary-row-${r.id}"] a`)?.getAttribute('href'))
    expect(hrefs).toEqual(['/security?tab=findings', '#set-up-probes', '/fixes'])
    expect(host.querySelector('[data-testid="status-summary-row-gate"] a')!.textContent).toBe('Open Fixes →')
  })
})
