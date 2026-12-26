/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/integrations/SentrySettingsByRole.test.tsx
 * PURPOSE: On the Sentry card an owner or admin gets the switches and fields; a member or viewer reads
 *          what is saved in words and meets no control.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SentryPolicyResponse } from '../../lib/sentryPolicy'

const page = vi.hoisted(() => ({ data: null as unknown, error: null, loading: false, reload: () => {} }))
vi.mock('../../lib/usePageData', () => ({ usePageData: () => page }))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))

import { SentryAutoImportToggle } from './SentryAutoImportToggle'
import { SentryIntakePanel } from './SentryIntakePanel'

const saved: SentryPolicyResponse = {
  policy: {
    verdictComments: true, archiveNotActionable: false, assignee: null, webVitalsAsSignals: true,
    titlePatterns: ['Gateway Timeout'], minLevel: 'error', minEvents: 5, minUsers: null, environments: [],
  },
  filtered: [], filteredTotal: 0, days: 30,
}

let root: Root
let box: HTMLDivElement
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  page.data = saved
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})

const show = (canManage: boolean, on: boolean) =>
  act(async () =>
    root.render(
      createElement(MemoryRouter, null,
        createElement(SentryAutoImportToggle, { key: String(on), enabled: on, lastRunAt: null, canManage }),
        createElement(SentryIntakePanel, { canManage, autoImportOn: on }),
      ),
    ),
  )
const rows = () => Object.fromEntries([...box.querySelectorAll('dt')].map((t) => [t.textContent, t.nextElementSibling?.textContent]))
const controls = () => box.querySelectorAll('input, select, textarea, [role="switch"], [role="checkbox"]').length

it('someone who may not change the Sentry settings reads what is saved', async () => {
  await show(false, true)
  expect(controls()).toBe(0)
  expect(rows()).toEqual({
    'Import new Sentry issues automatically': 'On',
    'File slow-page web vitals (Poor INP, LCP, CLS) as signals': 'On',
    'Also file as signals: titles containing': 'Gateway Timeout',
    'Lowest level to file': 'error',
    'Events before it is a bug': '5',
    'Users before it is a bug': 'No minimum',
    'Only these environments': 'Every environment',
    'Say why on the Sentry issue, with a link to the report': 'On',
    'Archive it in Sentry when nothing in the code explains it': 'Off',
    'Assign issues that need a person to': 'Nobody',
  })
  expect(box.querySelector('[data-testid="sentry-minimum-hint"]')).not.toBeNull()
})

it('while the import is off, it says how issues arrive and does not ask them to turn it on', async () => {
  await show(false, false)
  expect(rows()['Import new Sentry issues automatically']).toBe('Off')
  expect(box.textContent).toContain('New issues arrive only through a Sentry alert webhook or an import someone starts.')
  expect(box.textContent).not.toContain('Turn on')
})

it('an owner or admin gets the controls and Save', async () => {
  await show(true, false)
  expect(controls()).toBe(10)
  expect(box.querySelectorAll('dt').length).toBe(0)
  expect(box.textContent).toContain('Save Sentry intake')
  expect(box.textContent).toContain('Turn on to check every 15 minutes')
})
