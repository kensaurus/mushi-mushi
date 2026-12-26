/**
 * @vitest-environment jsdom
 *
 * The earlier searches: a row opens its findings, a long list shows its newest first. The mode and age filters
 * went with the History tab: the list holds the newest fifty and the page has one box, the search.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ResearchSessionTable } from './ResearchSessionTable'
import type { SessionRow } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const row = (i: number, over: Partial<SessionRow> = {}): SessionRow => ({ id: `s${i}`, query: `question ${i}`, mode: 'search', result_count: 3, created_at: '2026-12-20T10:00:00Z', ...over })
const rows = () => [...host.querySelectorAll('[data-testid="research-session"]')]

it('opens the findings of the search that is pressed, and says which one is open', () => {
  const onOpenSession = vi.fn()
  act(() => root.render(createElement(ResearchSessionTable, { sessions: [row(1), row(2, { result_count: 0 })], onOpenSession, activeSessionId: 's1' })))
  expect(rows()[0]!.textContent).toContain('Open above')
  expect(rows()[1]!.textContent).toContain('Nothing found')
  act(() => rows()[1]!.querySelector('button')!.click())
  expect(onOpenSession).toHaveBeenCalledWith('s2')
})

it('shows twelve and the rest on request', () => {
  act(() => root.render(createElement(ResearchSessionTable, { sessions: Array.from({ length: 50 }, (_, i) => row(i)), onOpenSession: () => {} })))
  expect(rows()).toHaveLength(12)
  act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show all 50')!.click())
  expect(rows()).toHaveLength(50)
})
