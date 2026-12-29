/**
 * @vitest-environment jsdom
 *
 * "Ready to ship?" (ADR 0107), comprehension pass 2026-12-05: one sentence,
 * then one ruled row per check with one shared status word (OK / Needs you /
 * Not checked / Running), one reason and one link named for where it goes.
 * No "Next:" line repeating a row, no grouped "did not run" line, and the
 * whole card passes the comprehension check (lib/comprehension.ts).
 * r13 (one job per view): the card is the page's navigation, so every row links.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReadyToShipCard, ShipMarks } from './ReadyToShipCard'
import type { ShipRow, ShipVerdict } from '../../lib/readyToShip'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const row = (over: Partial<ShipRow> & Pick<ShipRow, 'id' | 'state'>): ShipRow => ({ label: over.id, detail: `${over.id} detail.`, href: '/security', ...over })
const verdict = (rows: ShipRow[], headline = 'Not proven ready: 1 needs you, 3 not checked, 1 OK.'): ShipVerdict => ({ state: 'not_proven', tone: 'warn', headline, rows, next: rows.find((r) => r.state !== 'ok') ?? null })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const render = async (v: ShipVerdict, details?: Parameters<typeof ReadyToShipCard>[0]['details']) => {
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(ReadyToShipCard, { verdict: v, details }))))
}
const word = (id: string) => host.querySelector(`[data-testid="ready-to-ship-row-${id}"] [data-status-word]`)?.textContent

/** The 2026-12-05 the-wanting-mind card, as the page builds it. */
const liveWalkRows = [
  row({ id: 'supabase', label: 'Supabase data', state: 'partial', findings: 5, detail: '5 smaller findings. 3 checks did not run.' }),
  row({ id: 'ai_scan', label: 'AI and agents', state: 'partial', findings: 0, detail: 'It read only part of your repo: 300 files for model calls in your code; the rest is not checked. In the part it read: nothing found.' }),
  row({ id: 'probes', label: 'Endpoint probes', state: 'not_checked', detail: 'Your model endpoint is not set up for probes.', href: '/security#endpoint-probes' }),
  row({ id: 'proof', label: 'Security proof in CI', state: 'not_checked', detail: 'No scanner sent a result yet. Scans in your own CI count once the security workflow sends them.', href: '/releases' }),
  row({ id: 'quality', label: 'Quality gate on AI fixes', state: 'ok', detail: 'No open AI fix waits on the gate.', href: '/fixes' }),
]

