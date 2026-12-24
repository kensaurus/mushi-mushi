/**
 * @vitest-environment jsdom
 *
 * HelpNote's `lead` (text walls round 5): one visible line with the (i) beside it, the explanation
 * under both. The (i) is a real button: reachable by keyboard, named, and it says whether it is open;
 * the explanation is hidden (out of the accessibility tree) until opened, then read like any text.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HelpNote } from './HelpNote'
import { visibleText } from '../../lib/comprehension'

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

function draw() {
  act(() =>
    root.render(
      createElement(HelpNote, { lead: 'Copy it now: you won’t see it again.', label: 'About this key', className: 'text-xs', 'data-testid': 'note', children: 'It can only send reports.' }),
    ),
  )
}

describe('HelpNote with a lead line', () => {
  it('shows the line, keeps the explanation closed, and opens it from a named button', () => {
    draw()
    const note = host.querySelector('[data-testid="note"]')!
    expect(note.getAttribute('data-help-note')).toBe('')
    expect(visibleText(note)).toContain('Copy it now')
    expect(visibleText(note)).not.toContain('It can only send reports.')

    const button = note.querySelector('button')!
    expect(button.getAttribute('aria-label')).toBe('About this key')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    const body = document.getElementById(button.getAttribute('aria-controls')!)!
    expect(body.hidden).toBe(true)

    // Keyboard: the button takes focus; Enter on a button is a click.
    button.focus()
    expect(document.activeElement).toBe(button)
    act(() => button.click())
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(body.hidden).toBe(false)
    expect(visibleText(note)).toContain('It can only send reports.')
  })

  it('without a lead is a closed <details> that says in words what it opens', () => {
    act(() => root.render(createElement(HelpNote, { 'data-testid': 'plain', children: 'Words' })))
    const plain = host.querySelector('[data-testid="plain"]')!
    expect(plain.tagName).toBe('DETAILS')
    expect(plain.querySelector('summary')!.textContent).toBe('About this')
  })
})
