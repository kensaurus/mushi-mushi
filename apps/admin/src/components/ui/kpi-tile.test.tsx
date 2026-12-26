/** @vitest-environment jsdom */
/** The number tiles share one panel (ADR 0147, one level of panel): a tile in a row never draws its own. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { KpiRow, KpiTile, TargetMeter } from './kpi-tile'

const draw = (el: ReturnType<typeof createElement>) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(createElement(MemoryRouter, null, el))
  return host
}
const tile = (label: string) => createElement(KpiTile, { key: label, label, value: 3, to: '/reports' })

describe('KpiRow', () => {
  it('is one panel, with every tile a cell inside it', () => {
    const host = draw(createElement(KpiRow, { label: 'Numbers', children: [tile('Open'), tile('Fixed'), tile('Late')] }))
    expect(host.querySelectorAll('.layout-section')).toHaveLength(1)
    expect(host.querySelectorAll('.layout-section .layout-nested')).toHaveLength(3)
    expect([...host.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['Open: Open›', 'Open: Fixed›', 'Open: Late›'])
  })

  it('a tile on its own is still a panel', () => {
    expect(draw(tile('Open')).querySelectorAll('.layout-section')).toHaveLength(1)
  })
})

describe('TargetMeter', () => {
  it('draws the steps of a scale as thin ticks beside the one target, all inside the track', () => {
    const host = draw(createElement(TargetMeter, { value: 0.3, target: 0.8, marks: [0.125, 1], barClass: 'bg-ok', label: '60 points, the next level is 75' }))
    const ticks = [...host.querySelectorAll<HTMLElement>('[data-meter-mark]')].map((el) => el.getAttribute('style'))
    expect(ticks).toEqual(['left:min(12.5%, calc(100% - 1px))', 'left:min(100%, calc(100% - 1px))'])
    expect(host.querySelectorAll('.w-0\\.5')).toHaveLength(1)
  })
})
