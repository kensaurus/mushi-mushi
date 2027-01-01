/**
 * @vitest-environment jsdom
 */

/**
 * Home's "Changes to read" tile says the number the menu and the list say, and how many of them are high
 * risk, as its headline does (2027-01-01: 10 in the menu stood over 7 here). The fix that only changes a
 * check's own baseline is said once, in the (i).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SignOffHero } from './SignOffHero'
import { signOffHeadline } from '../../lib/signOffs'
import type { HeldCounts } from '../../lib/heldCounts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** 18 unread high risk: 17 lead, 1 only changes a check's own baseline. */
const COUNTS: HeldCounts = { shipped: 61, unreviewed: 61, high: 18, highUnreviewed: 18, riskUnknown: 0, riskUnknownUnreviewed: 0, leadUnreviewed: 17, highUnreadLeastMinutes: 520 }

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
const render = (counts: HeldCounts) =>
  act(async () => root.render(createElement(MemoryRouter, null, createElement(SignOffHero, { state: { kind: 'ready', counts }, projectId: 'p1' }))))

describe('Home sign-off tile', () => {
  it('shows the number of the menu, the high-risk ones its headline counts, and says the baseline-only fix once', async () => {
    await render(COUNTS)
    const tile = container.querySelector('[data-testid="home-sign-off-hero"]')!
    const value = tile.querySelector('.text-3xl')!.textContent
    expect(value).toBe('61')
    expect(tile.querySelector('.text-3xl')!.nextElementSibling!.textContent).toBe('17 of them high risk')
    const help = tile.querySelector('button')!.getAttribute('aria-label')!
    expect(help.startsWith(signOffHeadline(COUNTS))).toBe(true)
    expect(signOffHeadline(COUNTS)).toMatch(/^17 high-risk changes/)
    expect(help.match(/1 more that only changes a check's own baseline/g)).toHaveLength(1)
    expect(help).not.toMatch(/\b18\b/)
    // The baseline-only one can wait with the rest.
    expect(tile.querySelector('[data-testid="stacked-share-bar"]')!.getAttribute('aria-label')).toBe('Changes to read: high risk 17, can wait 44')
  })

  // Console review 2026-12-18 (G6): "at least 35½ hours" broke across two lines inside the unit.
  it('says the reading time on its own line, never broken inside the time, in the fact\'s one wording', async () => {
    await render({ ...COUNTS, highUnreadLeastMinutes: 2_130 })
    const tile = container.querySelector('[data-testid="home-sign-off-hero"]')!
    const line = tile.querySelector<HTMLElement>('[data-testid="home-sign-off-time"]')!
    expect(line.textContent).toBe('at least 35½ hours for the risky ones')
    expect(line.dataset.fact).toBe('held.read_least_minutes')
    expect(line.dataset.factValue).toBe('2130')
    const time = line.querySelector('span')!
    expect(time.textContent).toBe('at least 35½ hours')
    expect(time.className).toContain('whitespace-nowrap')
  })

  it('does not call a fix high-risk when nobody knows its risk', async () => {
    await render({ ...COUNTS, riskUnknown: 4, riskUnknownUnreviewed: 4, highUnreviewed: 4, leadUnreviewed: 4 })
    expect(container.querySelector('.text-3xl')!.nextElementSibling!.textContent).toBe('0 of them high risk')
    // "0 of them high risk" stood over "at least 40 minutes for the risky ones" (2027-01-01).
    expect(container.querySelector('[data-testid="home-sign-off-time"]')!.textContent).toMatch(/ for the ones of unknown risk$/)
    // The parts add up to the number, as the row of the list says them.
    await render({ ...COUNTS, riskUnknown: 1, riskUnknownUnreviewed: 1, highUnreviewed: 5, leadUnreviewed: 5, unreviewed: 31 })
    expect(container.querySelector('.text-3xl')!.textContent).toBe('31')
    expect(container.querySelector('.text-3xl')!.nextElementSibling!.textContent).toBe('4 of them high risk')
    expect(container.querySelector('[data-testid="stacked-share-bar"]')!.getAttribute('aria-label')).toContain('high risk 4, risk unknown 1, can wait 26')
  })

  it('an older server sends no tiers: every high-risk one leads', async () => {
    const { leadUnreviewed: _drop, ...old } = COUNTS
    await render(old)
    expect(container.querySelector('[data-testid="home-sign-off-hero"] .text-3xl')!.nextElementSibling!.textContent).toBe('18 of them high risk')
  })
})
