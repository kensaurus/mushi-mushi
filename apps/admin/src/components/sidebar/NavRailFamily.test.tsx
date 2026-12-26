/**
 * @vitest-environment jsdom
 *
 * The rail's word under each icon, and the pages under a page opened beside its row, by hand and by key.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NavRailFamily } from './NavRailFamily'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const Icon = () => <svg />
let host: HTMLDivElement
let root: Root
const row = () => host.querySelector<HTMLElement>('a[href="/reports"]')!
const panel = () => document.querySelector<HTMLElement>('[data-testid="nav-rail-family"]')
const press = (key: string) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })

beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(
    <MemoryRouter>
      <NavRailFamily
        to="/reports" label="Bugs" description="Every bug." icon={Icon} active={false} badge={null}
        groups={[{ id: 'g', title: 'Reporters', pages: [{ path: '/clusters', label: 'Same bug, many reports', icon: Icon, current: false }, { path: '/spam', label: 'Spam', icon: Icon, current: true }] }]}
      />
    </MemoryRouter>,
  ))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('NavRailFamily', () => {
  it('shows the word, and says in words that there are pages under it', () => {
    expect(row().querySelector('.nav-rail-word')?.textContent).toBe('Bugs')
    expect(document.getElementById(row().getAttribute('aria-describedby')!)?.textContent).toContain('Right arrow lists the 2 pages under it.')
    expect(row().getAttribute('aria-expanded')).toBe('false')
  })

  it('opens with the Right arrow, walks with the arrows, and Esc goes back to the row', () => {
    act(() => row().focus())
    press('ArrowRight')
    expect(row().getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement?.textContent).toBe('Same bug, many reports')
    press('ArrowDown')
    expect(document.activeElement?.textContent).toBe('Spam')
    expect(document.activeElement?.getAttribute('aria-current')).toBe('page')
    press('Escape')
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(row())
  })

  it('opens when pointed at and closes a moment after, unless the pointer is in it', () => {
    const over = (el: Element, related: Element | null) => act(() => { el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: related })) })
    const out = (el: Element, related: Element | null) => act(() => { el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: related })) })
    over(row(), null)
    act(() => { vi.advanceTimersByTime(150) })
    expect(panel()).not.toBeNull()
    out(row(), document.body)
    over(panel()!, document.body)
    act(() => { vi.advanceTimersByTime(400) })
    expect(panel()).not.toBeNull()
    out(panel()!, document.body)
    act(() => { vi.advanceTimersByTime(400) })
    expect(panel()).toBeNull()
  })
})
