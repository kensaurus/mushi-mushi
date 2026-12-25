/**
 * FILE: rollout.test.ts
 * PURPOSE: ADR 0122 release rings. A flag reaches ring 0 (apps whose owner
 *          chose "Get Mushi changes first") before everyone, and every read
 *          failure falls back to today's behaviour.
 *
 *          The lists are made up here, so the rules stay tested when no real
 *          flag is in flight.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/rollout-flags.ts', () => ({
  RELEASE_FLAGS: [
    { name: 'early_flag', description: 'A change some apps get early.', stage: 'ring0', added: '2026-12-01', removeBy: '2026-12-31' },
    { name: 'shipped_flag', description: 'A change every app has already.', stage: 'everyone', added: '2026-12-01', removeBy: '2026-12-31' },
  ],
}))
vi.mock('../../supabase/functions/_shared/operator-flags.ts', () => ({
  OPERATOR_FLAGS: [{ name: 'operator_feature', description: 'It closes things by itself.', why: 'It has not acted live yet.', opensWhen: 'It has acted rightly on real work.' }],
}))

const { flagOn, knownFlag, parseRing, releaseFlagOn, releaseFlagStage, resetRolloutCache, stageWithRow } = await import('../../supabase/functions/_shared/rollout.ts')

const P = '11111111-1111-4111-8111-111111111111'
const EARLY = 'early_flag'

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

  it('is on for a ring 0 app and off for everyone else', async () => {
    expect(await releaseFlagOn(db({ ring: 0 }), P, EARLY)).toBe(true)
    resetRolloutCache()
    expect(await releaseFlagOn(db({ ring: 1 }), P, EARLY)).toBe(false)
  })

  it('the operator override wins over the stage in code', async () => {
    expect(await releaseFlagOn(db({ ring: 0, overrides: [{ name: EARLY, stage: 'off' }] }), P, EARLY)).toBe(false)
    resetRolloutCache()
    expect(await releaseFlagOn(db({ ring: 1, overrides: [{ name: EARLY, stage: 'everyone' }] }), P, EARLY)).toBe(true)
  })

  it('fails toward today: an unknown flag, an unread ring or an unread override is off for ring 0', async () => {
    expect(await releaseFlagOn(db({ ring: 0 }), P, 'no_such_flag')).toBe(false)
    resetRolloutCache()
    expect(await releaseFlagOn(db({ ringError: true }), P, EARLY)).toBe(false)
    resetRolloutCache()
    expect(await releaseFlagOn(db({ ring: 0, flagsError: true }), P, EARLY)).toBe(false)
  })
})

// ADR 0122, amendment 2026-12-24: a feature that stays with the operators.
describe("an operators' feature", () => {
  const f = knownFlag('operator_feature')!

  it('is ring 0 and operator-owned by being on the list, and carries its reason', () => {
    expect(f).toMatchObject({ stage: 'ring0', ownerOnly: true, removeBy: null, operators: { why: 'It has not acted live yet.', opensWhen: 'It has acted rightly on real work.' } })
  })

  it('a row turns it off or back on, and never opens it to everyone', async () => {
    expect(stageWithRow(f, 'off')).toBe('off')
    expect(stageWithRow(f, 'ring0')).toBe('ring0')
    expect(stageWithRow(f, 'everyone')).toBe('ring0')
    expect(stageWithRow(f, undefined)).toBe('ring0')
    resetRolloutCache()
    expect(await releaseFlagOn(db({ ring: 1, overrides: [{ name: 'operator_feature', stage: 'everyone' }] }), P, 'operator_feature')).toBe(false)
  })

  it('an unread row reads as off', async () => {
    resetRolloutCache()
    expect(await releaseFlagStage(db({ flagsError: true }), 'operator_feature')).toBeNull()
  })
})

// ADR 0128: a new account has no app and so no ring; its first-run question reads the stage alone.
describe('releaseFlagStage', () => {
  beforeEach(() => resetRolloutCache())

  it('is the stage in code, and the operator override wins', async () => {
    expect(await releaseFlagStage(db({}), EARLY)).toBe('ring0')
    resetRolloutCache()
    expect(await releaseFlagStage(db({ overrides: [{ name: EARLY, stage: 'everyone' }] }), EARLY)).toBe('everyone')
  })

  it('an unknown flag is null; an unread override keeps only everyone', async () => {
    expect(await releaseFlagStage(db({}), 'no_such_flag')).toBeNull()
    resetRolloutCache()
    expect(await releaseFlagStage(db({ flagsError: true }), EARLY)).toBeNull()
    resetRolloutCache()
    expect(await releaseFlagStage(db({ flagsError: true }), 'shipped_flag')).toBe('everyone')
  })
})
