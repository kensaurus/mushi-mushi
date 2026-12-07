/**
 * FILE: rollout.test.ts
 * PURPOSE: ADR 0122 release rings. A flag reaches ring 0 (apps whose owner
 *          chose "Get Mushi changes first") before everyone, and every read
 *          failure falls back to today's behaviour.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { flagOn, parseRing, releaseFlagOn, releaseFlagStage, resetRolloutCache } from '../../supabase/functions/_shared/rollout.ts'
import { RELEASE_FLAGS } from '../../supabase/functions/_shared/rollout-flags.ts'

const P = '11111111-1111-4111-8111-111111111111'

/** A minimal client: release_flags rows, one project_settings row, and optional read errors. */
function db(opts: { overrides?: Array<{ name: string; stage: string }>; ring?: unknown; flagsError?: boolean; ringError?: boolean }) {
  return {
    from(table: string) {
      if (table === 'release_flags') {
        return { select: async () => (opts.flagsError ? { data: null, error: { message: 'down' } } : { data: opts.overrides ?? [], error: null }) }
      }
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => (opts.ringError ? { data: null, error: { message: 'down' } } : { data: { release_ring: opts.ring }, error: null }),
      }
      return q
    },
  } as never
}

describe('flagOn', () => {
  it('ring0 reaches only ring 0; everyone reaches all; off and unknown reach nobody', () => {
    expect(flagOn('ring0', 0)).toBe(true)
    expect(flagOn('ring0', 1)).toBe(false)
    expect(flagOn('ring0', null)).toBe(false)
    expect(flagOn('everyone', 1)).toBe(true)
    expect(flagOn('everyone', null)).toBe(true)
    expect(flagOn('off', 0)).toBe(false)
    expect(flagOn(null, 0)).toBe(false)
  })

  it('reads only 0 or 1 as a ring', () => {
    expect(parseRing(0)).toBe(0)
    expect(parseRing(1)).toBe(1)
    expect(parseRing('0')).toBeNull()
    expect(parseRing(null)).toBeNull()
  })
})

describe('releaseFlagOn', () => {
  beforeEach(() => resetRolloutCache())
  // A plain ring 0 flag: an ownerOnly one also needs an operator-owned app (rollout-owner-only.test.ts).
  const ring0Flag = RELEASE_FLAGS.find((f) => f.stage === 'ring0' && !f.ownerOnly)!.name

  it('is on for a ring 0 app and off for everyone else', async () => {
    expect(await releaseFlagOn(db({ ring: 0 }), P, ring0Flag)).toBe(true)
    resetRolloutCache()
    expect(await releaseFlagOn(db({ ring: 1 }), P, ring0Flag)).toBe(false)
  })

  it('the operator override wins over the stage in code', async () => {
    expect(await releaseFlagOn(db({ ring: 0, overrides: [{ name: ring0Flag, stage: 'off' }] }), P, ring0Flag)).toBe(false)
    resetRolloutCache()
    expect(await releaseFlagOn(db({ ring: 1, overrides: [{ name: ring0Flag, stage: 'everyone' }] }), P, ring0Flag)).toBe(true)
  })

  it('fails toward today: an unknown flag, an unread ring or an unread override is off for ring 0', async () => {
    expect(await releaseFlagOn(db({ ring: 0 }), P, 'no_such_flag')).toBe(false)
    resetRolloutCache()
    expect(await releaseFlagOn(db({ ringError: true }), P, ring0Flag)).toBe(false)
    resetRolloutCache()
    expect(await releaseFlagOn(db({ ring: 0, flagsError: true }), P, ring0Flag)).toBe(false)
  })

  it('every registered flag is short-lived and names what changes', () => {
    for (const f of RELEASE_FLAGS) {
      expect(f.description.length).toBeGreaterThan(20)
      expect((Date.parse(f.removeBy) - Date.parse(f.added)) / 86_400_000).toBeLessThanOrEqual(30)
    }
  })
})

// ADR 0128: a new account has no app and so no ring; its first-run question reads the stage alone.
describe('releaseFlagStage', () => {
  beforeEach(() => resetRolloutCache())

  it('starting_point ships at ring0, and the operator override wins', async () => {
    expect(RELEASE_FLAGS.find((f) => f.name === 'starting_point')?.stage).toBe('ring0')
    expect(await releaseFlagStage(db({}), 'starting_point')).toBe('ring0')
    resetRolloutCache()
    expect(await releaseFlagStage(db({ overrides: [{ name: 'starting_point', stage: 'everyone' }] }), 'starting_point')).toBe('everyone')
  })

  it('an unknown flag is null; an unread override keeps only everyone', async () => {
    expect(await releaseFlagStage(db({}), 'no_such_flag')).toBeNull()
    resetRolloutCache()
    expect(await releaseFlagStage(db({ flagsError: true }), 'starting_point')).toBeNull()
  })
})
