/**
 * @vitest-environment jsdom
 *
 * ADR 0132's supervision strip: numbers as bars and marks, and a number the
 * server could not read says "Not checked yet", never 0.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deciderSegments, FixSupervisionStrip, type FixSupervision } from './FixSupervisionStrip'

describe('FixSupervisionStrip', () => {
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

  const data: FixSupervision = { days: 30, shipped: 12, shippedUnread: 5, byKind: { person: 2, fold_agent: 7, mushi_policy: 3, external: 1 }, regressed: 1 }

  it('draws shipped-unread and regressed as bars over shipped, and deciders as one stacked bar', () => {
    act(() => root.render(createElement(FixSupervisionStrip, { data })))
    expect(host.querySelector('[data-testid="fix-supervision-unread"]')!.textContent).toBe('5 of 12')
    expect(host.querySelector('[data-testid="fix-supervision-regressed"]')!.textContent).toBe('1/12')
    expect(host.querySelectorAll('[data-testid="bar-cell-fill"]')).toHaveLength(2)
    const bar = host.querySelector('[data-testid="stacked-share-bar"]')!
    // R4-2: a person counts only when a fresh check proved it, so the label says so.
    expect(bar.getAttribute('aria-label')).toBe('Who made the 13 decisions (merges, folds, rejections, closes): Person (verified) 2, Fold agent 7, Mushi Mushi policy 3, External 1')
    expect(host.querySelector('[data-testid="fix-supervision-deciders-label"]')!.textContent).toBe('13 decisions, by')
  })

  it('shows console decisions nobody verified apart, taken out of External (R4-2)', () => {
    // The server counts them inside byKind.external: 4 external, 3 of them unverified console decisions.
    act(() => root.render(createElement(FixSupervisionStrip, { data: { ...data, byKind: { ...data.byKind, external: 4 }, consoleUnverified: 3 } })))
    const bar = host.querySelector('[data-testid="stacked-share-bar"]')!
    expect(bar.getAttribute('aria-label')).toBe('Who made the 16 decisions (merges, folds, rejections, closes): Person (verified) 2, Fold agent 7, Mushi Mushi policy 3, Console (not verified) 3, External 1')
  })

  // Console walk r8 (2026-12-11, #2): "Shipped unread 7/7" while 78 fixes shipped, 71 in batches nobody decided.
  // Console walk r9 (NEW 4): the deciders bar then summed 0+0+7+3+4+1+71 = 86 beside 78: decisions and
  // undecided ships in one bar. The live numbers (mushi-mushi, 2026-12-11): 15 decisions in 30 days
  // (7 folded, 3 closed by policy, 4 rejected from an unproved console session, 1 superseded), 78 shipped,
  // 71 of them with no decision.
  const walk: FixSupervision = { days: 30, shipped: 78, shippedUnread: 78, noDecision: 71, byKind: { person: 0, agent: 0, fold_agent: 7, mushi_policy: 3, external: 5 }, consoleUnverified: 4, regressed: 1 }

  it('keeps the decisions and the undecided ships apart, each adding up to its own total (r9 NEW 4)', () => {
    act(() => root.render(createElement(FixSupervisionStrip, { data: walk })))
    expect(host.querySelector('[data-testid="fix-supervision-unread"]')!.textContent).toBe('78 of 78')
    expect(host.querySelector('[data-testid="fix-supervision-no-decision"]')!.textContent).toBe('71 of 78')
    const { segments, total } = deciderSegments(walk)
    expect(total).toBe(15)
    expect(segments.reduce((n, s) => n + s.value, 0)).toBe(total)
    expect(segments.some((s) => s.key === 'no_decision')).toBe(false)
    expect(host.querySelector('[data-testid="fix-supervision-deciders-label"]')!.textContent).toBe('15 decisions, by')
    const bar = host.querySelector('[data-testid="stacked-share-bar"]')!
    expect(bar.getAttribute('aria-label')).toBe('Who made the 15 decisions (merges, folds, rejections, closes): Person (verified) 0, Agent (Claude) 0, Fold agent 7, Mushi Mushi policy 3, Console (not verified) 4, External 1')
  })

  it('says the read it counts is the one before the fix shipped (r9 #2: Holds counts reads after)', () => {
    act(() => root.render(createElement(FixSupervisionStrip, { data: walk })))
    expect(host.textContent).toContain('Shipped before anyone read the diff (all fixes)')
    // Review 2026-12-16: named apart from Sign-offs' held-only counts.
    expect(host.textContent).toContain('Shipped with no decision (all fixes)')
    expect(host.textContent).not.toContain('Shipped unread')
  })

  it("counts an agent's own account apart, as Agent (Claude), never as a person (R4-2)", () => {
    act(() => root.render(createElement(FixSupervisionStrip, { data: { ...data, byKind: { ...data.byKind, agent: 2 } } })))
    const bar = host.querySelector('[data-testid="stacked-share-bar"]')!
    expect(bar.getAttribute('aria-label')).toBe('Who made the 15 decisions (merges, folds, rejections, closes): Person (verified) 2, Agent (Claude) 2, Fold agent 7, Mushi Mushi policy 3, External 1')
  })

  it('says "Not checked yet" for a number the server could not read', () => {
    act(() => root.render(createElement(FixSupervisionStrip, { data: { ...data, shippedUnread: null, regressed: null } })))
    expect(host.querySelector('[data-testid="fix-supervision-unread"]')!.textContent).toBe('Not checked yet')
    expect(host.querySelector('[data-testid="fix-supervision-regressed"]')!.textContent).toBe('Not checked yet')
  })

  it('draws hand fixes over shipped and the AI and hand regressions over what the watch followed', () => {
    const byAuthor = { hand: { shipped: 2, watched: 2, regressed: 1 }, ai: { shipped: 10, watched: 10, regressed: 2 } }
    act(() => root.render(createElement(FixSupervisionStrip, { data: { ...data, byAuthor } })))
    expect(host.querySelector('[data-testid="fix-supervision-hand"]')!.textContent).toBe('2/12')
    expect(host.querySelector('[data-testid="fix-supervision-ai-regressed"]')!.textContent).toBe('AI2/10')
    expect(host.querySelector('[data-testid="fix-supervision-hand-regressed"]')!.textContent).toBe('Hand1/2few')
    // A small sample says so beside its count; a large one does not.
    expect(host.querySelector('[data-testid="fix-supervision-hand-regressed-few"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="fix-supervision-ai-regressed-few"]')).toBeNull()
    // Never a bare percentage.
    expect(host.textContent).not.toMatch(/%/)
    // Two bars for unread/regressed, one for hand share, two for the split.
    expect(host.querySelectorAll('[data-testid="bar-cell-fill"]')).toHaveLength(5)
  })

  it('says "None watched", and "Not checked yet" for a split the server could not read', () => {
    const byAuthor = { hand: { shipped: 1, watched: 0, regressed: 0 }, ai: { shipped: 4, watched: null, regressed: null } }
    act(() => root.render(createElement(FixSupervisionStrip, { data: { ...data, byAuthor } })))
    expect(host.querySelector('[data-testid="fix-supervision-hand-regressed"]')!.textContent).toBe('HandNone watched')
    expect(host.querySelector('[data-testid="fix-supervision-ai-regressed"]')!.textContent).toBe('AINot checked yet')
    act(() => root.render(createElement(FixSupervisionStrip, { data: { ...data, byAuthor: null } })))
    expect(host.querySelector('[data-testid="fix-supervision-hand"]')!.textContent).toBe('Not checked yet')
    expect(host.querySelector('[data-testid="fix-supervision-by-maker"]')!.textContent).toBe('Not checked yet')
  })

  it('leaves the split out for a server that does not send it', () => {
    act(() => root.render(createElement(FixSupervisionStrip, { data })))
    expect(host.querySelector('[data-testid="fix-supervision-hand"]')).toBeNull()
    expect(host.querySelector('[data-testid="fix-supervision-by-maker"]')).toBeNull()
  })

  it('renders nothing without data (a server before ADR 0132)', () => {
    act(() => root.render(createElement(FixSupervisionStrip, { data: null })))
    expect(host.textContent).toBe('')
  })
})
