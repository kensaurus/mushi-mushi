/**
 * FILE: work-sandbox-telemetry.test.ts
 * PURPOSE: The heartbeat's `status.sandbox` (ADR 0087, _shared/work-telemetry.ts):
 *          where a machine's coding agents run is kept as one closed word and
 *          one cleaned line, so the console can say it in plain words; an
 *          unknown word or an older worker's heartbeat keeps nothing.
 */

import { describe, expect, it } from 'vitest'
import { cleanHostTelemetry, cleanSandbox } from '../../supabase/functions/_shared/work-telemetry.ts'

describe('status.sandbox', () => {
  it('keeps the three states and a cleaned line', () => {
    expect(cleanSandbox({ state: 'bwrap', detail: 'bubblewrap sandbox: network only to 22 allowed hosts' })).toEqual({ state: 'bwrap', detail: 'bubblewrap sandbox: network only to 22 allowed hosts' })
    expect(cleanSandbox({ state: 'off', detail: '' })).toEqual({ state: 'off', detail: '' })
    expect(cleanSandbox({ state: 'none', detail: 'bubblewrap (bwrap) is not installed' })?.state).toBe('none')
  })

  it('drops an unknown word, a malformed value, and anything secret in the line', () => {
    expect(cleanSandbox({ state: 'docker' })).toBeNull()
    expect(cleanSandbox('bwrap')).toBeNull()
    expect(cleanSandbox(null)).toBeNull()
    const kept = cleanSandbox({ state: 'none', detail: 'failed at /home/alice/.cache/mushi/sandbox/rt-1 for alice@example.com\u0007' })
    expect(kept?.detail).not.toMatch(/alice@example\.com|\/home\/alice|\u0007/)
  })

  it("keeps the run folders' size and cap, bounded, only with a size", () => {
    expect(cleanSandbox({ state: 'bwrap', detail: '', diskGb: 3.44, diskCapGb: 10 })).toEqual({ state: 'bwrap', detail: '', diskGb: 3.4, diskCapGb: 10 })
    expect(cleanSandbox({ state: 'bwrap', detail: '', diskGb: -1, diskCapGb: 10 })).toEqual({ state: 'bwrap', detail: '' })
    expect(cleanSandbox({ state: 'bwrap', detail: '', diskGb: '3', diskCapGb: 10 })).toEqual({ state: 'bwrap', detail: '' })
    expect(cleanSandbox({ state: 'bwrap', detail: '', diskGb: Number.POSITIVE_INFINITY })).toEqual({ state: 'bwrap', detail: '' })
    expect(cleanSandbox({ state: 'bwrap', detail: '', diskGb: 2 })).toEqual({ state: 'bwrap', detail: '', diskGb: 2 })
    expect(cleanHostTelemetry({ sandbox: { state: 'bwrap', detail: '', diskGb: 1.5, diskCapGb: 10 } }).sandbox).toEqual({ state: 'bwrap', detail: '', diskGb: 1.5, diskCapGb: 10 })
  })

  it('reaches the stored host status, and an older worker sends none', () => {
    expect(cleanHostTelemetry({ sandbox: { state: 'off', detail: 'set in worker.json' } }).sandbox).toEqual({ state: 'off', detail: 'set in worker.json' })
    expect('sandbox' in cleanHostTelemetry({ slots: [] })).toBe(false)
  })
})
