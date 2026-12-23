/**
 * @vitest-environment jsdom
 *
 * The line between the list and the open thing: it moves by hand and by key, the width is remembered, and
 * a width that no longer makes sense is not.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ListDetailSplit } from './ListDetailSplit'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const KEY = 'mushi:ui:split:t'
const mount = (only: 'list' | 'detail' | null = null) => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<ListDetailSplit id="t" listName="bug list" only={only} onPaper="detail" list={<p>the list</p>} detail={<p>the bug</p>} />))
}
const unmount = () => {
  act(() => root.unmount())
  host.remove()
}
const line = () => host.querySelector<HTMLElement>('[role="separator"]')!
const columns = () => host.querySelector<HTMLElement>('[data-testid="list-detail-split"]')!.style.gridTemplateColumns
const press = (key: string) => act(() => { line().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })

beforeEach(() => {
  window.localStorage.clear()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 640, left: 0 } as DOMRect)
})
afterEach(() => {
  unmount()
  vi.restoreAllMocks()
})

describe('ListDetailSplit', () => {
  it('moves with the arrow keys, is remembered, and Enter gives the usual width back', () => {
    mount()
    expect(line().getAttribute('aria-label')).toBe('Width of the bug list')
    press('ArrowRight')
    expect(line().getAttribute('aria-valuenow')).toBe('42')
    unmount()
    mount()
    expect(line().getAttribute('aria-valuenow')).toBe('42')
    expect(columns()).toContain('42rem')
    press('Enter')
    expect(columns()).not.toContain('42rem')
  })

  it('says the width it really has when nobody set one', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 832, left: 0 } as DOMRect)
    mount()
    expect(line().getAttribute('aria-valuenow')).toBe('52')
    expect(line().getAttribute('aria-valuetext')).toBe('Usual width, 52 rem')
  })

  it('prints the pane the page names, and never the line', () => {
    mount()
    const kept = () => [...host.querySelectorAll('p')].filter((p) => !p.closest('.no-print')).map((p) => p.textContent)
    expect(kept()).toEqual(['the bug'])
    expect(line().classList.contains('no-print')).toBe(true)
    act(() => root.render(<ListDetailSplit id="t" listName="bug list" only={null} onPaper="list" list={<p>the list</p>} detail={<p>the bug</p>} />))
    expect(kept()).toEqual(['the list'])
  })

  it('ignores a stored width outside its limits', () => {
    window.localStorage.setItem(KEY, '{"v":1,"value":900}')
    mount()
    expect(columns()).not.toContain('900')
  })

  it('with one pane there is no line, and the hidden list stays mounted', () => {
    mount('detail')
    expect(line()).toBeNull()
    expect(host.textContent).toContain('the list')
    expect([...host.querySelectorAll('[hidden]')].map((e) => e.textContent)).toEqual(['the list'])
  })
})
