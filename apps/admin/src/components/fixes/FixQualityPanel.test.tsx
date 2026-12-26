/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/fixes/FixQualityPanel.test.tsx
 * PURPOSE: A fix's quality gate (ADR 0102): it names the agent and model that
 *          made the fix, shows the verdict as glyph + word with every reason
 *          and check, lists what was not checked, offers "Approve this commit"
 *          for a held open PR and "Revert this fix" (behind a confirm) for a
 *          merged one, and shows the revert's steps.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))

import { FixQualityPanel } from './FixQualityPanel'
import { madeByLine, parseModelList } from '../../lib/qualityGate'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const POLICY = { mode: 'block' as const, uiModels: ['claude-opus-*', 'grok-4.7-*'], scoreDrop: 1, requireScreens: false, bannedPatterns: [] }
const HELD = {
  verdict: 'needs_you',
  reasons: ['This app does not let composer-2.5 ship screen or copy changes on its own; a person looks first.'],
  checks: [
    { id: 'model', status: 'needs_person', label: 'Model: composer-2.5', detail: 'This app does not let composer-2.5 ship screen or copy changes on its own.' },
    { id: 'design_rules', status: 'pass', label: 'Design rules: kept', detail: '' },
    { id: 'screens', status: 'not_checked', label: 'Screens: not scored', detail: 'No screen score for this change yet.' },
    { id: 'journey', status: 'not_checked', label: 'User test: not run', detail: 'No first-time user test ran on this change.' },
  ],
  notChecked: ['No screen score for this change yet.', 'No first-time user test ran on this change.'],
  uiTouched: true,
  model: 'composer-2.5',
  agent: 'cursor',
  headSha: 'abcdef1234567',
  approvedAt: null,
  approvedBy: null,
  evaluatedAt: '2026-12-04T01:00:00Z',
}

