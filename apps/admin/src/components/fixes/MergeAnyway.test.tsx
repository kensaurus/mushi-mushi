/**
 * @vitest-environment jsdom
 */

/**
 * "Merge anyway" (D22, lead 2026-12-10; report eac8064d): a person merges a fix the AI review held,
 * with a one-line reason, through the normal gated merge (override + overrideReason). A high-risk
 * change the person has not read opens its diff here first and says why; so does the server's
 * DIFF_NOT_READ refusal.
 *
 * R4-2 (2026-12-10): Merge anyway goes through "Verify it's you" first (no way past it) and is
 * sent with `personProof: true`.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  diffRead: null as unknown,
  merge: { ok: true, data: { merged: true, reportStatus: 'fixed' } } as Record<string, unknown>,
  posts: [] as Array<{ path: string; body: Record<string, unknown> }>,
}))
vi.mock('../../lib/supabase', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  apiFetch: vi.fn(async (path: string, init: { method?: string; body?: string } = {}) => {
    if (path.endsWith('/timeline')) return { ok: true, data: { diff_read: api.diffRead } }
    if (path.endsWith('/diff')) return { ok: true, data: { files: [{ filename: 'src/lib/auth/session.ts', additions: 1, deletions: 0, patch: '+x' }], complete: true } }
    if (path.endsWith('/merge')) {
      api.posts.push({ path, body: JSON.parse(init.body ?? '{}') as Record<string, unknown> })
      return api.merge
    }
    return { ok: true, data: {} }
  }),
}))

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

import { MergeAnyway } from './MergeAnyway'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

beforeEach(() => {
  api.diffRead = { required: false, read: false, status: 'not_read', via: null, areas: [], reason: null }
  api.merge = { ok: true, data: { merged: true, reportStatus: 'fixed' } }
  api.posts = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function open(onMerged = vi.fn()) {
  await act(async () => root.render(createElement(MergeAnyway, { fixId: 'f1', prUrl: 'https://github.com/acme/app/pull/7', onMerged })))
  await act(async () => q('fix-merge-anyway')!.click())
  await settle()
  return onMerged
}
async function typeReason(text: string) {
  const input = q('fix-merge-anyway-reason') as HTMLInputElement
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const confirm = () => q('fix-merge-anyway-confirm') as HTMLButtonElement
/** Press Merge anyway, then pass "Verify it's you" (portaled to the page body). */
async function confirmAndVerify() {
  await act(async () => confirm().click())
  await settle()
  const go = document.body.querySelector('[data-testid="verify-its-you-go"]') as HTMLButtonElement
  expect(document.body.querySelector('[data-testid="verify-its-you-skip"]')).toBeNull()
  await act(async () => go.click())
  await settle()
}

describe('MergeAnyway', () => {
  it('needs a reason, then merges through the gated merge with override and the reason', async () => {
    const onMerged = await open()
    expect(confirm().disabled).toBe(true)
    await typeReason('I read the diff; the review is about a comment.')
    expect(confirm().disabled).toBe(false)
    await act(async () => confirm().click())
    await settle()
    // R4-2: nothing is sent before the check passes.
    expect(api.posts).toEqual([])
    await act(async () => (document.body.querySelector('[data-testid="verify-its-you-go"]') as HTMLButtonElement).click())
    await settle()
    expect(api.posts).toEqual([{ path: '/v1/admin/fixes/f1/merge', body: expect.objectContaining({ mergeMethod: 'squash', override: true, overrideReason: 'I read the diff; the review is about a comment.', personProof: true }) }])
    expect(onMerged).toHaveBeenCalledWith('fixed')
  })

  it('a high-risk change nobody read opens its diff first and says why; Merge anyway waits', async () => {
    api.diffRead = { required: true, read: false, status: 'not_read', via: null, areas: ['sign-in'], reason: 'Open the diff and read it before merging this change: it touches sign-in.' }
    await open()
    expect(q('fix-merge-anyway-read-first')!.textContent).toContain('Read the diff first: it touches sign-in.')
    expect(q('fix-diff-reader')).not.toBeNull()
    await typeReason('Checked by hand')
    expect(confirm().disabled).toBe(true)
    expect(api.posts).toEqual([])
  })

  it("the server's DIFF_NOT_READ refusal opens the diff with its words", async () => {
    api.diffRead = null
    api.merge = { ok: false, error: { code: 'DIFF_NOT_READ', message: 'Open the diff and read it before merging this change: it touches payments.' } }
    await open()
    await typeReason('Checked by hand')
    await confirmAndVerify()
    expect(q('fix-merge-anyway-read-first')!.textContent).toContain('it touches payments')
    expect(q('fix-diff-reader')).not.toBeNull()
    expect(confirm().disabled).toBe(true)
  })

  it('shows any other refusal in its own words', async () => {
    api.merge = { ok: false, error: { code: 'PERSON_ONLY', message: 'A person merges past the review. This browser reports automation, so Mushi Mushi did not merge.' } }
    await open()
    await typeReason('Checked by hand')
    await confirmAndVerify()
    expect(q('fix-merge-anyway-error')!.textContent).toContain('A person merges past the review')
  })
})
