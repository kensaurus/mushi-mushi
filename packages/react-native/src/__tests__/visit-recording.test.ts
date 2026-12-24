/**
 * FILE: packages/react-native/src/__tests__/visit-recording.test.ts
 * PURPOSE: `trackSessions: 'on-demand'` on React Native: which device records,
 *          and that the session tracker sends nothing without a yes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MushiApiClient, MushiRuntimeSdkConfig, MushiSessionEventPayload } from '@mushi-mushi/core'
import { createRecordingCheck, windowRecords } from '../analytics/visit-recording'
import { createRNSessionTracker, RESUME_WINDOW_MS } from '../analytics/session-tracker'

const NOW = Date.parse('2026-12-24T10:00:00Z')
const open = (sampleRate = 1) => ({ recordUntil: '2026-12-24T12:00:00Z', sampleRate })

describe('windowRecords', () => {
  it('needs an open window and a device in its sample', () => {
    expect(windowRecords(open(0.5), 0.49, NOW)).toBe(true)
    expect(windowRecords(open(0.5), 0.5, NOW)).toBe(false)
    expect(windowRecords(open(0), 0, NOW)).toBe(false)
    expect(windowRecords(undefined, 0, NOW)).toBe(false)
    expect(windowRecords({ recordUntil: '2026-12-24T10:00:00Z', sampleRate: 1 }, 0, NOW)).toBe(false)
    expect(windowRecords({ recordUntil: 'soon', sampleRate: 1 }, 0, NOW)).toBe(false)
    expect(windowRecords({ ...open(), sampleRate: Number.NaN }, 0, NOW)).toBe(false)
  })
})

describe('createRecordingCheck', () => {
  function check(answer: unknown, saved: string | null | 'unreadable' = null, random = 0.3) {
    const getSdkConfig = vi.fn(async () => answer as { ok: boolean; data?: MushiRuntimeSdkConfig })
    const writeDraw = vi.fn(async () => {})
    const may = createRecordingCheck({
      client: () => ({ getSdkConfig }) as unknown as MushiApiClient,
      readDraw: async () => (saved === 'unreadable' ? undefined : saved),
      writeDraw,
      random: () => random,
      now: () => NOW,
    })
    return { may, getSdkConfig, writeDraw }
  }

  it('reads the settings past every cache, and records nothing without them', async () => {
    const ok = check({ ok: true, data: { journeys: open() } })
    expect(await ok.may()).toBe(true)
    expect(ok.getSdkConfig).toHaveBeenCalledWith({ fresh: true })
    expect(await check({ ok: false }).may()).toBe(false)
  })

  it.each([
    ['no window', {}],
    ['the SDK is switched off', { enabled: false, journeys: open() }],
    ['Count visits is off', { countVisits: false, journeys: open() }],
  ])('says no and draws nothing: %s', async (_why, data) => {
    const c = check({ ok: true, data })
    expect(await c.may()).toBe(false)
    expect(c.writeDraw).not.toHaveBeenCalled()
  })

  it('draws once per device and keeps the number', async () => {
    const answer = { ok: true, data: { journeys: open(0.5) } }
    const first = check(answer, null, 0.7)
    expect(await first.may()).toBe(false)
    expect(await first.may()).toBe(false)
    expect(first.writeDraw).toHaveBeenCalledTimes(1)
    expect(first.writeDraw).toHaveBeenCalledWith('0.7')

    const kept = check(answer, '0.7', 0.1)
    expect(await kept.may()).toBe(false)
    expect(kept.writeDraw).not.toHaveBeenCalled()
  })

  it('does not replace a number it can not read now', async () => {
    const c = check({ ok: true, data: { journeys: open(0.5) } }, 'unreadable', 0.1)
    expect(await c.may()).toBe(true)
    expect(c.writeDraw).not.toHaveBeenCalled()
  })
})

describe('the session tracker on demand', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  function start(mayRecord: () => Promise<boolean>, consent: 'granted' | 'denied' = 'granted') {
    const sent: MushiSessionEventPayload[] = []
    let clock = NOW
    const tracker = createRNSessionTracker({
      client: { postSessionEvent: async (p: MushiSessionEventPayload) => void sent.push(p) } as unknown as MushiApiClient,
      getReporterToken: () => 'mushi_anon',
      getRoute: () => 'Home',
      consent: { ready: Promise.resolve(), consentState: () => consent, onConsentChange: () => () => {} },
      sessionId: 'sess_launch',
      mayRecord,
      now: () => clock,
    })
    const settle = () => vi.advanceTimersByTimeAsync(0)
    return {
      tracker,
      settle,
      kinds: () => sent.map((p) => p.kind),
      away: async (ms: number) => {
        tracker.onAppStateChange('background')
        clock += ms
        tracker.onAppStateChange('active')
        await settle()
      },
    }
  }

  it.each([
    ['a no', async () => false],
    ['a failed read', async () => Promise.reject(new Error('offline'))],
  ])('%s sends nothing at all', async (_why, mayRecord) => {
    const t = start(mayRecord)
    await vi.advanceTimersByTimeAsync(180_000)
    t.tracker.pageView('Checkout')
    await t.away(60_000)
    expect(t.kinds()).toEqual([])
  })

  it('a yes records like the default', async () => {
    const t = start(async () => true)
    await t.settle()
    t.tracker.pageView('Checkout')
    await t.away(60_000)
    expect(t.kinds()).toEqual(['session_start', 'page_view', 'session_end', 'session_heartbeat'])
    t.tracker.destroy()
  })

  it('asks again only for a session after half an hour away, and stops when the window has closed', async () => {
    const mayRecord = vi.fn(async () => true)
    const t = start(mayRecord)
    await t.settle()
    await t.away(60_000)
    expect(mayRecord).toHaveBeenCalledTimes(1)

    mayRecord.mockResolvedValue(false)
    await t.away(RESUME_WINDOW_MS)
    expect(mayRecord).toHaveBeenCalledTimes(2)
    const before = t.kinds().length
    await vi.advanceTimersByTimeAsync(180_000)
    t.tracker.pageView('Checkout')
    await t.away(60_000)
    expect(t.kinds()).toHaveLength(before)
    expect(mayRecord).toHaveBeenCalledTimes(2)
  })

  it('an answer that comes while the app is in the background starts the session on return', async () => {
    let answer: (yes: boolean) => void = () => {}
    const t = start(() => new Promise((resolve) => { answer = resolve }))
    await t.settle()
    t.tracker.onAppStateChange('background')
    answer(true)
    await t.settle()
    expect(t.kinds()).toEqual([])
    t.tracker.onAppStateChange('active')
    await t.settle()
    expect(t.kinds()).toEqual(['session_start'])
    t.tracker.destroy()
  })

  it('is not even asked without consent', async () => {
    const mayRecord = vi.fn(async () => true)
    const t = start(mayRecord, 'denied')
    await t.settle()
    expect(mayRecord).not.toHaveBeenCalled()
    expect(t.kinds()).toEqual([])
  })
})
