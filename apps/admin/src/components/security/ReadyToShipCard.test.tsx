/**
 * @vitest-environment jsdom
 *
 * "Ready to ship?" (ADR 0107): the card leads with the one next step, keeps
 * the checks that ran one per row, groups two or more checks that did not run
 * into one line (each still with its reason and where to go), and shows a CLI
 * command in <code>.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReadyToShipCard } from './ReadyToShipCard'
import type { ShipRow, ShipVerdict } from '../../lib/readyToShip'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const row = (over: Partial<ShipRow> & Pick<ShipRow, 'id' | 'state'>): ShipRow => ({ label: over.id, detail: `${over.id} detail.`, href: '/security', ...over })
// The verdict's next step comes from lib/readyToShip.ts (tested there); here, the most urgent row of each case.
const verdict = (rows: ShipRow[], next: ShipRow | null = rows.find((r) => r.state !== 'ok') ?? null): ShipVerdict => ({ state: 'not_proven', tone: 'info', headline: 'Not proven ready.', rows, next })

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
const render = async (v: ShipVerdict) => {
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(ReadyToShipCard, { verdict: v }))))
}

describe('ReadyToShipCard', () => {
  it('groups the checks that did not run into one line and leads with the next step', async () => {
    const rows = [
      row({ id: 'supabase', label: 'Supabase data', state: 'partial', detail: 'Nothing found in the checks that ran; 1 check did not run.' }),
      row({ id: 'ai_scan', label: 'AI and agents', state: 'to_fix', detail: 'Nothing high; 1 smaller finding to fix.' }),
      row({ id: 'probes', label: 'Endpoint probes', state: 'not_checked', detail: 'Your model endpoint is not set up for probes.', href: '/security#endpoint-probes' }),
      row({ id: 'proof', label: 'Security proof in CI', state: 'not_checked', detail: 'No security proof yet.', href: '/releases' }),
      row({ id: 'quality', label: 'Quality gate on AI fixes', state: 'not_checked', detail: 'The quality gate is not on this server yet.', href: '/fixes' }),
    ]
    await render(verdict(rows, rows[1]))
    // One next step: the most urgent row that is not OK (to fix beats partly checked and not checked).
    expect(host.querySelector('[data-testid="ready-next"]')!.textContent).toBe('Next: AI and agents: Nothing high; 1 smaller finding to fix. ')
    const badges = [...host.querySelectorAll('[data-testid="ready-to-ship-rows"] > li')].map((li) => li.textContent ?? '')
    expect(badges).toHaveLength(3)
    expect(badges[0]).toContain('Partly checked')
    expect(host.querySelector('[data-testid="ready-not-checked"]')!.textContent).toContain('3 checks did not run: Endpoint probes, Security proof in CI, Quality gate on AI fixes.')
    // Each still says what it needs, with where to go.
    expect(host.querySelector('[data-testid="ready-row-proof"]')!.textContent).toContain('No security proof yet.')
    expect(host.querySelector('[data-testid="ready-row-proof"] a')!.getAttribute('href')).toBe('/releases')
  })

  it('a check running now is its own Running row, never in the did-not-run line', async () => {
    await render(verdict([
      row({ id: 'supabase', label: 'Supabase data', state: 'not_checked', running: true, detail: 'Running now. The result appears here when it finishes.' }),
      row({ id: 'probes', label: 'Endpoint probes', state: 'not_checked' }),
      row({ id: 'proof', label: 'Security proof in CI', state: 'not_checked' }),
    ]))
    expect(host.querySelector('[data-testid="ready-row-supabase"]')!.textContent).toContain('RunningSupabase data:Running now.')
    expect(host.querySelector('[data-testid="ready-not-checked"]')!.textContent).toContain('2 checks did not run: Endpoint probes, Security proof in CI.')
  })

  it('one check that did not run stays a row', async () => {
    await render(verdict([row({ id: 'supabase', state: 'ok' }), row({ id: 'proof', state: 'not_checked' })]))
    expect(host.querySelector('[data-testid="ready-not-checked"]')).toBeNull()
    expect(host.querySelector('[data-testid="ready-row-proof"]')!.textContent).toContain('Not checked')
  })

  it('a command in a row is code', async () => {
    await render(verdict([row({ id: 'ai_scan', state: 'partial', detail: 'Nothing found in the part it read. The last scan read part of your repo. Run npx mushi-mushi security scan --push in CI to read all of it.' })]))
    const codes = [...host.querySelectorAll('[data-testid="ready-row-ai_scan"] code')].map((c) => c.textContent)
    expect(codes).toEqual(['npx mushi-mushi security scan --push'])
  })

  it('no Next line when every check is OK', async () => {
    await render(verdict([row({ id: 'supabase', state: 'ok' })], null))
    expect(host.querySelector('[data-testid="ready-next"]')).toBeNull()
  })
})
