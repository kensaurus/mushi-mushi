/**
 * @vitest-environment jsdom
 *
 * FILE: ScreensMap.look.test.tsx
 * PURPOSE: A public page's look is one short line under its score (ADR 0067
 *          amendment, 2026-12-22): a glyph, a colour, at most 18 words; the
 *          signs and the change open under it; a page that was not asked shows
 *          nothing. The console's words match the server's.
 */

import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lookLine, UX_LOOK_SIGN_LABEL, type UxScorecardRow } from '../../lib/uxScorecard'
import { ScreensMap } from './ScreensMap'

// Imported at run time: the server's source is outside this app's build (HomeSections.test.tsx does the same).
const { UX_LOOK_SIGNS } = (await import(/* @vite-ignore */ pathToFileURL(resolve(__dirname, '../../../../../packages/server/supabase/functions/_shared/ux-scorecard.ts')).href)) as {
  UX_LOOK_SIGNS: Record<string, { label: string }>
}

type Look = NonNullable<UxScorecardRow['look']>
const ALL = Object.keys(UX_LOOK_SIGN_LABEL) as Array<keyof typeof UX_LOOK_SIGN_LABEL>
const plain: Look = { plain: true, signs: [{ sign: 'no_picture', where: 'beside the title' }, { sign: 'same_boxes', where: 'the three plan cards' }], change: 'Put a real screen beside the title.' }

let host: HTMLDivElement
let root: Root
const originalScroll = Element.prototype.scrollIntoView
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Element.prototype.scrollIntoView = originalScroll
})

function open(look?: Look): HTMLElement | null {
  const row = { key: '/pricing', label: 'Pricing', overall: 8, scores: {}, issues: [], history: [], why: {}, ...(look ? { look } : {}) } as unknown as UxScorecardRow
  act(() => root.render(createElement(ScreensMap, { screens: [{ key: '/pricing', label: 'Pricing', url: null, row }], focusKey: '/pricing', onFocus: () => {} })))
  expect(host.querySelector('[data-testid="screen-review"]')).toBeTruthy()
  return host.querySelector('[data-testid="screen-look"]')
}

describe('the look line', () => {
  it('uses the server’s words for every sign', () => {
    expect(UX_LOOK_SIGN_LABEL).toEqual(Object.fromEntries(Object.entries(UX_LOOK_SIGNS).map(([id, s]) => [id, s.label])))
  })

  it('is at most 18 words, even with every sign', () => {
    const line = lookLine({ plain: true, signs: ALL.map((sign) => ({ sign, where: 'x' })), change: '' })!
    expect(line.split(/\s+/).length).toBeLessThanOrEqual(18)
  })

  it('a plain page: a warning glyph and the signs, closed, with where and the change inside', () => {
    const el = open(plain) as HTMLDetailsElement
    expect(el.open).toBe(false)
    const summary = el.querySelector('summary')!
    expect(summary.textContent).toBe('Looks plain: no picture, same box repeated')
    expect(summary.querySelector('svg')?.getAttribute('class')).toContain('text-warn')
    expect(el.textContent).toContain('the three plan cards')
    expect(el.textContent).toContain('Change first: Put a real screen beside the title.')
  })

  it('a page that does not look plain says so with a check; one that was not asked shows nothing', () => {
    const el = open({ plain: false, signs: [], change: '' })!
    expect(el.textContent).toBe('Does not look plain')
    expect(el.querySelector('svg')?.getAttribute('class')).toContain('text-ok')
    expect(open()).toBeNull()
  })
})
