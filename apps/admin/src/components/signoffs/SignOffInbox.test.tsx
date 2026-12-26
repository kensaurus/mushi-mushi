/**
 * @vitest-environment jsdom
 */

/**
 * Sign-offs rows (console review 2026-12-18, G5): every row that came back or is high risk had red
 * words. A state is a dot and a word (ADR 0077): the colour and the shape stay on the glyph, the words
 * are body ink. Tier 3 (a check's own baseline) is a caution, not red.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/personProof', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readPersonProofStatus: vi.fn(async () => ({ ok: false })),
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: null })) }))

import { SignOffDetail, SignOffQueueRow } from './SignOffInbox'
import type { HeldFixRow } from '../../lib/heldFixes'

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

const row = (over: Partial<HeldFixRow> = {}): HeldFixRow => ({
  attemptId: '6000000e-0000-4000-8000-000000000001',
  reportId: '4000000e-0000-4000-8000-000000000001',
  reportTitle: 'Sign-in loops back to the login page',
  prNumber: 1414,
  prUrl: 'https://github.com/acme/app/pull/1414',
  diffUrl: 'https://github.com/acme/app/pull/1414/files',
  batchPrNumber: 1418,
  batchPrUrl: 'https://github.com/acme/app/pull/1418',
  shippedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  verdict: 'hold',
  reviewSummary: 'The fix changes the sign-in redirect without a test.',
  high: true,
  areas: ['sign-in'],
  highFiles: ['src/lib/auth/session.ts'],
  person: null,
  decidedAt: null,
  note: null,
  cameBack: true,
  bugBack: true,
  pending: false,
  ...over,
})

const show = (el: ReturnType<typeof createElement>) => act(() => root.render(createElement(MemoryRouter, null, el)))
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
/** Red or amber text anywhere: only a glyph may carry the colour. */
const TINTED_TEXT = /\btext-(?:danger|warn)(?:-foreground)?\b/

describe('Changes to read: risk and "came back" are a mark and words in ink', () => {
  it('a queue row: the glyph is red, the words are not', () => {
    show(createElement('ul', null, createElement(SignOffQueueRow, { row: row(), open: false, onOpen: () => {} })))
    const back = q('fixes-held-row-undone')!
    const risk = q('fixes-held-row-risk')!
    expect(back.textContent).toBe('The bug came back after it shipped')
    expect(risk.textContent).toBe('High risk: sign-in')
    for (const mark of [back, risk]) {
      expect(mark.querySelector('svg')!.getAttribute('data-tone')).toBe('danger')
      expect(mark.className).toContain('text-fg')
    }
    const row0 = q('fixes-held-row')!
    for (const el of Array.from(row0.querySelectorAll('span, p'))) expect(el.className, el.textContent ?? '').not.toMatch(TINTED_TEXT)
  })

  it('a baseline-only fix is a caution mark, not red', () => {
    show(createElement('ul', null, createElement(SignOffQueueRow, { row: row({ cameBack: false, riskTier: 3, agedOut: true }), open: false, onOpen: () => {} })))
    expect(q('fixes-held-row-undone')).toBeNull()
    expect(q('fixes-held-row-aged')!.textContent).toBe('Over 30 days, never read')
    expect(q('fixes-held-row-aged')!.querySelector('svg')!.getAttribute('data-tone')).toBe('warn')
    for (const el of Array.from(q('fixes-held-row')!.querySelectorAll('span, p'))) expect(el.className, el.textContent ?? '').not.toMatch(TINTED_TEXT)
    expect(q('fixes-held-row-risk')!.textContent).toBe("High risk: a check's baseline")
    expect(q('fixes-held-row-risk')!.querySelector('svg')!.getAttribute('data-tone')).toBe('warn')
  })

  it('the selected fix: the same marks, words in ink', () => {
    show(createElement(SignOffDetail, { row: row(), projectId: 'p1', onDone: () => {} }))
    expect(q('fixes-held-undone')!.textContent).toBe('The bug came back after it shipped.')
    expect(q('fixes-held-undone')!.querySelector('svg')!.getAttribute('data-tone')).toBe('danger')
    const risk = q('fixes-held-risk')!
    expect(risk.textContent).toBe('High risk: sign-in (src/lib/auth/session.ts)')
    expect(risk.parentElement!.querySelector('svg')!.getAttribute('data-tone')).toBe('danger')
    for (const el of [risk, risk.parentElement!, q('fixes-held-undone')!]) expect(el.className).not.toMatch(TINTED_TEXT)
  })
})
