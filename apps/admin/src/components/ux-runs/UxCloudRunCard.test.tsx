/**
 * @vitest-environment jsdom
 *
 * A cloud run that never reached its first screen kept "It shows up here" for ever. After 20 minutes
 * the card says so and points at GitHub; a new run on the page ends it.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetchMutate: async () => ({ ok: true, data: { repo: 'o/web', actions_url: 'https://github.com/o/web/actions' } }) }))
vi.mock('../../lib/usePageData', () => ({ usePageData: () => ({ data: null, loading: false, error: null, reload: () => {} }) }))

import { UxCloudRunCard } from './UxCloudRunCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const onRead = vi.fn()
beforeEach(() => {
  vi.useFakeTimers()
  onRead.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})
const render = (newestRun: string | null) => act(async () => root.render(createElement(UxCloudRunCard, { projectId: 'p1', newestRun, onRead })))
const line = () => host.querySelector('[data-testid="ux-cloud-run"]')!.textContent

it('waits for the first screen, says when none came, and ends when the run is on the page', async () => {
  await render(null)
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Start a cloud run'))!.click())
  expect(line()).toContain('Started on o/web.')
  await act(async () => void vi.advanceTimersByTime(20 * 60_000))
  expect(onRead).toHaveBeenCalled()
  expect(line()).toContain('No screen from o/web after 20 minutes.')
  await render('run-1')
  expect(line()).toContain('The run is on this page now.')
})
