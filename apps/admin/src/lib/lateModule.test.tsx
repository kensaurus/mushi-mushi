// @vitest-environment jsdom
/**
 * FILE: apps/admin/src/lib/lateModule.test.tsx
 * PURPOSE: The plain form first, the real one when it arrives, at once after that, and a failed fetch is asked again.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lateModule, type LateModule } from './lateModule'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let box: HTMLElement
let root: Root
beforeEach(() => {
  box = document.createElement('div')
  root = createRoot(box)
})
afterEach(() => act(() => root.unmount()))

function Words({ from }: { from: LateModule<{ words: string }> }) {
  return <p>{from.use()?.words ?? 'plain'}</p>
}

describe('lateModule', () => {
  it('shows the plain form until the module is there, and has it at once from then on', async () => {
    let arrive!: (m: { words: string }) => void
    const fetchIt = vi.fn(() => new Promise<{ words: string }>((r) => (arrive = r)))
    const late = lateModule(fetchIt)
    act(() => root.render(<Words from={late} />))
    expect(box.textContent).toBe('plain')
    await act(async () => arrive({ words: 'real' }))
    expect(box.textContent).toBe('real')
    act(() => root.render(<Words key="again" from={late} />))
    expect(box.textContent).toBe('real')
    expect(fetchIt).toHaveBeenCalledTimes(1)
  })

  it('keeps the plain form when it cannot be fetched, and asks again the next time', async () => {
    const fetchIt = vi.fn<() => Promise<{ words: string }>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ words: 'real' })
    const late = lateModule(fetchIt)
    await act(async () => root.render(<Words from={late} />))
    expect(box.textContent).toBe('plain')
    await act(async () => root.render(<Words key="again" from={late} />))
    expect(box.textContent).toBe('real')
  })
})
