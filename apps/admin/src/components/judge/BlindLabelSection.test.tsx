/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/judge/BlindLabelSection.test.tsx
 * PURPOSE: ADR 0138's blind labels: the person sees the extract only (never a code or an answer),
 *          picks one of 16 choices, and the counter says how far the System One check is.
 *          R4-2 (2026-12-10): a label counts only after "Verify it's you"; one saved without the
 *          check is kept, not counted, and says so.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextLabelResponse } from '../../lib/personLabels'

const { pageData, apiFetchMutate, toast, reload } = vi.hoisted(() => ({
  pageData: { current: null as NextLabelResponse | null },
  apiFetchMutate: vi.fn(),
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), push: vi.fn(), warn: vi.fn() },
  reload: vi.fn(),
}))
vi.mock('../../lib/usePageData', () => ({ usePageData: () => ({ data: pageData.current, reload }) }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate }))
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))
vi.mock('../../lib/personProof', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readPersonProofStatus: vi.fn(async () => ({
    ok: true,
    status: {
      factors: [{ id: 'f1', type: 'webauthn', name: 'Laptop', createdAt: '2026-12-01T00:00:00Z', alertedAt: '2026-12-01T00:00:00Z', confirmedAt: null, counts: true }],
      hasFactor: true,
      canProve: true,
      pending: [],
      windowSeconds: 120,
      alertsSent: 0,
      // A server that offers passkeys (the person here has one).
      passkeys: true,
      agent: false,
    },
  })),
  verifyItsYou: vi.fn(async () => ({ ok: true })),
}))

import { BlindLabelSection } from './BlindLabelSection'

const ITEM: NextLabelResponse = {
  item: { reportId: 'r1', extract: { symptom: 'The table is below the SQL', action: 'Opened the fix', expected: 'Table first', actual: null, feeling: 'not_expected' } },
  remaining: 7,
  counts: { labelled: 12, target: 200, mineThisWeek: 3, perWeek: 20 },
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  apiFetchMutate.mockReset().mockResolvedValue({ ok: true, data: { saved: true } })
  reload.mockReset()
  toast.error.mockReset()
  toast.info.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const render = (data: NextLabelResponse | null) => {
  pageData.current = data
  act(() => root.render(createElement(BlindLabelSection, { projectId: 'p1' })))
}

describe('BlindLabelSection', () => {
  it('shows the extract and the counter, and 16 plain choices', () => {
    render(ITEM)
    expect(container.textContent).toContain('12 of 200 toward the System One check')
    expect(container.textContent).toContain('The table is below the SQL')
    expect(container.textContent).toContain("Not what I expected")
    const names = [...container.querySelectorAll('[role="group"] button')].map((b) => b.textContent?.trim())
    expect(names).toHaveLength(16)
    expect(names).toContain('None of these')
    expect(names).toContain("Can't tell")
    expect(names).toContain('No experience impact')
    // Never a code or an answer.
    expect(container.textContent).not.toMatch(/\b(exp|stage 2 said|jev)\b/i)
  })

  const settle = async () => {
    await act(async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
  }
  const pick = async (label: string) => {
    const btn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!
    await act(async () => { btn.click() })
    await settle()
  }
  const inDialog = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null

  it('verifies it is you, then saves the label for that report with the proof and moves on', async () => {
    apiFetchMutate.mockResolvedValue({ ok: true, data: { saved: true, verified: true } })
    render(ITEM)
    await pick("Numbers don't agree")
    expect(inDialog('verify-its-you-items')!.textContent).toContain("Numbers don't agree, for this report")
    expect(apiFetchMutate).not.toHaveBeenCalled()
    await act(async () => { inDialog('verify-its-you-go')!.click() })
    await settle()
    expect(apiFetchMutate).toHaveBeenCalledWith('/v1/admin/projects/p1/breakdown-labels', { method: 'POST', body: JSON.stringify({ report_id: 'r1', code: 'mis', personProof: true }) })
    expect(reload).toHaveBeenCalled()
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('saved without verifying: sent without the proof, kept, and said not to count', async () => {
    apiFetchMutate.mockResolvedValue({ ok: true, data: { saved: true, verified: false } })
    render(ITEM)
    await pick("Numbers don't agree")
    await act(async () => { inDialog('verify-its-you-skip')!.click() })
    await settle()
    expect(apiFetchMutate).toHaveBeenCalledWith('/v1/admin/projects/p1/breakdown-labels', { method: 'POST', body: JSON.stringify({ report_id: 'r1', code: 'mis' }) })
    expect(toast.info).toHaveBeenCalledWith('Saved, not counted as yours.', 'Label it again and verify to count it.')
    // The report comes back (an unverified label does not count): the line says why.
    expect(container.querySelector('[data-testid="blind-label-again"]')!.textContent).toContain('Label it again and verify to count it.')
  })

  it('says how many labels are not counted because nobody verified them', () => {
    render({ ...ITEM, counts: { ...ITEM.counts, unverified: 4 } })
    expect(container.querySelector('[data-testid="blind-label-unverified"]')!.textContent).toContain('4 not counted (not verified)')
  })

  it('says so when there is nothing to label', () => {
    render({ ...ITEM, item: null, remaining: 0 })
    expect(container.querySelector('[data-testid="blind-label-empty"]')?.textContent).toContain('Nothing to label in this app now.')
  })
})
