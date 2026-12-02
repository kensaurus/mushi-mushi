/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/readout/ReadoutPanel.test.tsx
 * PURPOSE: A readout inside its "Developer details" DisclosurePanel draws no
 *          inner box (ADR 0081, 2026-12-02): the panel is the surface, its
 *          rows keep their hairlines. The same rows keep a box outside it.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import type { ReactElement } from 'react'
import { AnomaliesReadout } from '../anomalies/AnomaliesReadout'
import { EMPTY_ANOMALIES_STATS } from '../anomalies/AnomaliesStatsTypes'
import { DetailRows } from '../ui/fields'
import { ContainedBlock } from '../report-detail/ReportSurface'
import { ReadoutPanel } from './ReadoutPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function openPanel(el: ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => root.render(<MemoryRouter>{el}</MemoryRouter>))
  const toggle = host.querySelector('button[aria-expanded="false"]') as HTMLButtonElement
  await act(async () => toggle.click())
  return { host, done: async () => { await act(async () => root.unmount()); host.remove() } }
}

describe('ReadoutPanel', () => {
  it('a real readout (Anomalies) draws no inner box once opened', async () => {
    const { host, done } = await openPanel(
      <AnomaliesReadout stats={{ ...EMPTY_ANOMALIES_STATS, projectId: 'p1' }} fetchedAt={null} />,
    )
    const rows = host.querySelector('[data-detail-rows]')!
    expect(rows).not.toBeNull()
    expect(rows.getAttribute('data-detail-rows')).toBe('flat')
    expect(rows.className).not.toMatch(/\b(rounded-md|border)\b/)
    const endpoints = [...host.querySelectorAll('[data-endpoint-row]')]
    expect(endpoints.length).toBeGreaterThan(0)
    for (const e of endpoints) {
      expect(e.getAttribute('data-endpoint-row')).toBe('flat')
      expect(e.className).not.toMatch(/\b(rounded-md|border)\b/)
    }
    expect(host.textContent).toContain('Anomalies stats API')
    await done()
  })

  it('flattens blocks too, and a tinted one keeps its rule', async () => {
    const { host, done } = await openPanel(
      <ReadoutPanel title="Test readout">
        <DetailRows dense items={[{ label: 'Commit', value: '6400bf7' }]} />
        <ContainedBlock tone="warn">Endpoint mismatch</ContainedBlock>
      </ReadoutPanel>,
    )
    expect(host.querySelector('[data-detail-rows]')!.getAttribute('data-detail-rows')).toBe('flat')
    const block = host.querySelector('[data-contained]')!
    expect(block.getAttribute('data-contained')).toBe('flat')
    expect(block.className).toContain('border-l-2')
    await done()
  })

  it('leaves the same rows boxed outside the panel', async () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => root.render(<DetailRows dense items={[{ label: 'Commit', value: '6400bf7' }]} />))
    expect(host.querySelector('[data-detail-rows]')!.getAttribute('data-detail-rows')).toBe('box')
    await act(async () => root.unmount())
  })
})
