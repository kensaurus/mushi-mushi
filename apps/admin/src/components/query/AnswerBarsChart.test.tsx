/**
 * @vitest-environment jsdom
 *
 * Bars start at zero with their number beside them; other answers stay a table.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactElement } from 'react'
import { describe, expect, it } from 'vitest'
import { AnswerBarsChart } from './AnswerBarsChart'

const doc = (el: ReactElement) => new DOMParser().parseFromString(renderToStaticMarkup(el), 'text/html')

describe('AnswerBarsChart', () => {
  it('starts every bar at zero and prints its number', () => {
    const d = doc(<AnswerBarsChart rows={[{ category: 'bug', report_count: 1200 }, { category: 'visual', report_count: 300 }]} />)
    expect([...d.querySelectorAll('[data-testid="answer-bar"]')].map((b) => (b as HTMLElement).style.width)).toEqual(['100%', '25%'])
    expect(d.querySelector('figcaption')?.textContent).toBe('report count per category')
    expect(d.body.textContent).toContain('1,200')
  })

  it('leaves an answer it cannot draw to the table', () => {
    expect(renderToStaticMarkup(<AnswerBarsChart rows={[{ id: 1, a: 'x', b: 'y' }]} />)).toBe('')
  })
})
