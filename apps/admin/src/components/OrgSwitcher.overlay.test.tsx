/**
 * @vitest-environment jsdom
 *
 * The team switcher keeps the overlay rules (lib/overlayRules.ts, owner 2026-12-06): one plain
 * surface with no scroll inside it, role and plan as ordinary muted words (they were mono, like a
 * code), and Esc gives focus back to the chip.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ORG_A = '450e6ba8-cf2b-4841-bb38-08141e1ebe77'
const ORG_B = '542b34e0-019e-41fe-b900-7b637717bb86'

vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({
    data: {
      organizations: [
        { id: ORG_A, slug: 'personal', name: 'Personal workspace', plan_id: 'free_cloud', role: 'owner' },
        { id: ORG_B, slug: 'studio', name: 'Studio team', plan_id: 'pro', role: 'member' },
      ],
    },
    loading: false,
    error: null,
    reload: () => {},
  }),
}))
vi.mock('../lib/useCreateOrganization', () => ({ useCreateOrganization: () => ({ create: vi.fn(), creating: false }) }))
vi.mock('../lib/env', async (orig) => ({ ...(await orig<Record<string, unknown>>()), checkEnv: () => ({ mode: 'cloud' }) }))

import { OrgSwitcher } from './OrgSwitcher'
import { overlayProblems } from '../lib/overlayRules'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  window.localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function open() {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [`/?org=${ORG_A}`] }, createElement(OrgSwitcher)))
  })
  const chip = host.querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement
  await act(async () => chip.click())
  return { chip, panel: host.querySelector('[data-testid="org-switcher-panel"]') as HTMLElement }
}

describe('team switcher overlay', () => {
  it('keeps the overlay rules: one surface, no scroll inside, no mono', async () => {
    const { panel } = await open()
    expect(panel).not.toBeNull()
    expect(overlayProblems(panel)).toEqual([])
  })

  it('says role and plan as words', async () => {
    const { panel } = await open()
    expect([...panel.querySelectorAll('[data-testid="org-switcher-meta"]')].map((m) => m.textContent)).toEqual([
      'Owner · Free',
      'Member · Studio',
    ])
  })

  it('closes on Esc and gives focus back to the chip', async () => {
    const { chip } = await open()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('[data-testid="org-switcher-panel"]')).toBeNull()
    expect(document.activeElement).toBe(chip)
  })
})
