/**
 * @vitest-environment jsdom
 */

/**
 * The Fixes queue's andon (ADR 0092): one line per cause (why, how many, since when) and one
 * link to Safety stops; nothing when no stop is open. The block must read.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FixStopsAndon, stopCauseLabel } from './FixStopsAndon'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (stops: Parameters<typeof FixStopsAndon>[0]['stops']) =>
  act(() => root.render(createElement(MemoryRouter, null, createElement(FixStopsAndon, { stops, now: new Date('2026-12-08T12:00:00Z') }))))

describe('FixStopsAndon', () => {
  it('names each cause with its count and since when, and links to where reset lives', () => {
    render([
      { cause: 'regressions', count: 2, since: '2026-12-05T08:00:00Z' },
      { cause: 'spend_spike', count: 1, since: '2026-12-07T10:00:00Z' },
    ])
    const rows = Array.from(container.querySelectorAll('[data-testid="fix-stops-andon-row"]')).map((r) => r.textContent)
    expect(rows[0]).toContain('Merged fixes broke things')
    expect(rows[0]).toContain('2 stops')
    expect(rows[0]).toContain('since ')
    expect(rows[1]).toContain('AI spend jumped far above usual')
    expect(rows[1]).toContain('1 stop')
    const links = Array.from(container.querySelectorAll('a'))
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/health?view=safety'])
    expect(container.querySelector('[data-status-word="blocks"]')).not.toBeNull()
    // Codes never show.
    expect(container.textContent).not.toMatch(/regressions|spend_spike/)
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('draws nothing with no open stop or no answer', () => {
    render([])
    expect(container.querySelector('[data-testid="fix-stops-andon"]')).toBeNull()
    render(null)
    expect(container.querySelector('[data-testid="fix-stops-andon"]')).toBeNull()
  })

  it('has a plain fallback for a cause it does not know', () => {
    expect(stopCauseLabel('something_new')).toBe('Paused for safety')
  })
})
