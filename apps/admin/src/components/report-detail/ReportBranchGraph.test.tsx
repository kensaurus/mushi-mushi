/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/report-detail/ReportBranchGraph.test.tsx
 * PURPOSE: Branch & PR timeline is one surface (ADR 0081, 2026-12-02): its
 *          branch / CI / PR rows keep their hairlines but draw no box, and the
 *          pipeline events draw none either. DetailRows keeps its box outside a card.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { Card } from '../ui/layout'
import { DetailRows } from '../ui/fields'
import type { FixTimelineEvent } from '../FixGitGraph'
import { closedPrHistory, readOwnPr, ReportBranchGraph } from './ReportBranchGraph'
import type { ReportFixAttempt } from './types'

const parse = (html: string) => {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

const fix = {
  id: 'fix-1',
  status: 'completed',
  branch: 'bugfix/MUSHI-dbe01fc6-9cc8-4423-a7f8-eeabfb322466-local-claude-3',
  pr_url: 'https://example.test/acme/app/pull/485',
  pr_number: 485,
  pr_state: 'closed',
  check_run_conclusion: 'failure',
  check_run_status: 'completed',
  commit_sha: '6400bf7aa',
  files_changed: ['a.ts'],
  lines_changed: 102,
  agent: 'mcp',
} as unknown as ReportFixAttempt

describe('ReportBranchGraph', () => {
  it('lists the branch, CI and PR as hairline rows with no box inside the section', () => {
    window.localStorage.setItem(`mushi.report-branchgraph.open:${fix.id}`, '1')
    const host = parse(renderToStaticMarkup(<MemoryRouter><ReportBranchGraph fix={fix} /></MemoryRouter>))
    const rows = host.querySelector('[data-detail-rows]')!
    expect(rows.getAttribute('data-detail-rows')).toBe('flat')
    expect(rows.className).toContain('divide-y')
    expect(rows.className).not.toMatch(/\b(rounded-md|border)\b/)
    expect(rows.textContent).toContain('Branch')
    expect(rows.textContent).toContain(fix.branch as string)
    const events = host.querySelector('[data-contained]')!
    expect(events.getAttribute('data-contained')).toBe('flat')
    expect(events.textContent).toContain('Pipeline events')
  })
})

// A worker PR closed unmerged and folded into a batch that shipped (live shape, 2026-12-04): rows
// written before 2026-12-05 kept pr_state 'merged' and merged_at from the batch merge, plus
// merged_via_pr_*.
const shipped = {
  ...fix,
  pr_url: 'https://example.test/acme/app/pull/1417',
  pr_number: 1417,
  pr_state: 'merged',
  merged_at: '2026-12-04T05:03:37Z',
  merged_via_pr_number: 1421,
  merged_via_pr_url: 'https://example.test/acme/app/pull/1421',
} as unknown as ReportFixAttempt

// The same fix written since 2026-12-05: its own PR stays closed, shipped_at + merged_via_pr_*.
const shippedSplit = {
  ...shipped,
  pr_state: 'closed',
  merged_at: null,
  shipped_at: '2026-12-04T05:03:37Z',
} as unknown as ReportFixAttempt

// Closed unmerged and folded, before the batch merged: no merged_via yet.
const foldedOnly = { ...fix, pr_number: 1676, pr_state: 'closed', merged_at: null } as unknown as ReportFixAttempt

/** These cases read the opened panel: a finished fix starts folded (branchGraphOpenByDefault), so open it as a person's saved choice would. */
const render = (f: ReportFixAttempt, foldedInto: { number: number; url: string | null } | null = null) => {
  window.localStorage.setItem(`mushi.report-branchgraph.open:${f.id}`, '1')
  return parse(renderToStaticMarkup(<MemoryRouter><ReportBranchGraph fix={f} foldedInto={foldedInto} /></MemoryRouter>))
}

describe('ReportBranchGraph, a closed worker PR', () => {
  it('names the PR it shipped in, calls its own PR closed, and shows no CI result for it', () => {
    const host = render(shipped)
    const header = host.querySelector('button[aria-expanded]')!.textContent!
    expect(header).toContain('Shipped in PR #1421')
    expect(header).toContain('PR #1417 (closed)')
    expect(header).not.toMatch(/CI ·/i)
    const rows = host.querySelector('[data-detail-rows]')!.textContent!
    expect(rows).not.toContain('merged')
    expect(rows).not.toContain('CI status')
    expect(rows).toContain('closed')
    const links = [...host.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])
    expect(links).toContainEqual(['Shipped in PR #1421 ↗', 'https://example.test/acme/app/pull/1421'])
    expect(links).toContainEqual(['PR #1417 (closed) ↗', 'https://example.test/acme/app/pull/1417'])
    expect(host.textContent).not.toContain('View PR')
  })

  it('reads a fix shipped in a batch the same way once its own PR stays closed', () => {
    const header = render(shippedSplit).querySelector('button[aria-expanded]')!.textContent!
    expect(header).toContain('Shipped in PR #1421')
    expect(header).toContain('PR #1417 (closed)')
    expect(header).not.toMatch(/CI ·/i)
  })

  it('names the batch it was folded into before that batch merges', () => {
    const host = render(foldedOnly, { number: 1683, url: 'https://example.test/acme/app/pull/1683' })
    const header = host.querySelector('button[aria-expanded]')!.textContent!
    expect(header).toContain('Folded into PR #1683')
    expect(header).toContain('PR #1676 (closed)')
    expect(header).not.toMatch(/CI ·/i)
    expect(host.querySelector('[data-detail-rows]')!.textContent).not.toContain('CI status')
  })

  it('keeps the PR, its CI result and its state for a PR that is still open', () => {
    const open = { ...fix, pr_number: 1485, pr_url: 'https://example.test/acme/app/pull/1485', pr_state: 'open' }
    const host = render(open as unknown as ReportFixAttempt, { number: 9, url: null })
    const header = host.querySelector('button[aria-expanded]')!.textContent!
    expect(header).toContain('PR #1485')
    expect(header).not.toContain('(closed)')
    expect(header).not.toContain('Folded into')
    expect(header).toMatch(/CI · failure/i)
    expect(host.querySelector('[data-detail-rows]')!.textContent).toContain('CI status')
    expect(host.textContent).toContain('View PR #1485')
  })
})

