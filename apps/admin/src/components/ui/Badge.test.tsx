/**
 * @vitest-environment jsdom
 */

/**
 * The console's one label (ADR 0077, owner 2026-12-01: "weird text floating
 * in background color"). A label is never a tinted box hugging its words:
 * a state is a dot + word, a tag is outlined on the panel colour, a score is
 * a numeric pill, a count is plain digits or a solid pill.
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Badge, CountBadge, ScoreBadge, SeverityPill } from './layout'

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

function render(el: ReactElement): HTMLElement {
  act(() => root.render(el))
  return container.firstElementChild as HTMLElement
}

/** A tinted wash behind words: the shape this primitive must never draw. */
const TINT = /\bbg-(?:ok|warn|danger|info|accent|brand|sev-medium)-(?:muted|subtle)\b|\bbg-surface-overlay\b|\binset-ring\b/

describe('Badge', () => {
  it('draws a status tone as a dot and the word, with no box', () => {
    const el = render(createElement(Badge, { tone: 'danger', children: 'Serious' }))
    expect(el.dataset.badge).toBe('dot')
    expect(el.textContent).toBe('Serious')
    expect(el.className).not.toMatch(TINT)
    expect(el.className).not.toMatch(/\bborder\b|\brounded/)
    expect(el.className).toContain('text-fg-secondary')
    const dot = el.querySelector('[data-testid="badge-dot"]')!
    expect(dot.className).toContain('bg-danger')
    expect(dot.getAttribute('aria-hidden')).toBe('true')
  })

  it('maps the six named variants onto the tone scale', () => {
    const cases: Array<[string, string, string]> = [
      ['success', 'dot', 'ok'],
      ['warning', 'dot', 'warn'],
      ['danger', 'dot', 'danger'],
      ['info', 'dot', 'info'],
      ['neutral', 'tag', 'neutral'],
    ]
    for (const [variant, shape, tone] of cases) {
      const el = render(createElement(Badge, { variant: variant as 'success', children: variant }))
      expect(el.dataset.badge, variant).toBe(shape)
      expect(el.dataset.tone, variant).toBe(tone)
    }
  })

  it('draws neutral as an outlined tag on the panel colour with real padding', () => {
    const el = render(createElement(Badge, { children: 'Beta' }))
    expect(el.dataset.badge).toBe('tag')
    expect(el.className).not.toMatch(TINT)
    // ADR 0099: a lighter outline (border-rule), no panel fill, a 3 px control radius.
    for (const cls of ['border', 'border-rule', 'bg-transparent', 'px-1', 'min-h-5', 'rounded-xs']) {
      expect(el.className.split(/\s+/)).toContain(cls)
    }
    expect(el.querySelector('[data-testid="badge-dot"]')).toBeNull()
  })

  it('brand is a tag too: the plan and Beta are facts, not states', () => {
    expect(render(createElement(Badge, { tone: 'brand', children: 'Beta' })).dataset.badge).toBe('tag')
  })

  it('`dot` keeps a neutral state in the dot shape beside its siblings', () => {
    const el = render(createElement(Badge, { tone: 'neutral', dot: true, children: 'Other' }))
    expect(el.dataset.badge).toBe('dot')
    expect(el.querySelector('[data-testid="badge-dot"]')!.className).toContain('bg-fg-faint')
  })

  it('an icon replaces the dot and takes the tone colour', () => {
    const el = render(createElement(Badge, { tone: 'warn', icon: '⚠', children: 'Check' }))
    expect(el.querySelector('[data-testid="badge-dot"]')).toBeNull()
    expect(el.querySelector('[aria-hidden="true"]')!.className).toContain('text-warn')
  })

  it('a recipe passed through className becomes the label shape in that tone, its wash dropped', () => {
    const warn = render(createElement(Badge, { className: 'bg-warn-muted text-warn-foreground inset-ring inset-ring-warn-edge shrink-0', children: 'Open' }))
    expect(warn.dataset.badge).toBe('dot')
    expect(warn.dataset.tone).toBe('warn')
    expect(warn.className).not.toMatch(TINT)
    expect(warn.className).toContain('shrink-0')
    const grey = render(createElement(Badge, { className: 'bg-surface-overlay text-fg-muted font-mono', children: 'main' }))
    expect(grey.dataset.badge).toBe('tag')
    expect(grey.className).not.toMatch(TINT)
    expect(grey.className).toContain('font-mono')
    const failed = render(createElement(Badge, { className: 'bg-st-failed-soft text-st-failed-ink', children: 'Failed' }))
    expect(failed.dataset.tone).toBe('danger')
  })

  it('passes role, data-testid and aria-hidden through', () => {
    const el = render(createElement(Badge, { tone: 'danger', role: 'status', 'data-testid': 'x', children: 'Failed' }))
    expect(el.getAttribute('role')).toBe('status')
    expect(el.getAttribute('data-testid')).toBe('x')
  })
})

