/**
 * FILE: apps/admin/src/components/portfolio/RadarPanel.test.tsx
 * PURPOSE: Each risk-check finding's "Copy fix prompt" is a labeled button
 *          with a desktop and phone hit target (ADR 0078), not an icon-only
 *          24px control (report 17fad45c).
 *
 * OVERVIEW:
 * - Renders one failing risk check with two findings
 * - Asserts the finding that has a fix shows visible "Copy fix prompt" text
 * - Asserts the button uses Btn's 28px / 40px sizes and copies that finding
 *
 * DEPENDENCIES:
 * - RadarPanel, react-dom/client, MemoryRouter, vitest
 *
 * USAGE:
 * - vitest run src/components/portfolio/RadarPanel.test.tsx
 *
 * NOTES:
 * - A finding with no fix has no copy control.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RadarView } from '../../lib/radarTypes'
import { RadarPanel } from './RadarPanel'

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

describe('RadarPanel finding copy control', () => {
  it('shows a labeled Copy fix prompt beside a finding, sized for a finger, and copies that finding', async () => {
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(RadarPanel, {
            radar: { data: RADAR, loading: false, error: null, reload: () => undefined, path: '/v1/admin/projects/p1/radar' },
            holes: [],
            run: () => undefined,
            running: false,
            notice: null,
          }),
        ),
      )
    })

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
})
