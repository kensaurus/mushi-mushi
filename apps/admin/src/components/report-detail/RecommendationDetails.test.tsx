/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/report-detail/RecommendationDetails.test.tsx
 * PURPOSE: With the server's status on top, the recommendation card is a
 *          closed "Details" with no title and no dispatch button, and Merge
 *          is held with its reason. Regression: live walk 2026-12-01 (W6, U3,
 *          U9): three statuses, three retry buttons and a green Merge inside a
 *          red block on one bug page.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MergeHoldNote, RecommendationDetails } from './RecommendationDetails'
import type { Recommendation } from './deriveRecommendation'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function render(el: ReturnType<typeof createElement>) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, el))
  })
}

const q = (id: string) => container.querySelector(`[data-testid="${id}"]`)

describe('RecommendationDetails', () => {
  it('folds the detail under a closed "Details", with no title and no dispatch button', async () => {
    const dispatch = vi.fn()
    const rec: Recommendation = {
      title: 'A fix is in progress',
      description: 'mushi work: git commit failed: hook steps failed',
      tone: 'urgent',
      actions: [
        { label: 'See the full log →', to: '/fixes', tone: 'ghost' },
        { label: 'Try again', onClick: dispatch, tone: 'primary' },
      ],
    }
    await render(createElement(RecommendationDetails, { recommendation: rec, dispatchAction: dispatch }))
    const fold = q('report-next-step-details') as HTMLDetailsElement
    expect(fold.open).toBe(false)
    expect(fold.id).toBe('report-next-step')
    expect(fold.querySelector('summary')?.textContent).toContain('Details')
    expect(container.textContent).not.toContain('A fix is in progress')
    expect(q('report-next-step-detail-text')?.textContent).toContain('git commit failed')
    const labels = Array.from(fold.querySelectorAll('a, button')).map((b) => b.textContent?.trim())
    expect(labels).toEqual(['See the full log →'])
  })

  it('renders nothing for a card that only repeats the triage row', async () => {
    const rec: Recommendation = { title: 'Triage this report', description: 'x', tone: 'info', repeatsTriageBar: true }
    await render(createElement(RecommendationDetails, { recommendation: rec, dispatchAction: vi.fn() }))
    expect(q('report-next-step-details')).toBeNull()
  })
})

describe('MergeHoldNote', () => {
  it('shows Merge disabled with the reason', async () => {
    await render(createElement(MergeHoldNote, { reason: 'Merge is off: the checks on this PR failed. Fix them first.' }))
    const held = q('report-merge-held')!
    expect((held.querySelector('button') as HTMLButtonElement).disabled).toBe(true)
    expect(held.textContent).toContain('checks on this PR failed')
  })
})
