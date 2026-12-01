/**
 * FILE: apps/admin/src/components/FixProgressStream.test.tsx
 * PURPOSE: The fix progress card on a report. An agent's answer ("already
 *          fixed", "nothing to change") is quoted once by the recommendation
 *          above it; the card must not print it again as a red "Attempt error"
 *          (journey walk, 2026-11-28: the same verdict showed three times).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../lib/supabase', () => ({ apiFetch: api.fetch }))
vi.mock('../lib/usePlatformIntegrations', () => ({ usePlatformIntegrations: () => ({ traceUrl: () => null }) }))

import { FixProgressStream } from './FixProgressStream'
import type { DispatchState } from '../lib/dispatchFix'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  api.fetch.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

let n = 0
async function renderWith(attempt: Record<string, unknown>, status = 'completed', attemptErrorShownAbove = false) {
  // A new report id each time, so the card fetches the new attempt.
  n += 1
  api.fetch.mockResolvedValue({ ok: true, data: { fixes: [{ id: 'f1', agent: 'cursor_cloud', started_at: '2026-11-28T00:00:00Z', ...attempt }] } })
  const state = { status } as unknown as DispatchState
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(FixProgressStream, { reportId: `r${n}`, dispatchState: state, attemptErrorShownAbove })))
  })
}

describe('FixProgressStream', () => {
  it('names the card in plain words, not "PDCA loop"', async () => {
    await renderWith({ status: 'completed' })
    expect(container.textContent).toContain('Fix progress')
    expect(container.textContent).not.toContain('PDCA')
  })

  it('does not repeat an agent verdict as an "Attempt error"', async () => {
    await renderWith({ status: 'failed', error: 'Agent found nothing to change: the guard is already in place.' })
    expect(container.querySelector('[data-testid="fix-progress-attempt-error"]')).toBeNull()
    await renderWith({ status: 'failed', failure_category: 'not_actionable', error: 'No code to tie this to.' })
    expect(api.fetch).toHaveBeenLastCalledWith(expect.stringContaining('report_id=r'))
    expect(container.querySelector('[data-testid="fix-progress-attempt-error"]')).toBeNull()
    expect(container.textContent).not.toContain('No code to tie this to.')
  })

  it('an idle page with a failed attempt shows no "Not started" chip (live page, 2026-11-30)', async () => {
    await renderWith({ status: 'failed', error: 'Agent exited 1' }, 'idle')
    await act(async () => {})
    expect(container.textContent).toContain('Fix progress')
    expect(container.textContent).not.toContain('Not started')
    expect(container.textContent).not.toMatch(/Completed|Failed/)
  })

  it('shows the proposed fix in plain sentences, the agent log folded', async () => {
    await renderWith({
      status: 'completed',
      summary: 'fix(checkout): stop the double submit',
      files_changed: ['src/checkout/Pay.tsx', 'src/checkout/pay.test.ts'],
      lines_changed: 18,
      rationale: 'The button fired twice because the handler was bound on every render. Long details follow.',
    })
    await act(async () => {})
    const fix = container.querySelector('[data-testid="proposed-fix-sentences"]')
    expect(fix?.textContent).toBe(
      'Stop the double submit. Changes 2 files (Pay.tsx and pay.test.ts), 18 lines. The button fired twice because the handler was bound on every render.',
    )
    const log = container.querySelector('[data-testid="proposed-fix-log"]') as HTMLDetailsElement
    expect(log.open).toBe(false)
    expect(log.textContent).toContain('Show agent log')
    expect(log.textContent).toContain('Long details follow.')
  })

  // Live walk 2026-12-01 (U9): the raw error showed three times on one page. A real error
  // stays reachable, as a plain line with the raw text behind Details.
  it('still shows a real error, its raw text behind Details', async () => {
    await renderWith({ status: 'failed', error: 'GitHub API 502 while pushing the branch' })
    const fold = container.querySelector('[data-testid="fix-progress-attempt-error"]') as HTMLDetailsElement
    expect(fold).not.toBeNull()
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')?.textContent).toContain('The last attempt stopped with an error')
    expect(fold.textContent).toContain('GitHub API 502')
  })

  it('leaves the raw error out when the page already shows it above', async () => {
    await renderWith({ status: 'failed', error: 'GitHub API 502 while pushing the branch' }, 'completed', true)
    expect(container.querySelector('[data-testid="fix-progress-attempt-error"]')).toBeNull()
  })
})
