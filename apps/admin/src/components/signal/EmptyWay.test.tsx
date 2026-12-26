/** @vitest-environment jsdom */
/** The picture of an empty page: one Kenji, hidden from a screen reader, with the pose and line of its kind. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PageEmpty } from '../ui/page-layout'
import type { EmptyKind } from './EmptyWay'

const draw = (kind?: EmptyKind) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(createElement(PageEmpty, { title: 'No fixes yet', sentence: 'Open a bug to start one.', kind }))
  return host
}

describe('PageEmpty picture', () => {
  it.each([['new', 'point'], ['clear', 'allclear'], ['none', 'magnify'], ['off', 'laptop']] as const)('%s shows one %s Kenji and says nothing twice', (kind, pose) => {
    const host = draw(kind)
    const scene = host.querySelector('[data-empty-kind]')!
    expect(scene.getAttribute('data-empty-kind')).toBe(kind)
    expect(scene.getAttribute('aria-hidden')).toBe('true')
    expect([...host.querySelectorAll('[data-mascot-pose]')].map((el) => el.getAttribute('data-mascot-pose'))).toEqual([pose])
    expect(host.textContent).toBe('No fixes yetOpen a bug to start one.')
  })

  it('never claims all clear unless the page says so', () => {
    expect(draw().querySelector('[data-empty-kind]')?.getAttribute('data-empty-kind')).toBe('new')
  })

  it('dashes only what is still to come', () => {
    expect(draw('new').querySelectorAll('path[stroke-dasharray]')).toHaveLength(1)
    expect(draw('clear').querySelectorAll('path[stroke-dasharray]')).toHaveLength(0)
  })
})
