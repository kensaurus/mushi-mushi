/**
 * @vitest-environment jsdom
 */

/**
 * One set of words per state (console review 2026-12-18, G3). Home's Confirmed tile said "not seen"
 * and "too early", Promises said "checked, not seen" and "no chance yet" for the same keys, and the
 * security tile said "read twice". Each key now reads the same on every surface: lib/facts.ts
 * STATE_WORDS.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { STATE_WORDS, stateWord } from './facts'
import { metricLabel, unconfirmedWords, type PromiseHealthData } from './promiseHealth'
import { ConfirmedTile } from '../components/home/ConfirmedTile'
import { SecurityLine } from '../components/home/SecurityLine'
import type { SecurityLineData } from './securityLine'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const OLD = /\bnot seen(?! again)|too early|no chance yet|read twice/i

const confirmed = {
  promises: [{ metrics: [{ id: 'confirmed_after_ship', of: 74, value: 5, windowDays: 30, detail: { confirmed: 5, came_back: 6, not_seen: 37, no_chance: 26 } }] }],
} as unknown as PromiseHealthData
const security: SecurityLineData = { open: 4, reproduced: 1, verified: 2, suspected: 1, notRated: 0, held: 0, beingFixed: 0, fixWaiting: 0, waitingForRelease: 0, notStarted: 4 }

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
const render = (el: ReturnType<typeof createElement>) => act(async () => root.render(createElement(MemoryRouter, null, el)))
const barLabel = () => container.querySelector('[data-testid="stacked-share-bar"]')!.getAttribute('aria-label')!

describe('one set of words per state', () => {
  it('are the agreed words', () => {
    expect(STATE_WORDS).toEqual({ verified: 'Checked by a second read', not_seen: 'Checked, not seen again', no_chance: 'Too new to check' })
    expect(stateWord('not_seen')).toBe('checked, not seen again')
  })

  it('Promises says them in the split and in the number\'s definition', () => {
    const m = { id: 'confirmed_after_ship', detail: { came_back: 6, not_seen: 37, no_chance: 26 } }
    expect(unconfirmedWords(m)).toBe('6 came back · 37 checked, not seen again · 26 too new to check')
    expect(metricLabel('confirmed_after_ship')).toContain(`"${STATE_WORDS.not_seen}"`)
    expect(metricLabel('confirmed_after_ship')).toContain(`"${STATE_WORDS.no_chance}"`)
    expect(metricLabel('confirmed_after_ship')).not.toMatch(OLD)
  })

  it('Home\'s Confirmed tile uses the same words in its legend and its (i)', async () => {
    await render(createElement(ConfirmedTile, { read: { data: confirmed, error: null } }))
    expect(barLabel()).toContain('checked, not seen again 37')
    expect(barLabel()).toContain('too new to check 26')
    const help = container.querySelector('button')!.getAttribute('aria-label')!
    expect(help).toContain(`${STATE_WORDS.not_seen}:`)
    expect(help).toContain(`${STATE_WORDS.no_chance}:`)
    expect(`${barLabel()} ${help}`).not.toMatch(OLD)
  })

  it('Home\'s security tile calls a second read what the evidence levels call it', async () => {
    await render(createElement(SecurityLine, { projectId: 'p1', read: { data: security, error: null } }))
    expect(barLabel()).toContain('checked by a second read 2')
    expect(barLabel()).not.toMatch(OLD)
  })
})
