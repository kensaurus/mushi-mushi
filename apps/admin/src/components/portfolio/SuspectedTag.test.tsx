/**
 * @vitest-environment jsdom
 */

/**
 * A suspected finding is quiet everywhere it is drawn (2026-12-17): no red ×, the word
 * "Suspected", below every checked warning. The false "Secret function open to anyone" was the
 * most alarming mark in the portfolio.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FindingGroup } from '../../lib/portfolioTypes'
import { fixOnceRows } from '../../lib/groupAppFindings'
import { findingMark, isSeriousFinding } from '../../lib/findingEvidence'
import { recipeVerdict } from '../recipe/recipeVerdict'
import { ToastProvider } from '../../lib/toast'
import { CheckPane } from '../fullstack-audit/CheckPane'
import { FindingsMatrix } from './FindingsMatrix'
import { radarBadge, radarLabel } from './portfolioView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const iconFor = (id: string) => ({ project_id: id, project_name: id, project_slug: id })
const group = (over: Partial<FindingGroup>): FindingGroup => ({
  ruleId: 'x', title: null, gate: 'portfolio_radar', gateLabel: 'App hole checks', severity: 'warn', projectIds: ['a', 'b'], findingCount: 2,
  sampleMessage: 'A sample sentence.', suggestedFix: 'The fix prompt', ...over,
})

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
const render = (el: ReturnType<typeof createElement>) => act(async () => root.render(createElement(MemoryRouter, null, el)))

describe('suspected findings', () => {
  it('draws the secret-function guess with the grey mark and the word, after a checked warning', async () => {
    const rows = fixOnceRows([
      // Even at `error` from an older server row, a suspected finding is never red.
      group({ ruleId: 'rpc_secret_reachable_by_anon', severity: 'error', evidence: 'suspected', projectIds: ['a', 'b', 'c', 'd', 'e'] }),
      group({ ruleId: 'spend_cap_unset', evidence: 'checked' }),
      group({ ruleId: 'byok_key_invalid', severity: 'error', evidence: 'checked' }),
    ], (g) => g.sampleMessage)
    expect(rows.map((r) => r.ruleId)).toEqual(['byok_key_invalid', 'spend_cap_unset', 'rpc_secret_reachable_by_anon'])
    await render(createElement(FindingsMatrix, { rows, appOrder: ['a', 'b', 'c', 'd', 'e'], iconFor }))
    const row = container.querySelector('[data-testid="fix-once-row-rpc_secret_reachable_by_anon"]')!
    expect(row.querySelector('[data-testid="status-mark"]')!.getAttribute('data-status')).toBe('idle')
    expect(row.querySelector('[data-testid="suspected-tag"]')!.textContent).toBe('Suspected')
    expect(row.innerHTML).not.toContain('bg-st-failed')
    const checked = container.querySelector('[data-testid="fix-once-row-byok_key_invalid"]')!
    expect(checked.querySelector('[data-testid="status-mark"]')!.getAttribute('data-status')).toBe('failed')
    expect(checked.querySelector('[data-testid="suspected-tag"]')).toBeNull()
  })

  it('is never serious, and a finding from an older server (no tier) still can be', () => {
    expect(isSeriousFinding({ severity: 'error', evidence: 'suspected' })).toBe(false)
    expect(isSeriousFinding({ severity: 'error' })).toBe(true)
    expect(findingMark({ severity: 'error', evidence: 'suspected' })).toEqual({ status: 'idle', word: 'Suspected' })
  })

  it('reads a check with only suspected findings as Suspected, and one checked finding wins', () => {
    const suspected = { severity: 'warn', evidence: 'suspected' as const }
    expect(radarBadge({ state: 'finding', findings: [suspected] })).toEqual({ label: 'Suspected', tone: 'neutral' })
    expect(radarBadge({ state: 'finding', findings: [suspected, { severity: 'error', evidence: 'checked' }] }).tone).toBe('danger')
    expect(radarBadge({ state: 'finding', findings: [suspected, { severity: 'warn', evidence: 'checked' }] }).tone).toBe('warn')
  })

  it('does not turn the What it is built from lead amber, and names the problem', () => {
    const v = recipeVerdict({
      detectors: [{ ruleId: 'provider_limit_unset', title: 'AI providers have a spending limit', state: 'finding', findings: [{ severity: 'warn', evidence: 'suspected', fix: 'f' }] }],
      holes: 0,
      behind: [],
    })
    expect(v.tone).toBe('neutral')
    expect(v.sentence).toBe('No risk check confirmed a problem. Worth a look: No limit at the AI provider (suspected).')
  })

  it('says in the app card how many of its risks are only suspected', () => {
    const hint = radarLabel({ checkedAt: '2026-12-17T00:00:00Z', status: 'warn', open: { error: 0, warn: 3, info: 0 }, suspected: 1, unchecked: 0, errored: 0 }).hint
    expect(hint).toContain('3 to look at. 1 of them is only suspected.')
  })

  it('writes "suspected" in place of the severity on an audit row', async () => {
    const f = { id: '1', message: 'm', severity: 'warn', evidence: 'suspected' as const, rule_id: 'provider_limit_unset', gate_run_id: 'r', gate: 'portfolio_radar' }
    const group = { gate: 'portfolio_radar', status: 'warn', ranAt: null, commitSha: null, stale: false, open: 1, rules: [], findings: [f] }
    await render(createElement(ToastProvider, null, createElement(CheckPane, { projectId: 'p', group, onChanged: () => {} })))
    // The word leads the row, so it starts with a capital (2026-12-18); the severity is never said.
    const row = container.querySelector('[data-testid="gate-finding-row"]')!.closest('section')!
    expect(row.textContent).toContain('Suspected')
    expect(row.textContent).not.toMatch(/\bwarn/i)
    expect(container.innerHTML).not.toMatch(/text-(danger|warn)\b/)
  })
})
