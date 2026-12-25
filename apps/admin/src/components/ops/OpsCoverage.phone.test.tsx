/**
 * FILE: apps/admin/src/components/ops/OpsCoverage.phone.test.tsx
 * PURPOSE: A team with fifty apps: on a phone Live activity lists ten and says how many there are; the table
 *          of a wide window keeps every row.
 */

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import type { OpsCoverageResponse } from '../../lib/opsTypes'
import { OpsCoverageMatrix } from './OpsCoverage'

const data = (n: number): OpsCoverageResponse => ({
  apps: Array.from({ length: n }, (_, i) => ({ id: `a${i}`, name: `app ${i}`, slug: `app-${i}`, icon_url: null })),
  coverage: [{ project_id: 'a0', category: 'payments', last_at: '2026-12-24T09:00:00Z', count_7d: 3 }],
  today: { payments: {}, releases: 0, openAlerts: 0, since: '' },
  mutes: [],
  slack: { enabled: true },
})

it('lists ten apps on a phone until all are asked for', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const show = (n: number) => act(() => root.render(<OpsCoverageMatrix data={data(n)} now={Date.parse('2026-12-24T10:00:00Z')} />))
  const cards = () => host.querySelectorAll('[data-testid^="ops-coverage-card-"]').length
  const button = () => host.querySelector<HTMLButtonElement>('[data-testid="ops-coverage-stacked"] button')

  show(50)
  expect(cards()).toBe(10)
  expect(host.querySelectorAll('[data-testid="ops-coverage"] tbody tr')).toHaveLength(50)
  expect(button()!.textContent).toContain('Show all 50 apps')
  act(() => button()!.click())
  expect(cards()).toBe(50)
  act(() => button()!.click())
  expect(cards()).toBe(10)

  show(10)
  expect(cards()).toBe(10)
  expect(button()).toBeNull()
  act(() => root.unmount())
})
