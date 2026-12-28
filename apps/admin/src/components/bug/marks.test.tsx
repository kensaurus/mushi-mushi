// @vitest-environment jsdom
/**
 * A severity is a shape and a word as well as a colour, one nobody checked says so in words, and a picture
 * beside a word is never read out (ADR 0169).
 */
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AgeBar } from './AgeBar'
import { SeverityBlock } from './SeverityBlock'
import { StateMark } from './StateMark'
import type { BugPlace } from '../../lib/bugLook'

const draw = (el: ReactElement) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(el)
  return host.firstElementChild as HTMLElement
}

describe('SeverityBlock', () => {
  it('has its own shape for every severity', () => {
    const shapes = ['critical', 'high', 'medium', 'low', null].map((severity) => draw(h(SeverityBlock, { row: { severity } })).querySelector('svg')!.innerHTML)
    expect(new Set(shapes).size).toBe(5)
  })

  it('stripes only a finding read in the code that nobody checked, and says it in words', () => {
    const at = (known_by: string | null, evidence_level: string | null) => draw(h(SeverityBlock, { row: { severity: 'high', known_by, evidence_level } }))
    const guess = at('inferred', 'suspected')
    expect(guess.dataset.unsure).toBe('true')
    expect(guess.textContent).toContain('nobody has checked it')
    for (const sure of [at('inferred', 'verified'), at('observed', null), at(null, null)]) {
      expect(sure.dataset.unsure).toBeUndefined()
      expect(sure.textContent).toBe('High')
    }
  })

  it('says a missing severity, and never stripes it', () => {
    const none = draw(h(SeverityBlock, { row: { severity: null, known_by: 'inferred' } }))
    expect(none.textContent).toBe('Not scored')
    expect(none.dataset.unsure).toBeUndefined()
  })
})

describe('StateMark', () => {
  it('draws every place differently and is left out of what is read aloud', () => {
    const places: BugPlace[] = ['new', 'no_cause', 'weak', 'likely', 'check', 'you', 'fixing', 'failed', 'review', 'merged', 'live', 'confirmed', 'closed']
    const drawn = places.map((place) => draw(h(StateMark, { place, severity: 'high' })))
    expect(new Set(drawn.map((el) => el.innerHTML)).size).toBe(places.length)
    for (const el of drawn) expect(el.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('AgeBar', () => {
  it('fills one step more for each stretch of time, and draws nothing without a date', () => {
    const filled = (days: number) => draw(h(AgeBar, { at: new Date(Date.now() - days * 86_400_000).toISOString() })).querySelectorAll('[data-on]').length
    expect([0.5, 3, 20, 90].map(filled)).toEqual([1, 2, 3, 4])
    expect(renderToStaticMarkup(h(AgeBar, { at: null }))).toBe('')
  })
})