describe('ShipMarks', () => {
  it('is one mark per check in the order of the rows; one that did not run is an empty ring', async () => {
    await act(async () => root.render(createElement(ShipMarks, { verdict: verdict(liveWalkRows) })))
    expect([...host.querySelectorAll('[data-tone]')].map((m) => m.getAttribute('data-tone'))).toEqual(['waiting', 'idle', 'idle', 'idle', 'passed'])
    expect(host.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Checks before you ship: 1 Needs you, 3 Not checked, 1 OK')
  })
})

describe('ReadyToShipCard', () => {
  it('reads: one sentence, one row per check, each said once (the live-walk card)', async () => {
    await render(verdict(liveWalkRows), {
      supabase: <span>5 open findings. None was tested live: Mushi has no public key for this project.</span>,
      ai_scan: <span>Nothing found in the checks that ran.</span>,
    })
    expect(host.querySelector('[data-testid="ready-to-ship-headline"]')!.textContent).toBe('Not proven ready: 1 needs you, 3 not checked, 1 OK.')
    // No "Next:" line and no grouped line: every check is one row.
    expect(host.querySelector('[data-testid="ready-next"]')).toBeNull()
    expect(host.querySelector('[data-testid="ready-not-checked"]')).toBeNull()
    expect(host.querySelectorAll('[data-testid="ready-to-ship-rows"] > li')).toHaveLength(5)
    // One vocabulary: findings that ran in part need you; a partial run with none proves nothing yet.
    expect(['supabase', 'ai_scan', 'probes', 'proof', 'quality'].map(word)).toEqual(['Needs you', 'Not checked', 'Not checked', 'Not checked', 'OK'])
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('is the navigation: every row links, its own checks to their view and the rest to their page (r13)', async () => {
    await render(verdict(liveWalkRows))
    const link = (id: string) => host.querySelector(`[data-testid="ready-to-ship-row-${id}"] a`)
    expect(['supabase', 'ai_scan', 'probes', 'proof', 'quality'].map((id) => link(id)?.getAttribute('href'))).toEqual([
      '/security?view=findings',
      '/security?view=ai',
      '/security?view=probes',
      '/releases',
      '/fixes',
    ])
    expect(link('proof')!.textContent).toBe('Set it up →')
    expect(link('quality')!.textContent).toBe('Open Fixes →')
    expect(host.textContent).not.toContain('Go there')
  })

  it('a check running now says Running, and still links to where it runs; one not connected links to Connect', async () => {
    await render(verdict([
      row({ id: 'supabase', label: 'Supabase data', state: 'not_checked', running: true, detail: 'Running now. The result appears here when it finishes.', href: '/connect' }),
      row({ id: 'proof', label: 'Security proof in CI', state: 'not_checked', href: '/releases' }),
    ]))
    expect(word('supabase')).toBe('Running')
    expect(host.querySelector('[data-testid="ready-to-ship-row-supabase"] a')!.textContent).toBe('Connect Supabase →')
    expect(word('proof')).toBe('Not checked')
  })

  it('a check that blocks is a red Needs you', async () => {
    await render(verdict([row({ id: 'supabase', label: 'Supabase data', state: 'blocks', detail: '2 critical or high findings open.' })], 'Not ready to ship: 1 needs you.'))
    expect(word('supabase')).toBe('Needs you')
    expect(host.querySelector('[data-testid="ready-to-ship-row-supabase"] [data-status-word="blocks"]')).not.toBeNull()
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('a Not checked row says what was not read first, then what the part that ran found (r8/r9 walk #12)', async () => {
    await render(verdict(liveWalkRows), { ai_scan: <span>It read only part of your repo: 300 files for model calls in your code; the rest is not checked. In the part it read: nothing to fix, 4 worth a look.</span> })
    expect(word('ai_scan')).toBe('Not checked')
    const line = host.querySelector('[data-testid="ready-to-ship-row-ai_scan"]')!.textContent!
    expect(line).toContain('It read only part of your repo: 300 files for model calls in your code; the rest is not checked. In the part it read: nothing to fix, 4 worth a look.')
    // Said once, not twice.
    expect(line.split('the rest is not checked').length).toBe(2)
    expect(line).not.toContain('in the checks that ran')
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('a row never says the same sentence twice, and the guard would catch it if it did', async () => {
    await render(verdict([row({ id: 'supabase', label: 'Supabase data', state: 'partial', findings: 2, detail: 'Two open findings were found by the last scan.' })]), {
      supabase: <span>Two open findings were found by the last scan.</span>,
    })
    expect(comprehensionProblems(host)).toEqual([])
    const twice = document.createElement('div')
    twice.innerHTML = `${host.innerHTML}${host.innerHTML}`
    expect(comprehensionProblems(twice)).toContain('repeat: 2x "Two open findings were found by the last scan."')
  })
})

// Text walls round 3 (2026-12-15): two stale rows said "Scan again before you ship." twice.
describe('ReadyToShipCard stale rows', () => {
  it('says the instruction once in the headline and keeps the reason on each row', async () => {
    const stale = 'Last scanned 9 days ago. Scan again before you ship.'
    await render(verdict([
      row({ id: 'supabase', state: 'not_checked', detail: stale, note: stale }),
      row({ id: 'ai_scan', state: 'not_checked', detail: stale, note: stale }),
    ]), { supabase: <span>5 open findings.</span> })
    expect(host.querySelector('[data-testid="ready-to-ship-headline"]')!.textContent).toContain('Scan again before you ship.')
    const rows = [...host.querySelectorAll('[data-testid="ready-to-ship-rows"] > li')].map((li) => li.textContent ?? '')
    expect(rows.every((t) => t.includes('Last scanned 9 days ago.'))).toBe(true)
    expect(rows.some((t) => t.includes('Scan again'))).toBe(false)
  })
})
