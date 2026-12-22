/**
 * @vitest-environment jsdom
 *
 * Report 7e8b054a: when every picture is saved but the review does not start, the add card offers
 * to start it again. Nothing is sent twice, and Start over first ends the check it discards.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Screens from '../../lib/screens'

const lib = vi.hoisted(() => ({ uploadScreens: vi.fn(), reviewSentFolder: vi.fn(), stopServerReview: vi.fn() }))
vi.mock('../../lib/screens', async (original) => ({ ...(await original<typeof Screens>()), ...lib }))
vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(), apiFetchMutate: vi.fn() }))

import { ScreensAdd } from './ScreensAdd'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RUN = '20261222-090000-ab12'
const prepared = { screens: [{ key: '/a', file: new File(['x'], 'a.png'), facts: {} }], build: {}, duplicates: [], rejected: [] } as never
const onDone = vi.fn()
let host: HTMLDivElement
let root: Root
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
const press = (label: string) => act(async () => button(label)!.click())

beforeEach(async () => {
  vi.clearAllMocks()
  URL.createObjectURL = () => 'blob:x'
  lib.uploadScreens.mockResolvedValue({ runId: RUN, reviewed: null, errors: ['The server could not be reached.'], notStarted: true })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(createElement(ScreensAdd, { projectId: 'p1', appName: 'Shop', initial: prepared, onDone })))
  await press('Review 1 screen with Claude')
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('a review that did not start', () => {
  it('says the pictures are saved and why it did not start, and starts it without sending them again', async () => {
    expect(host.textContent).toContain('Every picture is saved.')
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('The server could not be reached.')
    expect(button('Review 1 screen with Claude')).toBeUndefined()
    expect(onDone).not.toHaveBeenCalled()

    lib.reviewSentFolder.mockResolvedValue({ runId: RUN, reviewed: 1, errors: [] })
    await press('Start the review')
    expect(lib.reviewSentFolder).toHaveBeenCalledWith('p1', RUN, 1, expect.any(Function))
    expect(lib.uploadScreens).toHaveBeenCalledTimes(1)
    expect(lib.stopServerReview).not.toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledWith(RUN)
  })

  it('offers it again after a second failure, and a new upload once pictures turn out to be missing', async () => {
    lib.reviewSentFolder.mockResolvedValueOnce({ runId: RUN, reviewed: null, errors: ['Still down.'], notStarted: true })
    await press('Start the review')
    expect(button('Start the review')).toBeDefined()
    lib.reviewSentFolder.mockRejectedValueOnce(new Error('1 of 1 pictures did not arrive.'))
    await press('Start the review')
    expect(button('Start the review')).toBeUndefined()
    expect(button('Review 1 screen with Claude')).toBeDefined()
  })

  it('Start over ends the check it discards, and stays when it could not', async () => {
    lib.stopServerReview.mockResolvedValueOnce({ ok: false, message: 'Not stopped.' })
    await press('Start over')
    expect(host.textContent).toContain('Not stopped.')
    expect(button('Start the review')).toBeDefined()
    lib.stopServerReview.mockResolvedValueOnce({ ok: true, message: '' })
    await press('Start over')
    expect(lib.stopServerReview).toHaveBeenLastCalledWith('p1', RUN)
    expect(button('Start the review')).toBeUndefined()
    expect(button('Choose a folder')).toBeDefined()
  })
})
