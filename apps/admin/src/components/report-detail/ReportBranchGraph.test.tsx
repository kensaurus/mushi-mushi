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
import { ReportBranchGraph } from './ReportBranchGraph'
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
