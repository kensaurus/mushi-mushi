/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/screens/ScreensCauses.test.tsx
 * PURPOSE: "Fix these first" after fixes shipped (owner 2026-12-04: "why are
 *          all the screens still so low score?"). On the console's only check
 *          36 of the 47 causes had been made bugs whose fixes merged, and all
 *          of them still read as open serious problems. A cause whose fix
 *          shipped after the check is listed apart, "Fixed since this check:
 *          check again to confirm", and is not counted; one whose fix shipped
 *          before the check that still sees it stays open.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetchMutate: vi.fn() }))

import { ScreensCauses } from './ScreensCauses'
import type { UxScorecardCause } from '../../lib/uxScorecard'

const CHECKED = '2026-11-21T13:03:57Z'
const cause = (key: string, fixedAt: string | null | 'none'): UxScorecardCause => ({
  patternKey: `ux:copy:${key}`,
  dimension: 'copy',
  severity: 'high',
  kind: 'shared',
  title: `Problem ${key}`,
  problem: 'p',
  fix: 'f',
  pages: [{ key: '/a', label: 'A', issueTitle: 'Problem', evidence: 'seen' }],
  confidence: 0.9,
  evidenceSeen: true,
  mark:
    fixedAt === 'none'
      ? null
      : { verdict: 'bug', reason: null, note: null, at: '2026-11-22T00:00:00Z', reportId: `r-${key}`, fixed: { pr: 1346, url: null, at: fixedAt } },
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Fix these first after fixes shipped', () => {
  it('lists a cause fixed since the check apart, with its PR, and counts only the open ones', () => {
    const causes = [cause('open', 'none'), cause('shipped', '2026-12-03T00:00:00Z'), cause('did-not-hold', '2026-11-20T00:00:00Z')]
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(ScreensCauses, {
            causes,
            rows: [{ key: '/a', label: 'A', sameAs: null }],
            counts: { all: 2, serious: 0, many: 0 },
            filter: 'all',
            onFilter: vi.fn(),
            onOpenScreen: vi.fn(),
            verdicts: { projectId: 'p', runId: 'run', onChanged: vi.fn(), checkedAt: CHECKED },
          }),
        ),
      ),
    )
    // Between a phone and 1024 px the title is first and has the whole line; the buttons stand under it.
    const line = host.querySelector('[data-testid="screens-cause"] > [data-list-row-line]')!
    expect(line.firstElementChild!.textContent).toContain('Problem open')
    expect(line.lastElementChild!.querySelector('[data-testid="finding-confirm"]')).not.toBeNull()
    expect(line.parentElement!.className).toContain('sm:max-lg:[&>[data-list-row-line]>:first-child]:basis-full')
    const heading = host.querySelector('h2')!.textContent
    expect(heading).toBe('Fix these first2')
    const open = [...host.querySelectorAll('ol')[0]!.querySelectorAll('[data-testid="screens-cause"]')].map((li) => li.getAttribute('data-finding'))
    expect(open).toEqual(['ux:copy:open', 'ux:copy:did-not-hold'])
    const fixed = host.querySelector('[data-testid="screens-causes-fixed"]')!
    expect(fixed.querySelector('summary')!.textContent).toBe('Fixed since this check (1): check again to confirm')
    expect(fixed.querySelector('[data-testid="finding-fixed"]')!.textContent).toBe('PR #1346 shipped, not checked again')
    expect(host.textContent).toContain('PR #1346 shipped, but still seen')
    // The whole sentence stays in the hover text.
    expect(fixed.querySelector('[data-testid="finding-fixed"]')!.getAttribute('title')).toBe('Fixed in PR #1346 on 3 Dec. Check again to confirm')
    // No facts column: with one, a long verdict in any row left every title with no width.
    for (const row of host.querySelectorAll('[data-testid="screens-cause"]')) {
      expect(row.querySelector('[data-list-row-line]')!.className).toContain('sm:col-span-3')
    }
  })

  it('on a phone a row holds no verdict buttons: it opens, and they are inside', () => {
    const real = window.matchMedia
    window.matchMedia = ((q: string) => ({ matches: q.includes('max-width: 639px'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    try {
      act(() =>
        root.render(
          createElement(
            MemoryRouter,
            null,
            createElement(ScreensCauses, { causes: [cause('open', 'none')], rows: [{ key: '/a', label: 'A', sameAs: null }], counts: { all: 1, serious: 0, many: 0 }, filter: 'all', onFilter: vi.fn(), onOpenScreen: vi.fn(), verdicts: { projectId: 'p', runId: 'run', onChanged: vi.fn(), checkedAt: CHECKED } }),
          ),
        ),
      )
      const row = host.querySelector<HTMLElement>('[data-testid="screens-cause"]')!
      expect(row.querySelector('[data-testid="finding-confirm"]')).toBeNull()
      act(() => row.click())
      expect(row.querySelector('[data-list-row-detail] [data-testid="finding-confirm"]')).not.toBeNull()
    } finally {
      window.matchMedia = real
    }
  })
})
