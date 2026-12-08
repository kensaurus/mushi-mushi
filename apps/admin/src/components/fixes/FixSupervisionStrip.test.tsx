/**
 * @vitest-environment jsdom
 *
 * ADR 0132's supervision strip: numbers as bars and marks, and a number the
 * server could not read says "Not checked yet", never 0.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FixSupervisionStrip, type FixSupervision } from './FixSupervisionStrip'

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
    expect(host.querySelector('[data-testid="fix-supervision-unread"]')!.textContent).toBe('5/12')
    expect(host.querySelector('[data-testid="fix-supervision-regressed"]')!.textContent).toBe('1/12')
    expect(host.querySelectorAll('[data-testid="bar-cell-fill"]')).toHaveLength(2)
    const bar = host.querySelector('[data-testid="stacked-share-bar"]')!
    expect(bar.getAttribute('aria-label')).toBe('Who decided each fix: Person 2, Fold agent 7, Mushi policy 3, External 1')
  })

  it('says "Not checked yet" for a number the server could not read', () => {
    act(() => root.render(createElement(FixSupervisionStrip, { data: { ...data, shippedUnread: null, regressed: null } })))
    expect(host.querySelector('[data-testid="fix-supervision-unread"]')!.textContent).toBe('Not checked yet')
    expect(host.querySelector('[data-testid="fix-supervision-regressed"]')!.textContent).toBe('Not checked yet')
  })

  it('renders nothing without data (a server before ADR 0132)', () => {
    act(() => root.render(createElement(FixSupervisionStrip, { data: null })))
    expect(host.textContent).toBe('')
  })
})
