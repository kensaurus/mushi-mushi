/**
 * FILE: apps/admin/src/components/recipe/RiskCheckPane.test.tsx
 * PURPOSE: The risk check in hand. Each finding stands in full; its "Copy fix prompt" is a labelled
 *          button with a desktop and phone hit target (ADR 0078), not an icon-only 24px control
 *          (report 17fad45c), and a finding with no fix has none. A check that could not finish offers
 *          another run and keeps the raw error behind Details; dependency holes are a table.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RadarView } from '../../lib/radarTypes'
import type { HoleRow } from './dependencyHoles'
import { RiskCheckPane } from './RiskCheckPane'
import { checkFixPrompt } from './riskChecks'

const RADAR: RadarView = {
  projectId: 'p1',
  checkedAt: '2026-12-01T00:00:00.000Z',
  ciCheckedAt: null,
  vulnsCheckedAt: null,
  status: 'fail',
  detectors: [
    {
      ruleId: 'privacy_link',
      title: 'Privacy link',
      prevents: 'A store rejection',
      source: 'public_probe',
      state: 'finding',
      reason: 'The privacy link returns 404.',
      checkedAt: '2026-12-01T00:00:00.000Z',
      from: 'portfolio_radar',
      findings: [
        {
          id: 'f1',
          severity: 'high',
          message: 'Privacy page is missing',
          filePath: null,
          line: null,
          fix: 'Add a /privacy page and link it from the footer.',
          target: null,
        },
        {
          id: 'f2',
          severity: 'low',
          message: 'Footer has no other problem',
          filePath: null,
          line: null,
          fix: null,
          target: null,
        },
      ],
    },
  ],
}

let host: HTMLDivElement
let root: Root
let originalClipboard: Navigator['clipboard']
let originalActFlag: boolean | undefined

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  originalClipboard = navigator.clipboard
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } })
  originalActFlag = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Object.assign(navigator, { clipboard: originalClipboard })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalActFlag
})

const CHECK = RADAR.detectors[0]!
const onRun = vi.fn()
async function render(o: Partial<Parameters<typeof RiskCheckPane>[0]> = {}) {
  await act(async () => {
    root.render(createElement(MemoryRouter, { key: o.check?.ruleId }, createElement(RiskCheckPane, { check: CHECK, holes: [], locked: null, running: false, onRun, ...o })))
  })
}
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)

describe('a check that found something', () => {
  it('shows a labeled Copy fix prompt beside a finding, sized for a finger, and copies that finding', async () => {
    await render()
    expect(host.textContent).toContain('Not met')
    expect(host.textContent).toContain('What it prevents: A store rejection')
    const findings = host.querySelector('[data-testid="radar-findings"]')!
    const copies = findings.querySelectorAll<HTMLButtonElement>('[data-testid="copy-finding-prompt"]')
    expect(copies).toHaveLength(1)
    const copy = copies[0]!
    expect(copy.textContent).toBe('Copy fix prompt')
    expect(copy.getAttribute('aria-label')).toBeNull()
    expect(copy.className).toContain('min-h-8')
    expect(copy.className).toContain('max-sm:min-h-10')
    expect(copy.className).not.toMatch(/(?:^|\s)h-6(?:\s|$)/)
    expect(copy.className).not.toMatch(/(?:^|\s)w-6(?:\s|$)/)

    await act(async () => {
      copy.click()
    })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      'Privacy page is missing\n\nFix: Add a /privacy page and link it from the footer.',
    )
    expect(copy.textContent).toBe('Copied')
  })

  it('has one prompt for all its findings, and only that one when there is a single finding', async () => {
    await render()
    await act(async () => button('Copy one prompt for all')!.click())
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(checkFixPrompt(CHECK))
    await render({ check: { ...CHECK, ruleId: 'other', findings: CHECK.findings.slice(0, 1) } })
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Copy fix prompt'])
  })

  it('folds a long list after twenty', async () => {
    await render({ check: { ...CHECK, findings: Array.from({ length: 25 }, (_, i) => ({ ...CHECK.findings[1]!, id: `n${i}`, message: `Finding ${i}` })) } })
    expect(host.querySelectorAll('[data-testid="radar-findings"] li')).toHaveLength(20)
    await act(async () => button('Show 5 more')!.click())
    expect(host.querySelectorAll('[data-testid="radar-findings"] li')).toHaveLength(25)
  })
})

describe('dependency holes', () => {
  const hole = (name: string, o: Partial<HoleRow> = {}): HoleRow => ({ key: name, name, installed: '1.0.0', target: '1.1.0', holes: 1, severity: 'high', exploited: false, dev: false, direct: true, reportId: null, where: [], ...o })
  it('are a table with one prompt for all, and say how many ship to users', async () => {
    await render({ check: { ...CHECK, ruleId: 'known_vulnerable_dependency', reason: '2 upgrades to make.' }, holes: [hole('next', { reportId: 'r1' }), hole('esbuild', { dev: true })] })
    expect(host.textContent).toContain('2 upgrades to make. 1 ships to your users, 1 is development-only.')
    expect(host.querySelectorAll('[data-testid="dependency-hole-row"]')).toHaveLength(2)
    expect(host.querySelector('a[href="/reports/r1"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="copy-fix-all-holes"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="radar-findings"]')).toBeNull()
  })
})

describe('a check with nothing to fix', () => {
  it('that could not finish says so, offers another run, and keeps the error behind Details', async () => {
    await render({ check: { ...CHECK, state: 'error', reason: 'whois: connect ETIMEDOUT', findings: [] } })
    expect(host.textContent).toContain('Could not finish')
    expect(host.querySelector('details')!.textContent).toContain('ETIMEDOUT')
    await act(async () => button('Run again')!.click())
    expect(onRun).toHaveBeenCalledTimes(1)
    await render({ check: { ...CHECK, state: 'error', findings: [] }, locked: 'Viewers have read-only access.' })
    expect(button('Run again')).toBeUndefined()
    expect(host.textContent).toContain('Viewers have read-only access.')
  })

  it('that never ran reads Not checked, never OK', async () => {
    await render({ check: { ...CHECK, state: 'unknown', reason: 'Connect Supabase to check this.', findings: [], checkedAt: null } })
    expect(host.querySelector('[data-status]')!.getAttribute('data-status')).toBe('idle')
    expect(host.textContent).toContain('Not checked')
    expect(host.textContent).not.toContain('OK')
  })
})