describe('closedPrHistory', () => {
  const events = [
    { kind: 'pr_state_changed', status: 'pending', label: 'Folded into #1421', at: 't3' },
    { kind: 'pr_state_changed', status: 'fail', label: 'PR closed without merge', at: 't2' },
    { kind: 'pr_state_changed', status: 'ok', label: 'Shipped in #1421', at: 't1' },
    { kind: 'ci_resolved', status: 'fail', label: 'CI failure', at: 't0' },
  ] as unknown as FixTimelineEvent[]

  it("turns a closed PR's own state changes into plain history, and leaves CI and shipped events", () => {
    const out = closedPrHistory(events, true)
    expect(out.map((e) => e.status)).toEqual([null, null, 'ok', 'fail'])
    expect(readOwnPr(shipped)).toEqual({ ownPrClosed: true, shippedVia: { number: 1421, url: 'https://example.test/acme/app/pull/1421' } })
  })

  it("leaves an open PR's events as they are", () => {
    expect(closedPrHistory(events, false)).toBe(events)
    expect(readOwnPr({ ...fix, pr_state: 'merged', merged_at: 'x' } as unknown as ReportFixAttempt).ownPrClosed).toBe(false)
  })
})

describe('DetailRows', () => {
  const items = [{ label: 'Commit', value: '6400bf7' }]
  it('keeps its box outside a card', () => {
    const dl = parse(renderToStaticMarkup(<DetailRows items={items} dense />)).querySelector('dl')!
    expect(dl.getAttribute('data-detail-rows')).toBe('box')
    expect(dl.className).toContain('rounded-md')
  })
  it('draws no box inside a card, unless asked to', () => {
    const flat = parse(renderToStaticMarkup(<Card><DetailRows items={items} dense /></Card>)).querySelector('dl')!
    expect(flat.getAttribute('data-detail-rows')).toBe('flat')
    expect(flat.className).not.toContain('rounded-md')
    const boxed = parse(renderToStaticMarkup(<Card><DetailRows items={items} dense boxed /></Card>)).querySelector('dl')!
    expect(boxed.getAttribute('data-detail-rows')).toBe('box')
  })
})

// ADR 0131 N3/N4, live walk 2026-12-08 finding 5: the Agent row said "grok-4.7-xhigh" (the model)
// while the trace footer said "mcp" and the branch "-local-cursor".
describe('ReportBranchGraph names the agent once', () => {
  it('the Agent row is the attempt kind and its model; the branch stays a branch', () => {
    const host = render({ ...fix, llm_model: 'claude-sonnet-5-5' } as unknown as ReportFixAttempt)
    expect(host.querySelector('[data-testid="branch-graph-agent"]')?.textContent).toBe('Claude Code (local) · claude-sonnet-5-5')
    expect(host.querySelector('[data-detail-rows]')!.textContent).not.toMatch(/Agentmcp/)
  })
})

describe('branchGraphOpenByDefault', () => {
  it('opens while the fix runs or after it failed, and starts folded once it finished', async () => {
    const { branchGraphOpenByDefault } = await import('./ReportBranchGraph')
    expect(branchGraphOpenByDefault({ status: 'running' } as never)).toBe(true)
    expect(branchGraphOpenByDefault({ status: 'queued' } as never)).toBe(true)
    expect(branchGraphOpenByDefault({ status: 'failed' } as never)).toBe(true)
    expect(branchGraphOpenByDefault({ status: 'completed' } as never)).toBe(false)
  })
})

