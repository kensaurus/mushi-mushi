/**
 * @vitest-environment jsdom
 *
 * Where only one pane fits, a page shows its list, and the opened row alone when it passes `back`
 * (Similar bugs, 2026-12-24). Where both fit, `back` changes nothing.
 */
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PaneBody } from './PaneBody'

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

const show = (wide: boolean, back: { label: string; noun: string; onBack: () => void; onPrevious?: () => void; onNext?: () => void } | null, bodyRef = createRef<HTMLDivElement>(), listRef = createRef<HTMLDivElement>()) =>
  act(() => root.render(createElement(MemoryRouter, null, createElement(PaneBody, {
    bodyRef, wide, id: 'test', listName: 'test list', listRef,
    list: createElement('div', { 'data-pane-row': 'a' }, createElement('button', { 'data-testid': 'row-a' }, 'THE LIST')), label: 'Row', itemId: 'a', pane: 'THE ROW', back,
  }))))
/** The list stays mounted behind an opened row, so it is still where the person left it. */
const listHidden = () => host.querySelector<HTMLElement>('[tabindex="-1"]')!.closest('[hidden]') != null
const backButton = () => host.querySelector<HTMLButtonElement>('[data-testid="pane-back"]')

describe('PaneBody', () => {
  it('where one fits and nothing is opened, only the list', () => {
    show(false, null)
    expect(listHidden()).toBe(false)
    expect(host.textContent).not.toContain('THE ROW')
  })

  it('where one fits, an opened row stands alone with a way back', () => {
    const onBack = vi.fn()
    show(false, { label: 'Back to the list', noun: 'row', onBack })
    expect(host.textContent).toContain('THE ROW')
    expect(listHidden()).toBe(true)
    act(() => backButton()!.click())
    expect(onBack).toHaveBeenCalledOnce()
  })

  it('where both fit, both show and there is no Back', () => {
    show(true, { label: 'Back to the list', noun: 'row', onBack: () => {} })
    expect(listHidden()).toBe(false)
    expect(host.textContent).toContain('THE ROW')
    expect(backButton()).toBeNull()
  })

  const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
  const back = { label: 'Back to the list', noun: 'row', onBack: () => {} }

  it('takes the keyboard to the way back when a row is opened, and back to that row', async () => {
    const body = createRef<HTMLDivElement>()
    const list = createRef<HTMLDivElement>()
    show(false, null, body, list)
    show(false, back, body, list)
    await frame()
    expect(document.activeElement).toBe(backButton())
    show(false, null, body, list)
    expect(document.activeElement?.getAttribute('data-testid')).toBe('row-a')
  })

  it('moves nothing when the page opens on a row by its link', async () => {
    show(false, back)
    await frame()
    expect(document.activeElement).toBe(document.body)
  })

  it('steps to the rows before and after, and says when there is none', () => {
    const onNext = vi.fn()
    show(false, { ...back, onNext })
    const step = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!
    act(() => step('Next row').click())
    expect(onNext).toHaveBeenCalledOnce()
    expect(step('Previous row').disabled).toBe(true)
  })
})
