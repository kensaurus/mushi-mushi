/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/lib/stopFix.test.tsx
 * PURPOSE: "Stop this fix" on the bug page keeps a pending dispatch when the
 *          server has nothing to stop yet, reloads after a partial stop, and
 *          warns when the vendor run is still going.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetch = vi.hoisted(() => vi.fn())
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() }))
vi.mock('./supabase', () => ({ apiFetch }))
vi.mock('./toast', () => ({ useToast: () => toast }))

import { useStopFix } from './stopFix'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let stop: ((reportId: string) => Promise<boolean>) | null = null
function Probe() {
  stop = useStopFix(onStopped).stop
  return null
}

const onStopped = vi.fn()
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  onStopped.mockClear()
  toast.success.mockClear()
  toast.error.mockClear()
  toast.warn.mockClear()
  apiFetch.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function press() {
  await act(async () => {
    root.render(createElement(Probe))
  })
  await act(async () => {
    await stop!('report-1')
  })
}

describe('useStopFix', () => {
  it('keeps a pending dispatch when the server has no run yet', async () => {
    apiFetch.mockResolvedValue({ ok: false, error: { code: 'NOTHING_RUNNING', message: 'No fix is running on this bug now. It may have just finished.' } })
    await press()
    expect(onStopped).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Could not stop the fix', 'No fix is running on this bug now. It may have just finished.')
  })

  it('does not clear a pending dispatch when the job is still running and nothing changed', async () => {
    apiFetch.mockResolvedValue({ ok: false, error: { code: 'STILL_RUNNING', message: 'The fix is still running. It kept going while it was being stopped.' } })
    await press()
    expect(onStopped).not.toHaveBeenCalled()
  })

  it('reloads after a partial stop and keeps what stopped out of the error title', async () => {
    apiFetch.mockResolvedValue({
      ok: false,
      error: { code: 'STOP_FAILED', message: 'Could not update the fix after the stop.' },
      data: { partial: true, message: 'Stopped the fix that was running on app-lane; the machine ends it within a minute.', attempts: 0 },
    })
    await press()
    expect(toast.error).toHaveBeenCalledWith(
      'Could not update the fix after the stop.',
      'Stopped the fix that was running on app-lane; the machine ends it within a minute.',
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(onStopped).toHaveBeenCalledTimes(1)
  })

  it('warns when the vendor run is still going, and does not say the fix stopped', async () => {
    apiFetch.mockResolvedValue({
      ok: true,
      data: {
        attempts: 0,
        message: 'A cloud agent may still finish its run, because its service has no stop. Close any PR it opens.',
        stopped: { runningCloud: 1 },
      },
    })
    await press()
    expect(toast.warn).toHaveBeenCalledWith(
      'A cloud agent may still finish',
      'A cloud agent may still finish its run, because its service has no stop. Close any PR it opens.',
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(onStopped).toHaveBeenCalledTimes(1)
  })
})
