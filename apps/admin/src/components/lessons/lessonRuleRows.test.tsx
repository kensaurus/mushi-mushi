/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/lessons/lessonRuleRows.test.tsx
 * PURPOSE: Rules in use are
 *          dense rows: severity glyph, a "seen N×" bar on one scale, the rule clamped with More.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LessonRuleRows, lessonRemoveVerb, lessonSeverity, seenScale } from './LessonRuleRows'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('LessonRuleRows', () => {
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

  it('maps severity to a glyph tone and scales the bars to the most-seen rule', () => {
    expect(lessonSeverity('critical')).toEqual({ tone: 'danger', word: 'Critical' })
    expect(lessonSeverity('warn').tone).toBe('warn')
    expect(lessonSeverity('info').tone).toBe('info')
    expect(seenScale([{ frequency: 3 }, { frequency: 12 }])).toBe(12)
    expect(seenScale([])).toBe(1)
  })

  it('names the row action for what it does: Reject waiting, Retire approved, Restore retired', () => {
    expect(lessonRemoveVerb({ approved_at: null, retired_at: null })).toBe('Reject')
    expect(lessonRemoveVerb({ approved_at: '2026-12-01T00:00:00Z', retired_at: null })).toBe('Retire')
    expect(lessonRemoveVerb({ approved_at: null, retired_at: '2026-12-02T00:00:00Z' })).toBe('Restore')
  })

  // An approved rule in use (approved_at set): its row action is Retire.
  it('clamps a long rule to 2 lines, expands it with More, and retires from the row', () => {
    const onRetire = vi.fn()
    const long = 'Always pass an idempotency key to the payments API. '.repeat(5)
    act(() =>
      root.render(
        createElement(LessonRuleRows, {
          rows: [{ id: 'l1', rule_text: long, anti_pattern: 'Retrying a charge blindly', severity: 'critical' as const, frequency: 12, last_reinforced_at: new Date().toISOString(), retired_at: null, approved_at: '2026-12-01T00:00:00Z' }],
          retiring: null,
          canEdit: true,
          onRetire,
          onOpen: vi.fn(),
        }),
      ),
    )
    const text = host.querySelector('[data-testid="lesson-rule-text"]')!
    expect(text.className).toContain('line-clamp-2')
    expect(host.textContent).toContain('12×')
    const more = [...host.querySelectorAll('button')].find((b) => b.textContent === 'More')!
    act(() => more.click())
    expect(host.querySelector('[data-testid="lesson-rule-text"]')!.className).not.toContain('line-clamp-2')
    expect(host.textContent).toContain('Avoid: Retrying a charge blindly')
    // Retire waits in the row's ⋯ (ADR 0147: one visible action a row).
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Retire')).toBe(false)
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="lesson-row-more"]')!.click())
    const retire = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retire')!
    act(() => retire.click())
    expect(onRetire).toHaveBeenCalledTimes(1)
  })

  // The bar over the list appears from two waiting lessons on; one alone has the first action in its row.
  it('the only waiting lesson has the filled Approve, two have quiet ones', () => {
    const waiting = (id: string) => ({ id, rule_text: `Rule ${id}`, anti_pattern: null, severity: 'warn' as const, frequency: 3, last_reinforced_at: '2026-12-01T00:00:00Z', retired_at: null, approved_at: null })
    const show = (ids: string[]) => act(() => root.render(createElement(LessonRuleRows, { rows: ids.map(waiting), retiring: null, canEdit: true, onRetire: vi.fn(), onOpen: vi.fn(), onApprove: vi.fn() })))
    const filled = () => [...host.querySelectorAll('button.btn-primary, button.bg-brand')].map((b) => b.textContent)
    show(['a'])
    expect(filled()).toEqual(['Approve'])
    show(['a', 'b'])
    expect(filled()).toEqual([])
  })

  // The row showed "3×", a bar and "3 weeks ago" with the meaning only in hover text.
  it('names the seen count beside its bar, and what the age is', () => {
    const threeWeeksAgo = new Date(Date.now() - 21 * 24 * 60 * 60 * 1000).toISOString()
    act(() =>
      root.render(
        createElement(LessonRuleRows, {
          rows: [{ id: 'l1', rule_text: 'Always pass an idempotency key.', anti_pattern: null, severity: 'warn' as const, frequency: 3, last_reinforced_at: threeWeeksAgo, retired_at: null }],
          retiring: null,
          canEdit: true,
          onRetire: vi.fn(),
          onOpen: vi.fn(),
        }),
      ),
    )
    const row = host.querySelector('[data-testid="lesson-rule-row"]')!
    const fill = row.querySelector('[data-testid="bar-cell-fill"]')
    expect(fill?.parentElement?.parentElement?.textContent).toContain('Seen 3×')
    expect(row.textContent).toMatch(/Last seen\s+3 weeks ago/)
  })
})
