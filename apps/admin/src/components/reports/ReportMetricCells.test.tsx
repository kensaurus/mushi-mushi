/**
 * @vitest-environment jsdom
 */

/**
 * "Check the evidence" on a Bugs row (ADR 0134) says how much evidence there is with the same
 * recount as the bug page's "What happened" line (N4, 2026-12-09): a first read whose stored grade
 * kept One sign still reads two kinds when the row has the person's words and a screenshot.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LookFirstChip } from './ReportMetricCells'
import type { ReportRow } from './types'
import type { BugState } from '../../lib/bugState'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const LOOK = { state: 'diagnosed', label: 'Diagnosed', line: '', action: { kind: 'none', label: '' }, fix_offered: false, fix_offer_reason: 'No model read it.' } as BugState
const row = (over: Partial<ReportRow>) =>
  ({ id: 'r1', project_id: 'p', description: 'the total is wrong', category: 'bug', severity: 'low', summary: 's', status: 'new', created_at: '2026-12-09T00:00:00Z', user_category: 'bug', confidence: null, component: null, source: 'widget', ...over }) as ReportRow

function chipText(r: ReportRow): string | null {
  act(() => root.render(createElement(LookFirstChip, { bugState: LOOK, row: r })))
  return container.querySelector('[data-testid="look-first-chip"]')?.textContent ?? null
}

describe('LookFirstChip evidence words', () => {
  it('a first read with words and a screenshot reads two kinds, as the bug page does', () => {
    const r = row({ screenshot_path: 'shots/1.png', experience: { source: 'stage1', grade: { level: 'E1', signs: ['symbol'] } } } as Partial<ReportRow>)
    expect(chipText(r)).toBe('Check the evidence · Two kinds of evidence agree')
  })

  it('keeps one sign when that is all there is, and names no level for a row never graded', () => {
    expect(chipText(row({ experience: { source: 'stage1', grade: { level: 'E1', signs: ['symbol'] } } }))).toBe('Check the evidence · One sign')
    expect(chipText(row({ experience: null }))).toBe('Check the evidence')
  })

  it('reads a test report from "Send a test report" as a person\'s words via the row\'s metadata_source', () => {
    const r = row({ source: 'site_watch', metadata_source: 'admin_test_report', experience: { grade: { level: 'E1', signs: [] } } })
    expect(chipText(r)).toBe('Check the evidence · One sign')
  })
})
