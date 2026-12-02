/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/report-detail/BeforeAfterCard.test.tsx
 * PURPOSE: Before → After is one surface with two columns split by a hairline,
 *          not two boxes in a card (ADR 0081, 2026-12-02). A long summary is
 *          plain text cut to three lines, whole on hover.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { BeforeAfterCard } from './BeforeAfterCard'
import type { ReportDetail } from './types'

const LONG = 'The lifetime access product could not be fetched or purchased on Android. '.repeat(6).trim()

const report = {
  id: 'r1',
  created_at: '2026-12-01T00:00:00Z',
  status: 'classified',
  summary: LONG,
  description: LONG,
  category: 'bug',
  severity: 'medium',
  console_logs: [],
  fix_attempts: [
    { id: 'f1', pr_url: 'https://example.test/pr/485', pr_number: 485, pr_state: 'closed', agent: 'mcp', files_changed: ['a.ts', 'b.ts'], lines_changed: 12, check_run_conclusion: 'failure' },
  ],
} as unknown as ReportDetail

const render = () => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    <MemoryRouter>
      <BeforeAfterCard report={report} />
    </MemoryRouter>,
  )
  return host
}

describe('BeforeAfterCard', () => {
  it('splits before and after with a hairline, with no box around either', () => {
    const host = render()
    for (const id of ['before-after-before', 'before-after-after']) {
      const pane = host.querySelector(`[data-testid="${id}"]`)!
      expect(pane, id).not.toBeNull()
      expect(pane.className).not.toMatch(/\b(border|rounded-md|rounded-lg)\b/)
    }
    expect(host.querySelector('[data-testid="before-after-before"]')!.parentElement!.className).toContain('sm:divide-x')
  })

  it('shows a long summary as plain text cut to three lines, whole on hover', () => {
    const p = [...render().querySelectorAll('[data-testid="before-after-before"] p')].find((el) => el.textContent === LONG)!
    expect(p).toBeDefined()
    expect(p.className).toContain('line-clamp-3')
    expect(p.getAttribute('title')).toBe(LONG)
  })

  it('still says what the fix changed and links its PR', () => {
    const after = render().querySelector('[data-testid="before-after-after"]')!
    expect(after.textContent).toContain('2 files changed, 12 lines — via mcp')
    expect(after.querySelector('a[href="https://example.test/pr/485"]')).not.toBeNull()
  })
})
