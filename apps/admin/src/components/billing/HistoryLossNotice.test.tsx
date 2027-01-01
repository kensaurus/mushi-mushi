/**
 * @vitest-environment jsdom
 */
/** Before a smaller plan deletes reports, the page says how many and offers the download. */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ fetch: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: api.fetch }))
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: null, signOut: vi.fn() }) }))
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))

import { HistoryLossNotice } from './HistoryLossNotice'
import type { HistoryLoss } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  toast.error.mockClear()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const show = (loss: HistoryLoss | null) =>
  act(() => root.render(createElement(HistoryLossNotice, { loss, projectId: 'p1', subject: 'Builder', when: 'the night after the change' })))

it('says how many, when, and that it is final', () => {
  show({ keeps_days: 90, reports: 1234 })
  expect(host.textContent).toContain('Builder keeps reports for 90 days. Up to 1,234 older reports are deleted the night after the change.')
  expect(host.textContent).toContain('cannot be undone')
})

it('still warns when the count is not known, and is silent when nothing goes', () => {
  show({ keeps_days: 90, reports: null })
  expect(host.textContent).toContain('Older reports are deleted')
  show({ keeps_days: 90, reports: 0 })
  expect(host.textContent).toBe('')
  show(null)
  expect(host.textContent).toBe('')
})

it('says so when the download cannot include this team, instead of saving a file without it', async () => {
  api.fetch.mockResolvedValue({ ok: true, data: { account: {}, apps: [{ id: 'another-app', name: 'Mine' }] } })
  show({ keeps_days: 90, reports: 3 })
  await act(async () => host.querySelector('button')!.click())
  expect(toast.error).toHaveBeenCalledWith('Your reports were not downloaded', expect.stringContaining('other members'))
  expect(api.fetch).toHaveBeenCalledTimes(1)
})
