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

const render = (r: ReportDetail = report) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    <MemoryRouter>
      <BeforeAfterCard report={r} />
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

  it('says a merge past a hold with when and why, and nothing when the reader may not see it', () => {
    const fix = { id: 'f1', pr_url: 'https://example.test/pr/51', pr_number: 51, pr_state: 'merged', agent: 'cursor_cloud', merged_at: '2026-10-25T06:04:31Z' }
    const withIt = (merge_override: unknown) => render({ ...report, fix_attempts: [{ ...fix, merge_override }] } as unknown as ReportDetail)
    const line = (host: HTMLElement) => host.querySelector('[data-testid="merge-override"]')?.textContent ?? null
    expect(line(withIt({ said: 'Merged over a hold by an account with owner or admin rights', reason: 'Checked by hand', at: fix.merged_at }))).toBe('Merged over a hold by an account with owner or admin rights on 25 Oct 2026: Checked by hand')
    expect(line(withIt({ said: 'Merged over a hold by an account with owner or admin rights', reason: null, at: fix.merged_at }))).toBe('Merged over a hold by an account with owner or admin rights on 25 Oct 2026: no reason was stored.')
    expect(line(withIt(null))).toBeNull()
  })

  it('shows what the AI review still asked for: two in the open, more behind one press', () => {
    const fix = { id: 'f1', pr_url: 'https://example.test/pr/51', pr_number: 51, pr_state: 'merged', agent: 'cursor_cloud', merged_at: '2026-10-25T06:04:31Z' }
    const points = [{ kind: 'decision', text: 'Keep the old prices?' }, { kind: 'blocker', text: 'The cart loses its items.' }, { kind: 'removes', text: 'The gift note' }]
    const shown = (some?: unknown[]) => render({ ...report, fix_attempts: [{ ...fix, merge_override: { said: 'Merged over a hold', reason: 'Checked by hand', at: fix.merged_at, ...(some ? { points: some } : {}) } }] } as unknown as ReportDetail).querySelector('[data-testid="merge-override-points"]')
    expect(shown()).toBeNull()
    expect(shown([])).toBeNull()
    const two = shown(points.slice(0, 2))!
    expect(two.tagName).toBe('DIV')
    expect(two.textContent).toBe('2 points of the AI review were still openNeeded a decision: Keep the old prices?Blocker: The cart loses its items.')
    const three = shown(points)!
    expect(three.tagName).toBe('DETAILS')
    expect(three.hasAttribute('open')).toBe(false)
    expect(three.querySelector('summary')!.textContent).toBe('3 points of the AI review were still open')
    expect(three.querySelectorAll('li')).toHaveLength(3)
  })

  // F3: the merge time, not when the agent finished and opened the PR.
  it('a merged PR shows when it merged, not when it was opened', () => {
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    const merged = {
      ...report,
      fix_attempts: [{ id: 'f1', pr_url: 'https://example.test/pr/51', pr_number: 51, pr_state: 'merged', agent: 'cursor_cloud', completed_at: ago(180), merged_at: ago(2), shipped_at: ago(2) }],
    } as unknown as ReportDetail
    const after = render(merged).querySelector('[data-testid="before-after-after"]')!.textContent ?? ''
    expect(after).toMatch(/2 minutes ago/)
    expect(after).not.toMatch(/3 hours ago/)
  })

  it('still says what the fix changed and links its PR', () => {
    const after = render().querySelector('[data-testid="before-after-after"]')!
    // The agent's name, in a sentence (walk r9 NEW 10: it printed the raw id "mcp").
    expect(after.textContent).toContain('2 files changed, 12 lines — via your coding agent')
    expect(after.querySelector('a[href="https://example.test/pr/485"]')).not.toBeNull()
  })

  // Console walk 2026-12-04 (report page gap A): a fix shipped in a batch said "PR merged" and a red
  // "CI failed" for its own closed PR, under a header that said it shipped in the batch.
  it('a fix shipped in a batch PR names the batch, not its own closed PR as merged or its CI', () => {
    const shipped = {
      ...report,
      status: 'fixed',
      fix_attempts: [{
        id: 'f1', pr_url: 'https://github.com/o/r/pull/1692', pr_number: 1692, pr_state: 'closed', check_run_conclusion: 'failure',
        merged_via_pr_number: 1698, merged_via_pr_url: 'https://github.com/o/r/pull/1698', files_changed: ['a.ts'],
      }],
    } as unknown as ReportDetail
    const after = render(shipped).querySelector('[data-testid="before-after-after"]')!
    expect(after.textContent).toContain('PR #1692 closed, folded into #1698 (merged)')
    expect(after.textContent).not.toMatch(/PR merged|CI failure/)
    expect(after.querySelector('a[href="https://github.com/o/r/pull/1698"]')?.textContent).toBe('Batch PR #1698 ↗')
  })

  it('folded and not merged yet says so, and a fix closed by hand is never called merged', () => {
    const folded = {
      ...report,
      status: 'fixing',
      custom_metadata: { folded_into: { pr_number: 1698 } },
      fix_attempts: [{ id: 'f1', pr_url: 'https://github.com/o/r/pull/1692', pr_number: 1692, pr_state: 'closed', check_run_conclusion: 'failure' }],
    } as unknown as ReportDetail
    expect(render(folded).querySelector('[data-testid="before-after-after"]')!.textContent).toContain('PR #1692 closed, folded into #1698 (not merged yet)')
    const byHand = { ...report, status: 'fixed', fix_attempts: [{ id: 'f1', pr_url: null, pr_number: null, pr_state: null, agent: 'mcp' }] } as unknown as ReportDetail
    expect(render(byHand).querySelector('[data-testid="before-after-after"]')!.textContent).not.toContain('PR merged')
  })
})
