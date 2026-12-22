/**
 * @vitest-environment jsdom
 *
 * mushi-report 536186a4: a short report link said "We can't find that report" for any failed read,
 * a dropped connection or a server error included, with no way to try again.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('../lib/track', () => ({ trackSelf: vi.fn() }))
vi.mock('../lib/supabase', () => ({ apiFetch }))
vi.mock('../lib/dispatchFix', () => ({ useDispatchFix: () => ({ state: {}, dispatch: vi.fn() }) }))
vi.mock('../lib/usePlatformIntegrations', () => ({ usePlatformIntegrations: () => ({ traceUrl: () => null }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => null }))
vi.mock('../components/SdkUpgradeCTA', () => ({ SdkUpgradeCTA: () => null }))
vi.mock('../components/report-detail/ReporterViewPanel', () => ({ ReporterViewPanel: () => null }))
vi.mock('../components/report-detail/DiagnosisFixHero', () => ({ DiagnosisFixHero: () => null }))

import { ShortIdRedirect } from './ReportDetailPage'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  apiFetch.mockReset()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const open = () => act(async () => root.render(createElement(MemoryRouter, null, createElement(ShortIdRedirect, { shortId: '4fd50db7' }))))

it('a failed read offers Retry, and the retry reads again', async () => {
  apiFetch.mockResolvedValue({ ok: false, error: { code: 'NETWORK_ERROR', message: 'Failed to fetch' } })
  await open()
  expect(host.textContent).not.toContain("We can't find")
  const retry = [...host.querySelectorAll('button')].find((b) => /retry|try again/i.test(b.textContent ?? ''))!
  await act(async () => retry.click())
  expect(apiFetch).toHaveBeenCalledTimes(2)
})

it('says the report is not there only when the server says so', async () => {
  apiFetch.mockResolvedValue({ ok: false, error: { code: 'NOT_FOUND', message: 'No report starts with that id.' } })
  await open()
  expect(host.textContent).toContain("We can't find")
})
