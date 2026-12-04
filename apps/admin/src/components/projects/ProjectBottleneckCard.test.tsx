/**
 * @vitest-environment jsdom
 *
 * Owner, 2026-12-04: Manage apps > Your apps showed "● D  Auto-fix stopped on 10 reports" — the
 * D was the Do-stage letter, read as a stray glyph or a grade — and three underlined, cut-off
 * links under it. The callout opens with its sentence; its report links are plain rows.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProjectBottleneckCard } from './ProjectBottleneckCard'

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

const fixes = [1, 2, 3].map((i) => ({
  id: `f${i}`,
  report_id: `r${i}-0000-0000`,
  error_head: 'The checks failed on the PR.',
  report_title: `Header controls lack visible labels explaining their actions, number ${i}`,
}))

function renderCard(stage: 'plan' | 'do' | 'check' | 'act') {
  act(() =>
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(ProjectBottleneckCard, {
          projectId: 'p1',
          stage,
          label: '10 reports still unfixed after an auto-fix attempt',
          count: 10,
          failedFixesPreview: fixes,
        }),
      ),
    ),
  )
}

/** Elements whose own text is one capital letter: a stage letter, a grade, a stray glyph. */
function loneLetters(el: HTMLElement): string[] {
  return [...el.querySelectorAll('*')]
    .filter((n) => {
      const own = [...n.childNodes].filter((c) => c.nodeType === Node.TEXT_NODE).map((c) => c.textContent ?? '').join('').trim()
      return /^[A-Z]$/.test(own)
    })
    .map((n) => n.outerHTML)
}

describe('ProjectBottleneckCard', () => {
  it.each(['plan', 'do', 'check', 'act'] as const)('opens with the sentence, no lone stage letter (%s)', (stage) => {
    renderCard(stage)
    expect(loneLetters(host)).toEqual([])
    const first = (host.textContent ?? '').trim()
    expect(first).not.toMatch(/^[PDCA](\s|[A-Z])/)
  })

  it('lists the stopped reports as plain rows, underlined only on hover', () => {
    renderCard('do')
    const links = [...host.querySelectorAll<HTMLAnchorElement>('li a')]
    expect(links).toHaveLength(3)
    for (const a of links) {
      const cls = a.className.split(/\s+/)
      expect(cls).not.toContain('underline')
      expect(cls).toContain('hover:underline')
      expect(a.getAttribute('title')).toBe(a.textContent)
    }
  })
})
