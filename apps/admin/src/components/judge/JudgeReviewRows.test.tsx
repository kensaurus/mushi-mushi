/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/judge/JudgeReviewRows.test.tsx
 * PURPOSE: Judge Accept / Keep (R4-2, 2026-12-10): both go through "Verify it's you" and send
 *          `personProof: true`; only then does the row read Reviewed. A row someone decided without
 *          the check reads "Kept (not verified)" and keeps its buttons.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), push: vi.fn(), warn: vi.fn() },
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => mocks.toast }))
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

import { JudgeReviewRows, type ReviewRow } from './JudgeReviewRows'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ROW: ReviewRow = {
  id: 'e1',
  report_id: 'r1',
  judge_score: 0.49,
  report_summary: 'Pay button does nothing',
  report_category: 'bug',
  grader_patch: { category: 'visual' },
  reviewed: false,
  judge_reasoning: 'The checkout crash is a visual break.',
}

let host: HTMLDivElement
let root: Root
const q = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}
const buttonText = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as HTMLButtonElement

beforeEach(() => {
  mocks.apiFetch.mockReset().mockResolvedValue({ ok: true, data: {} })
  for (const f of Object.values(mocks.toast)) f.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const render = (rows: ReviewRow[]) =>
  act(() => root.render(createElement(MemoryRouter, null, createElement(JudgeReviewRows, { rows, canEdit: true, onChanged: vi.fn() }))))

describe('JudgeReviewRows', () => {
  it('Accept verifies it is you first, then sends the proof and reads Reviewed', async () => {
    render([ROW])
    await act(async () => buttonText("Accept grader's view").click())
    await settle()
    expect(q('verify-its-you-items')!.textContent).toContain('Pay button does nothing')
    expect(mocks.apiFetch).not.toHaveBeenCalled()
    await act(async () => q('verify-its-you-go')!.click())
    await settle()
    const [path, init] = mocks.apiFetch.mock.calls[0]!
    expect(path).toBe('/v1/admin/reports/r1')
    expect(JSON.parse((init as { body: string }).body)).toMatchObject({ category: 'visual', personProof: true })
    expect(host.textContent).toContain('Reviewed')
  })

  it('saved without verifying: sent without the proof and read as not verified, never Reviewed', async () => {
    render([ROW])
    await act(async () => buttonText('Keep diagnosis').click())
    await settle()
    await act(async () => q('verify-its-you-skip')!.click())
    await settle()
    const body = JSON.parse((mocks.apiFetch.mock.calls[0]![1] as { body: string }).body)
    expect(body).not.toHaveProperty('personProof')
    expect(host.querySelector('[data-testid="judge-review-unverified"]')!.textContent).toBe('Kept (not verified)')
    expect(host.textContent).not.toContain('Reviewed')
  })

  it('a row the server says nobody verified reads "Kept (not verified)" and keeps its buttons', () => {
    render([{ ...ROW, reviewed_unverified: true }])
    expect(host.querySelector('[data-testid="judge-review-unverified"]')!.textContent).toBe('Kept (not verified)')
    expect(buttonText("Accept grader's view")).toBeTruthy()
  })
})
