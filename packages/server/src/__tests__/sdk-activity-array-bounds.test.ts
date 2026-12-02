/**
 * FILE: packages/server/src/__tests__/sdk-activity-array-bounds.test.ts
 * PURPOSE: POST /v1/sdk/activity takes an SDK key that ships inside apps and
 *          reads its body without a byte cap. zod 3 keeps one issue per
 *          failing element even after `.max()` fails (GHSA-mrhx-c7xc-m3w5,
 *          no patched 3.x), so `events` must stop at the length check
 *          (`_shared/bounded-array.ts`). Same rule for boundedArray's `min`.
 */

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
// Modules rewards.ts imports read Deno.env at load time.
vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } })

const { activityBatchSchema } = await import('../../supabase/functions/api/routes/rewards.ts')
const { boundedArray } = await import('../../supabase/functions/_shared/bounded-array.ts')
const { z } = await import('zod')

const times = <T>(n: number, v: T): T[] => Array.from({ length: n }, () => v)
const event = { action: 'report_submitted' }

describe('SDK activity batch caps', () => {
  it('accepts 1 to 100 events', () => {
    expect(activityBatchSchema.safeParse({ user_id: 'u1', events: [event] }).success).toBe(true)
    expect(activityBatchSchema.safeParse({ user_id: 'u1', events: times(100, event) }).success).toBe(true)
  })

  it('rejects an empty batch and more than 100 events', () => {
    const empty = activityBatchSchema.safeParse({ user_id: 'u1', events: [] })
    expect(empty.success).toBe(false)
    expect(empty.error?.issues.some((i) => i.path[0] === 'events' && i.code === 'too_small')).toBe(true)
    const big = activityBatchSchema.safeParse({ user_id: 'u1', events: times(101, event) })
    expect(big.success).toBe(false)
    expect(big.error?.issues.some((i) => i.path[0] === 'events' && i.code === 'too_big')).toBe(true)
  })

  it('stops at the cap instead of collecting one issue per bad element', () => {
    const r = activityBatchSchema.safeParse({ user_id: 'u1', events: times(5_000, {}) })
    expect(r.success).toBe(false)
    expect(r.error!.issues.filter((i) => i.path[0] === 'events').length).toBeLessThan(10)
  })

  it('still reports per-element issues inside the cap', () => {
    const r = activityBatchSchema.safeParse({ user_id: 'u1', events: [event, {}] })
    expect(r.success).toBe(false)
    expect(r.error?.issues.some((i) => i.path.join('.') === 'events.1.action')).toBe(true)
  })
})

describe('boundedArray min', () => {
  const s = boundedArray(z.object({ a: z.string() }), 3, { min: 1 })
  it('checks min and max before any element', () => {
    expect(s.safeParse([]).error?.issues[0]?.code).toBe('too_small')
    expect(s.safeParse(times(1_000, {})).error?.issues.length).toBe(1)
    expect(s.safeParse([{ a: 'x' }]).success).toBe(true)
  })
})
