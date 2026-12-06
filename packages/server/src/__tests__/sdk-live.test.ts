/**
 * "Is it live?" verdict (_shared/sdk-live.ts). On 2026-12-06 none of the 7
 * outside projects had ever been seen on a deployed site, and the console did
 * not say so. The verdict must never call a dev machine or a server "live",
 * and a live sighting wins over any later localhost check-in.
 */
import { describe, expect, it } from 'vitest'
import { sdkLiveVerdict, type SdkOriginRow } from '../../supabase/functions/_shared/sdk-live.ts'

const row = (origin_kind: string, last_seen_at: string, origin_sample: string | null = null): SdkOriginRow => ({
  origin_kind,
  origin_sample,
  last_seen_at,
})

describe('sdkLiveVerdict', () => {
  it('is not_seen with no check-in', () => {
    expect(sdkLiveVerdict([])).toEqual({ state: 'not_seen' })
  })

  it('never calls a dev machine live', () => {
    expect(sdkLiveVerdict([row('localhost', '2026-12-06T10:00:00Z', 'http://localhost:5173')])).toEqual({
      state: 'local_only',
      sample: 'http://localhost:5173',
      seenAt: '2026-12-06T10:00:00Z',
    })
  })

  it('never calls a server or an unknown client live', () => {
    expect(sdkLiveVerdict([row('server', '2026-12-06T09:00:00Z'), row('unknown', '2026-12-06T10:00:00Z')])).toEqual({
      state: 'server_only',
      seenAt: '2026-12-06T10:00:00Z',
    })
  })

  it('a live site or a store app wins, even when localhost checked in later', () => {
    const v = sdkLiveVerdict([
      row('localhost', '2026-12-06T12:00:00Z', 'http://localhost:3000'),
      row('live_web', '2026-12-05T08:00:00Z', 'https://shop.example'),
      row('native', '2026-12-06T07:00:00Z', 'capacitor://localhost'),
    ])
    expect(v).toEqual({ state: 'live', sample: 'capacitor://localhost', seenAt: '2026-12-06T07:00:00Z' })
  })

  it('ignores rows with an unreadable time', () => {
    expect(sdkLiveVerdict([row('live_web', 'not a date', 'https://x.example')])).toEqual({ state: 'not_seen' })
  })
})