describe('ScoreBadge', () => {
  it('is a clean numeric pill with its band as the dot', () => {
    const cases: Array<[number, string]> = [[3, 'bg-danger'], [4, 'bg-danger'], [5, 'bg-warn'], [6, 'bg-warn'], [7, 'bg-ok'], [10, 'bg-ok']]
    for (const [score, dot] of cases) {
      const el = render(createElement(ScoreBadge, { score }))
      expect(el.dataset.badge).toBe('score')
      expect(el.textContent).toBe(`${score}/10`)
      expect(el.getAttribute('aria-label')).toBe(`Score ${score} out of 10`)
      expect(el.className).toMatch(/rounded-full/)
      expect(el.className).toMatch(/tabular-nums/)
      expect(el.className).not.toMatch(TINT)
      expect(el.querySelector('[data-testid="badge-dot"]')!.className, String(score)).toContain(dot)
    }
  })

  it('drops "/10" in a column already headed Score', () => {
    expect(render(createElement(ScoreBadge, { score: 8, showMax: false })).textContent).toBe('8')
  })
})

describe('CountBadge', () => {
  it('is plain digits for inventory', () => {
    const el = render(createElement(CountBadge, { count: 13 }))
    expect(el.textContent).toBe('13')
    expect(el.className).not.toMatch(/\bbg-/)
  })

  it('is a solid pill with its own ink when it needs you, never a wash', () => {
    const el = render(createElement(CountBadge, { count: 9, tone: 'warn', label: '9 fixes need you' }))
    expect(el.className).toContain('bg-warn-fill')
    expect(el.className).toContain('text-warn-fill-fg')
    expect(el.className).not.toMatch(TINT)
    expect(el.className).toContain('h-5')
    expect(el.getAttribute('aria-label')).toBe('9 fixes need you')
  })

  it('caps at 99+', () => {
    expect(render(createElement(CountBadge, { count: 140 })).textContent).toBe('99+')
  })
})

describe('SeverityPill', () => {
  it('is its shape in its colour and the word, with no box', () => {
    const el = render(createElement(SeverityPill, { severity: 'critical' }))
    expect(el.textContent).toBe('Critical')
    expect(el.className).not.toMatch(TINT)
    expect(el.className).not.toMatch(/\brounded/)
    expect(el.querySelector('[data-severity-mark="critical"]')!.getAttribute('class')).toContain('fill-sev-critical')
    expect(el.getAttribute('aria-label')).toBe('Severity Critical')
  })

  it('tells what failed and what needs you by shape, not by colour alone', () => {
    const shape = (tone: 'ok' | 'warn' | 'danger') => {
      const cls = render(createElement(Badge, { tone, children: 'x' })).querySelector('[data-testid="badge-dot"]')!.className
      return /clip-path:([^\]]+)/.exec(cls)?.[1] ?? 'round'
    }
    expect(new Set([shape('ok'), shape('warn'), shape('danger')]).size).toBe(3)
  })
})
