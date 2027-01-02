/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/toast.dedupe.test.tsx
 * PURPOSE: The same toast on screen shows once. A link that switched teams fired
 *          "Switched to team …" five times in a row, and five identical toasts stacked
 *          (2026-12-06). A repeat restarts the one on screen; a different toast still shows.
 */

import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider, useToast } from './toast'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

function Fire({ run }: { run: (t: ReturnType<typeof useToast>) => void }) {
  const toast = useToast()
  useEffect(() => run(toast), [run, toast])
  return null
}

const shown = () => Array.from(document.body.querySelectorAll('[role="status"], [role="alert"]')).map((n) => n.textContent ?? '')

describe('toast dedupe', () => {
  it('five identical toasts in a row show one; a different one still shows', async () => {
    const run = (t: ReturnType<typeof useToast>) => {
      for (let i = 0; i < 5; i++) t.info('Switched to team Acme', 'The app in this link belongs to that team.')
      t.info('Switched to team Acme', 'Another reason.')
    }
    await act(async () => root.render(createElement(ToastProvider, null, createElement(Fire, { run }))))
    const texts = shown()
    expect(texts.filter((x) => x.includes('The app in this link belongs to that team.'))).toHaveLength(1)
    expect(texts.filter((x) => x.includes('Another reason.'))).toHaveLength(1)
  })

  it('after the first one leaves, the same toast can show again', async () => {
    let fire: (() => void) | null = null
    const run = (t: ReturnType<typeof useToast>) => {
      fire = () => t.success('Saved')
      fire()
    }
    await act(async () => root.render(createElement(ToastProvider, null, createElement(Fire, { run }))))
    expect(shown().filter((x) => x.includes('Saved'))).toHaveLength(1)
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(shown().filter((x) => x.includes('Saved'))).toHaveLength(0)
    await act(async () => fire!())
    expect(shown().filter((x) => x.includes('Saved'))).toHaveLength(1)
  })
})

describe('on a phone', () => {
  const width = window.matchMedia
  beforeEach(() => { window.matchMedia = ((media: string) => ({ matches: media.includes('639.98'), media, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never })
  afterEach(() => { window.matchMedia = width })

  it('shows one at a time, loses none, and gives each its whole time', async () => {
    const run = (t: ReturnType<typeof useToast>) => {
      t.error('The reporter was not told')
      t.success('Closed')
    }
    await act(async () => root.render(createElement(ToastProvider, null, createElement(Fire, { run }))))
    expect(shown()).toEqual([expect.stringContaining('The reporter was not told')])
    await act(async () => { vi.advanceTimersByTime(6_200) })
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(shown()).toEqual([expect.stringContaining('Closed')])
    await act(async () => { vi.advanceTimersByTime(3_000) })
    expect(shown()).toHaveLength(1)
    await act(async () => { vi.advanceTimersByTime(1_000) })
    expect(shown()).toHaveLength(0)
  })

  it('an answer to a press does not wait behind a piece of news', async () => {
    const run = (t: ReturnType<typeof useToast>) => {
      t.info('Switched to team Acme')
      t.error('The job was not started again')
    }
    await act(async () => root.render(createElement(ToastProvider, null, createElement(Fire, { run }))))
    await act(async () => { vi.advanceTimersByTime(400) })
    expect(shown()).toEqual([expect.stringContaining('The job was not started again')])
  })

  // 2027-01-01: "Not saved" lay over Cancel and Reset while the dialog stayed open for another try.
  it.each([[600, 176], [40, 672]])('stands above an open sheet that starts at %i, or at the top when there is no room', async (top, bottom) => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(768)
    const sheet = document.createElement('div')
    sheet.setAttribute('data-sheet', '')
    sheet.getBoundingClientRect = () => ({ top, bottom: 768, height: 768 - top }) as DOMRect
    document.body.appendChild(sheet)
    const run = (t: ReturnType<typeof useToast>) => { t.error('Not saved') }
    await act(async () => root.render(createElement(ToastProvider, null, createElement(Fire, { run }))))
    expect(document.querySelector<HTMLElement>('[aria-label="Notifications"]')!.style.bottom).toBe(`${bottom}px`)
    sheet.remove()
    vi.restoreAllMocks()
  })
})

it('the same words again: the button belongs to the latest change', async () => {
  const undone: number[] = []
  const run = (t: ReturnType<typeof useToast>) => {
    for (const n of [1, 2]) t.success('Dismissed 1 bug', undefined, { label: 'Undo', onClick: () => undone.push(n) })
  }
  await act(async () => root.render(createElement(ToastProvider, null, createElement(Fire, { run }))))
  await act(async () => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Undo'))!.click())
  expect(undone).toEqual([2])
})
