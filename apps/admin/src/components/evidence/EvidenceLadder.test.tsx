/**
 * @vitest-environment jsdom
 *
 * The evidence ladder (ADR 0133) is a drawing with one spoken sentence: the bars fill up to the
 * level, the three kinds of sign are icons, a disagreement shows ≠, and the "?" opens the public
 * page on why Mushi Mushi shows evidence instead of a model's own percentage.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EVIDENCE_DOCS_PATH, EvidenceLadder, ladderLabel, type EvidenceLadderValue } from './EvidenceLadder'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const show = (value: EvidenceLadderValue, props: { showSigns?: boolean; showWords?: boolean; showHelp?: boolean } = {}) => {
  act(() => root.render(<EvidenceLadder value={value} {...props} />))
  return host.querySelector('[data-testid="evidence-ladder"]')!
}

describe('EvidenceLadder', () => {
  it('fills the bars up to the level and speaks the whole state once', () => {
    const el = show({ level: 'E2', qualifier: null, signs: ['symbol', 'icon'], contradiction: null })
    expect(el.querySelectorAll('[data-filled="true"]')).toHaveLength(3)
    expect(el.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Evidence: Two kinds of evidence agree (words, picture)')
    expect(el.textContent).toContain('Two kinds of evidence agree')
  })

  it('draws each kind of sign as present or missing, never as a sentence', () => {
    const el = show({ level: 'E1', qualifier: null, signs: ['index'], contradiction: null })
    expect(el.querySelector('[data-sign="index"]')!.getAttribute('data-present')).toBe('true')
    expect(el.querySelector('[data-sign="symbol"]')!.getAttribute('data-present')).toBe('false')
    expect(el.querySelector('[data-sign="icon"]')!.getAttribute('data-present')).toBe('false')
  })

  it('marks a disagreement between kinds with ≠ and says what disagrees', () => {
    const value: EvidenceLadderValue = { level: 'E1', qualifier: null, signs: ['symbol', 'index'], contradiction: 'the screen said saved, the log says the write failed' }
    const el = show(value)
    expect(el.querySelector('[data-testid="evidence-ladder-contradiction"]')!.textContent).toBe('≠')
    expect(ladderLabel(value)).toBe('One sign (words, trace). Two kinds disagree: the screen said saved, the log says the write failed')
  })

  it('leads a calibrated probability with its word, never a number', () => {
    const el = show({ level: 'E2', qualifier: 'likely', signs: ['symbol', 'index'], contradiction: null })
    expect(el.textContent).toContain('Likely, two kinds of evidence agree')
    expect(el.textContent).not.toMatch(/\d+\s?%/)
  })

  it('links "?" to the public page, and can drop the words, icons and link in a dense cell', () => {
    const el = show({ level: 'E0', qualifier: null, signs: [], contradiction: null })
    expect(el.querySelector('a')!.getAttribute('href')).toContain(EVIDENCE_DOCS_PATH)
    const dense = show({ level: 'E0', qualifier: null, signs: [], contradiction: null }, { showSigns: false, showWords: false, showHelp: false })
    expect(dense.querySelector('a')).toBeNull()
    expect(dense.querySelector('[data-sign]')).toBeNull()
    expect(dense.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Evidence: Guess')
  })
})
