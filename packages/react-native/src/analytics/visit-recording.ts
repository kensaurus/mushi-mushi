/**
 * FILE: packages/react-native/src/analytics/visit-recording.ts
 * PURPOSE: `trackSessions: 'on-demand'` on React Native, the same rule as the
 *          web SDK's journey-recording.ts: a session is sent only while the
 *          console has a recording window open and this device is in its sample.
 *
 * The settings are read again before each new session, never from a copy: an
 * app stays open for days, and a stopped window must end. Settings that can't
 * be read record nothing.
 */

import type { MushiApiClient, MushiRuntimeSdkConfig } from '@mushi-mushi/core'

/** @internal Exported for tests. Pure: is this device recorded now? `draw` is its own number in [0, 1). */
export function windowRecords(window: MushiRuntimeSdkConfig['journeys'], draw: number, now: number): boolean {
  if (!window) return false
  const until = Date.parse(window.recordUntil)
  if (!Number.isFinite(until) || until <= now) return false
  const rate = Number.isFinite(window.sampleRate) ? Math.min(1, Math.max(0, window.sampleRate)) : 0
  return draw < rate
}

interface RecordingDeps {
  client: () => MushiApiClient | null
  /** The kept draw. Null when there is none yet, undefined when it can't be read. */
  readDraw: () => Promise<string | null | undefined>
  writeDraw: (draw: string) => Promise<void>
  random?: () => number
  now?: () => number
}

/**
 * Asks whether the next session may be sent. The device's draw is made once,
 * at the first open window, and kept, so a device is in or out as a whole.
 */
export function createRecordingCheck(deps: RecordingDeps): () => Promise<boolean> {
  let drawn: number | null = null
  async function deviceDraw(): Promise<number> {
    if (drawn !== null) return drawn
    const saved = await deps.readDraw()
    const kept = saved ? Number(saved) : Number.NaN
    const isKept = kept >= 0 && kept < 1
    drawn = isKept ? kept : (deps.random ?? Math.random)()
    // Undefined: there may be a draw that can't be read now. Don't replace it.
    if (!isKept && saved !== undefined) await deps.writeDraw(String(drawn))
    return drawn
  }
  return async () => {
    const res = await deps.client()?.getSdkConfig({ fresh: true })
    if (!res?.ok || !res.data) return false
    const { enabled, countVisits, journeys } = res.data
    if (enabled === false || countVisits === false || !journeys) return false
    return windowRecords(journeys, await deviceDraw(), (deps.now ?? Date.now)())
  }
}