function view(over: Record<string, unknown> = {}) {
  return {
    madeBy: { agent: 'cursor', model: 'composer-2.5', lane: 'solo-boss' },
    quality: HELD,
    policy: POLICY,
    installed: true,
    merged: false,
    mergedVia: null,
    revert: null,
    canRevert: false,
    ...over,
  }
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  mocks.apiFetch.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render() {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(FixQualityPanel, { fixId: 'f1' })))
  })
  for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
}
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`)
async function typeReason(text: string) {
  const input = q('fix-quality-revert-reason') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('FixQualityPanel', () => {
  it('names the agent and model, and shows the verdict, reasons, checks and what was not checked', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: view() })
    await render()
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/fixes/f1/quality', { cache: 'no-store' })
    expect(q('fix-quality-made-by')!.textContent).toBe('Made by Cursor · composer-2.5 · lane solo-boss')
    expect(q('fix-quality-verdict')!.getAttribute('data-verdict')).toBe('needs_you')
    expect(q('fix-quality-verdict')!.textContent).toContain('Needs you')
    expect(q('fix-quality-reasons')!.textContent).toContain('composer-2.5')
    expect(q('fix-quality-check-model')!.getAttribute('data-status')).toBe('needs_person')
    expect(q('fix-quality-check-screens')!.textContent).toContain('Not checked')
    // Both not-checked notes are the screens and journey checks' own details: said once, in the check.
    expect(q('fix-quality-check-screens')!.textContent).toContain('No screen score')
    expect(q('fix-quality-not-checked')).toBeNull()
    // An open PR: approve is the main action; nothing to revert.
    expect(q('fix-quality-approve')).not.toBeNull()
    expect(q('fix-quality-revert')).toBeNull()
  })

  // The layout itself is measured in Chromium: FixQualityPanel.phone.browser.test.tsx.
  it('a long file path in a check wraps inside the panel on a phone', async () => {
    const path = 'packages/server/supabase/functions/_shared/quality-gate-screens-branch-capture-comparison-helpers.ts'
    const quality = { ...HELD, checks: [{ id: 'design_rules', status: 'needs_person', label: 'Design rules: 1 broken', detail: `A hex colour was added in ${path}:42.` }] }
    mocks.apiFetch.mockResolvedValue({ ok: true, data: view({ quality }) })
    await render()
    const detail = q('fix-quality-check-design_rules')!.querySelector('p')!
    expect(detail.textContent).toContain(path)
    expect(detail.className).toContain('wrap-anywhere')
  })

  it('shows a check that did not apply as plain text, not a bordered chip', async () => {
    const quality = { ...HELD, checks: [...HELD.checks, { id: 'journey_rules', status: 'not_needed', label: 'Journey rules: no screen changed', detail: 'Q-detail' }] }
    mocks.apiFetch.mockResolvedValue({ ok: true, data: view({ quality }) })
    await render()
    const row = q('fix-quality-check-journey_rules')!
    expect(q('fix-quality-check-journey_rules-word')!.textContent).toBe('Not needed:')
    expect(q('fix-quality-check-journey_rules-word')!.tagName).toBe('SPAN')
    expect(row.querySelector('[data-badge]')).toBeNull()
    expect(row.textContent).not.toContain('Q-detail')
    // A check that ran keeps its chip.
    expect(q('fix-quality-check-model')!.querySelector('[data-badge]')).not.toBeNull()
    expect(q('fix-quality-check-model-word')).toBeNull()
  })

  it('says a reason or a not-checked note once: in its check, or in the list when no check carries it', async () => {
    const detail = '/settings fell 2.5 on two judgments of each side (noise ±0.5; the hold line is 2).'
    const quality = {
      ...HELD,
      verdict: 'hold',
      reasons: [detail, 'Another stop that no check carries.'],
      checks: [{ id: 'screens', status: 'fail', label: 'Screens: 7.5 → 5 on /settings (held)', detail }],
      notChecked: ['The pull request has more files than Mushi read, so some were not checked.'],
    }
    mocks.apiFetch.mockResolvedValue({ ok: true, data: view({ quality }) })
    await render()
    expect(host.textContent!.split(detail).length - 1).toBe(1)
    expect(q('fix-quality-check-screens')!.textContent).toContain(detail)
    expect(q('fix-quality-reasons')!.textContent).toBe('Another stop that no check carries.')
    expect(q('fix-quality-not-checked')!.textContent).toContain('more files than Mushi read')
  })

  it('approves the checked commit, and says what that allows', async () => {
    mocks.apiFetch.mockImplementation(async (path: string, opts?: { method?: string; body?: string }) => {
      if (path.endsWith('/quality/approve')) {
        expect(JSON.parse(opts!.body!)).toEqual({ headSha: 'abcdef1234567' })
        return { ok: true, data: { quality: { ...HELD, approvedAt: '2026-12-04T02:00:00Z' } } }
      }
      return { ok: true, data: view() }
    })
    await render()
    await act(async () => (q('fix-quality-approve') as HTMLButtonElement).click())
    expect(q('fix-quality-verdict')!.textContent).toContain('A person approved this commit.')
    expect(q('fix-quality-approve')).toBeNull()
    expect(q('fix-quality-notice')!.textContent).toContain('may queue this commit now')
  })

  it('reverts a merged fix only after a confirm, and shows every step of the result', async () => {
    mocks.apiFetch.mockImplementation(async (path: string) => {
      if (path.endsWith('/revert')) {
        return {
          ok: true,
          data: {
            ok: false,
            headline: 'Not reverted: a later change touched the same files.',
            steps: [
              { label: 'Find the merge', status: 'done', detail: 'Merged as commit abcdef1.' },
              { label: 'Check later changes', status: 'failed', detail: 'Later commits changed src/Card.tsx, so a revert could undo their work.' },
            ],
            revertPrUrl: null,
            deployRunUrl: null,
          },
        }
      }
      return { ok: true, data: view({ merged: true, canRevert: true, quality: { ...HELD, verdict: 'ship', reasons: [] } }) }
    })
    await render()
    expect(q('fix-quality-approve')).toBeNull()
    await act(async () => (q('fix-quality-revert') as HTMLButtonElement).click())
    expect(q('fix-quality-revert-confirm')!.textContent).toContain('Nothing changes until you merge')
    expect(mocks.apiFetch.mock.calls.some(([p]) => String(p).endsWith('/revert'))).toBe(false)
    // A reason first: the server refuses a revert without one (kept in the audit log).
    expect((q('fix-quality-revert-go') as HTMLButtonElement).disabled).toBe(true)
    await typeReason('The card lost its border')
    await act(async () => (q('fix-quality-revert-go') as HTMLButtonElement).click())
    const sent = mocks.apiFetch.mock.calls.find(([p]) => String(p).endsWith('/revert'))!
    expect(JSON.parse((sent[1] as { body: string }).body)).toEqual({ reason: 'The card lost its border' })
    expect(q('fix-revert-result-headline')!.textContent).toBe('Not reverted: a later change touched the same files.')
    expect([...host.querySelectorAll('[data-testid="fix-revert-result-step"]')].map((li) => li.getAttribute('data-status'))).toEqual(['done', 'failed'])
  })

  // A batch-merged fix names the other fixes of its batch that share its files before anything reverts.
  it('a batch revert lists the other fixes it would undo, and sends exactly them once confirmed', async () => {
    const OTHER = '30000000-0000-4000-8000-0000000000bb'
    mocks.apiFetch.mockImplementation(async (path: string, opts?: { body?: string }) => {
      if (path.endsWith('/revert')) {
        const body = JSON.parse(opts!.body!) as { alsoUndo?: string[] }
        if (!body.alsoUndo) {
          return { ok: true, data: { ok: false, needsConfirm: true, headline: 'Not reverted yet: it would also undo 1 other fix.', steps: [], revertPrUrl: null, deployRunUrl: null, alsoUndoes: [{ id: OTHER, title: 'fix: card title', prUrl: 'https://github.com/acme/app/pull/12', files: ['src/Card.tsx'] }] } }
        }
        return { ok: true, data: { ok: true, headline: 'Revert pull request opened.', steps: [], revertPrUrl: 'https://github.com/acme/app/pull/99', deployRunUrl: null } }
      }
      return { ok: true, data: view({ merged: true, canRevert: true, mergedVia: { number: 70, url: null }, quality: { ...HELD, verdict: 'ship', reasons: [] } }) }
    })
    await render()
    await act(async () => (q('fix-quality-revert') as HTMLButtonElement).click())
    expect(q('fix-quality-revert-confirm')!.textContent).toContain('It shipped in a batch')
    await typeReason('The card lost its border')
    await act(async () => (q('fix-quality-revert-go') as HTMLButtonElement).click())
    expect(q('fix-quality-revert-also')!.textContent).toContain('fix: card title')
    expect(q('fix-quality-revert-also')!.textContent).toContain('src/Card.tsx')
    await act(async () => (q('fix-quality-revert-also-go') as HTMLButtonElement).click())
    const last = mocks.apiFetch.mock.calls.filter(([p]) => String(p).endsWith('/revert')).at(-1)!
    expect(JSON.parse((last[1] as { body: string }).body)).toEqual({ reason: 'The card lost its border', alsoUndo: [OTHER] })
    expect(q('fix-revert-result-headline')!.textContent).toBe('Revert pull request opened.')
  })

  it('says plainly when the fix was never checked, or the gate is not installed', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: view({ quality: null }) })
    await render()
    expect(q('fix-quality-unchecked')!.textContent).toContain('Not checked yet')
    mocks.apiFetch.mockResolvedValue({ ok: true, data: view({ quality: null, installed: false }) })
    act(() => root.unmount())
    root = createRoot(host)
    await render()
    expect(host.textContent).toContain('not set up on this server yet')
  })
})

describe('quality gate helpers', () => {
  it('reads who made a fix in plain words', () => {
    expect(madeByLine({ agent: 'claude', model: 'claude-opus-5-5-medium', lane: null })).toBe('Claude Code · claude-opus-5-5-medium')
    expect(madeByLine({ agent: null, model: null, lane: 'glot.it' })).toBe('lane glot.it · model not recorded')
  })
  // ADR 0121: a worker that fell back says what ran and what the lane asked for.
  it('says what ran when the worker fell back from the lane agent', () => {
    expect(madeByLine({ agent: 'claude', model: 'claude default', lane: 'glot-it', asked: { agent: 'cursor', model: 'grok-4.7-xhigh' } })).toBe(
      'ran on Claude Code · claude default (lane asked for Cursor · grok-4.7-xhigh) · lane glot-it',
    )
    expect(madeByLine({ agent: 'cursor', model: 'grok-4.7', lane: null, asked: null })).toBe('Cursor · grok-4.7')
  })
  it('reads a model list one per line or comma separated, without repeats', () => {
    expect(parseModelList('claude-opus-*, grok-4.7-*\ngrok-4.7-*')).toEqual(['claude-opus-*', 'grok-4.7-*'])
  })
})

// ADR 0112: a fix's own base/head screen capture, on demand and in the verdict.
describe('FixQualityPanel screens of the fix', () => {
  const HELD_PAIR = {
    ...HELD,
    verdict: 'hold',
    checks: [
      {
        id: 'screens',
        status: 'fail',
        label: 'Screens: 7 → 5 on /settings (held)',
        detail: '/settings fell 2 on two judgments of each side (noise ±0.5; the hold line is 2).',
        evidence: { compared: 3, changed: 1, notChecked: [{ path: '/me', why: 'sign_in' }, { path: '/data', why: 'broken' }, { path: '/team', why: 'sign_in' }], scoreDrop: 2, noise: 0.5 },
      },
    ],
  }

  it('offers Score this fix\u2019s screens on a screen change, and says the capture was queued', async () => {
    mocks.apiFetch.mockImplementation(async (path: string, opts?: { method?: string; body?: string }) => {
      if (path.endsWith('/quality/score-screens')) {
        expect(opts).toMatchObject({ method: 'POST' })
        expect(JSON.parse(opts!.body!)).toEqual({ again: false })
        return { ok: true, data: { runId: 'r1', queued: true, headSha: 'abcdef1234567' } }
      }
      return { ok: true, data: view() }
    })
    await render()
    const btn = q('fix-quality-score-screens') as HTMLButtonElement
    expect(btn.textContent).toBe('Score this fix\u2019s screens'.replace('\u2019', "'"))
    await act(async () => btn.click())
    expect(q('fix-quality-capture')!.textContent).toContain('a worker of this app serves this fix')
  })

  it('follows the queued capture to its result, or says that no worker answered', async () => {
    vi.useFakeTimers()
    try {
      let quality = HELD_PAIR
      mocks.apiFetch.mockImplementation(async (path: string) =>
        path.endsWith('/quality/score-screens') ? { ok: true, data: { runId: 'r1', queued: true, headSha: 'abcdef1234567' } } : { ok: true, data: view({ quality }) },
      )
      await render()
      const score = () => q('fix-quality-score-screens') as HTMLButtonElement
      await act(async () => score().click())
      expect(score().disabled).toBe(true)
      await act(async () => void vi.advanceTimersByTime(30 * 60_000))
      expect(q('fix-quality-capture')!.textContent).toContain('A worker of this app has to be on')
      expect(q('fix-quality-capture')!.querySelector('a')!.getAttribute('href')).toBe('/pipeline?tab=workers')
      await act(async () => score().click())
      expect(q('fix-quality-capture')!.getAttribute('data-state')).toBe('running')
      quality = { ...HELD_PAIR, checks: HELD_PAIR.checks.map((c) => (c.id === 'screens' ? { ...c, status: 'pass' as const, summary: 'No screen got worse.' } : c)) }
      await act(async () => void vi.advanceTimersByTime(10_000))
      expect(q('fix-quality-capture')!.textContent).toContain('The screens are compared.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a pass names a renamed link', async () => {
    const note = 'Renamed link on /guide, same address: "New year" is now "Year-end money".'
    const checks = HELD_PAIR.checks.map((c) => (c.id === 'screens' ? { ...c, status: 'pass' as const, evidence: { ...c.evidence, renamed: note } } : c))
    mocks.apiFetch.mockResolvedValue({ ok: true, data: view({ quality: { ...HELD_PAIR, checks } }) })
    await render()
    expect(q('fix-quality-screens-renamed')!.textContent).toBe(note)
  })

  it('a held pair shows its line, the coverage and the noise, and offers Score again', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: view({ quality: HELD_PAIR }) })
    await render()
    expect(q('fix-quality-check-screens')!.textContent).toContain('Screens: 7 → 5 on /settings (held)')
    expect(q('fix-quality-screens-coverage')!.textContent).toBe('3 of 6 pages compared · 2 need a sign-in · 1 did not load without secrets · noise ±0.5, held at a drop of 2')
    expect(q('fix-quality-score-screens')!.textContent).toBe('Score screens again')
  })

  it('a screen change nobody compared makes Score the main action, ahead of Approve', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: view() })
    await render()
    const score = q('fix-quality-score-screens')!
    expect(score.getAttribute('data-main')).toBe('true')
    // Score comes first; Approve is still there, but not the filled button.
    expect(score.compareDocumentPosition(q('fix-quality-approve')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a held pair keeps Approve as the main action, Score again beside it', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: view({ quality: HELD_PAIR }) })
    await render()
    expect(q('fix-quality-score-screens')!.getAttribute('data-main')).toBeNull()
    expect(q('fix-quality-approve')!.compareDocumentPosition(q('fix-quality-score-screens')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a change off the screens offers no Score', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: view({ quality: { ...HELD, uiTouched: false } }) })
    await render()
    expect(q('fix-quality-score-screens')).toBeNull()
  })
})
