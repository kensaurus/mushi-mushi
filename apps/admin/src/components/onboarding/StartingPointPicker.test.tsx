/**
 * @vitest-environment jsdom
 */
/**
 * "What do you want Mushi Mushi to do first?" (ADR 0128 decision 1): a native fieldset of six radios
 * and one button, 7 controls. Choosing a radio never advances (arrow keys check radios, WAI-ARIA
 * APG); only the button or Enter does. A suggestion is pre-selected, never submitted.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StartingPointPicker } from './StartingPointPicker'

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

function render(initial: Parameters<typeof StartingPointPicker>[0]['initial'], onChoose = vi.fn()) {
  act(() => root.render(createElement(MemoryRouter, null, createElement(StartingPointPicker, { initial, onChoose }))))
  return onChoose
}
const radios = () => [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
const submit = () => host.querySelector<HTMLButtonElement>('[data-testid="starting-point-picker-submit"]')!

describe('StartingPointPicker', () => {
  it('asks one question with six answers and one button, in a labelled native radio group', () => {
    render(null)
    expect(host.querySelector('fieldset legend')!.textContent).toBe('What do you want Mushi Mushi to do first?')
    expect(radios()).toHaveLength(6)
    expect(new Set(radios().map((r) => r.name)).size).toBe(1)
    expect(host.querySelectorAll('button')).toHaveLength(1)
    expect(submit().disabled).toBe(true)
  })

  it('pre-selects a suggestion and does not submit it', () => {
    const onChoose = render('agent')
    expect(radios().find((r) => r.checked)!.value).toBe('agent')
    expect(onChoose).not.toHaveBeenCalled()
  })

  it('a changed choice never advances; Continue sends the checked answer', async () => {
    const onChoose = render('web')
    act(() => radios().find((r) => r.value === 'pr_check')!.click())
    expect(onChoose).not.toHaveBeenCalled()
    await act(async () => submit().click())
    expect(onChoose).toHaveBeenCalledWith('pr_check')
  })

  it('Enter in the form sends the answer too', async () => {
    const onChoose = render('mobile')
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(onChoose).toHaveBeenCalledWith('mobile')
  })
})
