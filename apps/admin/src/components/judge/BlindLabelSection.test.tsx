/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/judge/BlindLabelSection.test.tsx
 * PURPOSE: ADR 0138's blind labels: the person sees the extract only (never a code or an answer),
 *          picks one of 16 choices, and the counter says how far the System One check is.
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

  it('saves the label for that report and moves on', async () => {
    render(ITEM)
    const btn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === "Numbers don't agree")!
    await act(async () => { btn.click() })
    expect(apiFetchMutate).toHaveBeenCalledWith('/v1/admin/projects/p1/breakdown-labels', { method: 'POST', body: JSON.stringify({ report_id: 'r1', code: 'mis' }) })
    expect(reload).toHaveBeenCalled()
  })

  it('says so when there is nothing to label', () => {
    render({ ...ITEM, item: null, remaining: 0 })
    expect(container.querySelector('[data-testid="blind-label-empty"]')?.textContent).toContain('Nothing to label in this app now.')
  })
})
