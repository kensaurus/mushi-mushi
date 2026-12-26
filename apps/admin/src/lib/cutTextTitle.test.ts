/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Tooltip } from '../components/ui'
import { titleCutText } from './cutTextTitle'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function put(html: string, widths: { scroll: number; client: number }): HTMLElement {
  document.body.innerHTML = html
  const box = document.querySelector<HTMLElement>('[data-box]')!
  Object.defineProperty(box, 'scrollWidth', { value: widths.scroll, configurable: true })
  Object.defineProperty(box, 'clientWidth', { value: widths.client, configurable: true })
  return box
}
const CUT = 'overflow-x:hidden;text-overflow:ellipsis;white-space:nowrap'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('titleCutText', () => {
  it('gives a cut name its whole text, also when the pointer is on a word inside it', () => {
    const box = put(`<p data-box style="${CUT}">Tally <b>Household</b></p>`, { scroll: 200, client: 80 })
    titleCutText(box.querySelector('b'))
    expect(box.title).toBe('Tally Household')
  })

  it('leaves text that fits alone, and takes its own title back when the text fits again', () => {
    const box = put(`<p data-box style="${CUT}">Tally</p>`, { scroll: 200, client: 80 })
    titleCutText(box)
    expect(box.title).toBe('Tally')
    Object.defineProperty(box, 'clientWidth', { value: 200, configurable: true })
    titleCutText(box)
    expect(box.hasAttribute('title')).toBe(false)
  })

  it('never writes over a title or a tooltip that is there', () => {
    const own = put(`<p title="Opened 12 December"><span data-box style="${CUT}">12 Dec</span></p>`, { scroll: 200, client: 80 })
    titleCutText(own)
    expect(own.hasAttribute('title')).toBe(false)
    const tip = put(`<p data-box aria-describedby="t" style="${CUT}">12 Dec</p>`, { scroll: 200, client: 80 })
    titleCutText(tip)
    expect(tip.hasAttribute('title')).toBe(false)
    act(() => createRoot(document.body.appendChild(document.createElement('div'))).render(createElement(Tooltip, { content: 'The whole name', children: createElement('span', { 'data-inside': '', style: { overflowX: 'hidden', textOverflow: 'ellipsis' } }, 'Tal') })))
    const inside = document.querySelector<HTMLElement>('[data-inside]')!
    Object.defineProperty(inside, 'scrollWidth', { value: 200 })
    titleCutText(inside)
    expect(inside.hasAttribute('title')).toBe(false)
  })
})
