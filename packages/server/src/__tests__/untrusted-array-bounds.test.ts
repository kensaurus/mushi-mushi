/**
 * FILE: packages/server/src/__tests__/untrusted-array-bounds.test.ts
 * PURPOSE: Every list or map a request body can carry is length-checked
 *          before its elements. zod 3 keeps one issue per failing element even
 *          after `.max()` fails, and `z.record(...).refine(count)` only counts
 *          after checking every entry (GHSA-mrhx-c7xc-m3w5, no patched 3.x).
 *          An oversized body must cost a handful of issues, not one per entry
 *          (`_shared/bounded-array.ts`). One block per route group:
 *          /v1/sdk/events, radar CI push, CI cost settings, releases, rewards,
 *          the SDK report body. no-bare-zod-collections.test.ts keeps every
 *          other route on the same helpers.
 */

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
// Modules the routes import read Deno.env at load time.
vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } })

const { batchSchema } = await import('../../supabase/functions/api/routes/events.ts')
const { ciPushSchema } = await import('../../supabase/functions/api/routes/radar.ts')
const { costSettingsSchema } = await import('../../supabase/functions/api/routes/ci.ts')
const { releaseTicketIdsSchema } = await import('../../supabase/functions/api/routes/releases.ts')
const { rewardRulesBatchSchema, rewardTiersBatchSchema } = await import('../../supabase/functions/api/routes/rewards.ts')
const { reportSubmissionSchema } = await import('../../supabase/functions/_shared/schemas.ts')
const { boundedRecord } = await import('../../supabase/functions/_shared/bounded-array.ts')
const { z } = await import('zod')

const times = <T>(n: number, v: T): T[] => Array.from({ length: n }, () => v)
const keyed = <T>(n: number, v: T): Record<string, T> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, v]))
const issues = (r: { success: boolean; error?: { issues: unknown[] } }) => (r.success ? 0 : r.error!.issues.length)

const MANY = 5_000

describe('/v1/sdk/events (SDK key, 64 KB body)', () => {
  const event = { name: 'page_view' }
  it('accepts a normal batch', () => {
    expect(batchSchema.safeParse({ events: [event, { name: 'tap', properties: { a: 1, b: 'x' } }] }).success).toBe(true)
  })
  it('stops at the batch cap instead of one issue per bad event', () => {
    expect(issues(batchSchema.safeParse({ events: times(MANY, {}) }))).toBeLessThan(10)
  })
  it('stops at the property cap instead of one issue per bad value', () => {
    const r = batchSchema.safeParse({ events: [{ name: 'tap', properties: keyed(MANY, { nested: true }) }] })
    expect(issues(r)).toBeLessThan(10)
    expect(JSON.stringify(r.error?.issues)).toMatch(/properties per event/)
  })
  it('still reports per-entry issues inside the caps', () => {
    const r = batchSchema.safeParse({ events: [event, { name: 'tap', properties: { ok: 1, bad: { x: 1 } } }] })
    expect(r.error?.issues.some((i) => i.path.join('.') === 'events.1.properties.bad')).toBe(true)
  })
})

describe('radar CI push (SDK key, no byte cap)', () => {
  it('stops at each list and map cap', () => {
    expect(issues(ciPushSchema.safeParse({ scanned: times(MANY, 'nope') }))).toBeLessThan(10)
    expect(issues(ciPushSchema.safeParse({ partial: times(MANY, 'nope') }))).toBeLessThan(10)
    expect(issues(ciPushSchema.safeParse({ findings: times(MANY, {}) }))).toBeLessThan(10)
    expect(issues(ciPushSchema.safeParse({ files: keyed(MANY, 42) }))).toBeLessThan(10)
  })
  it('accepts up to 40 files', () => {
    expect(ciPushSchema.safeParse({ files: keyed(40, 'x') }).success).toBe(true)
    expect(ciPushSchema.safeParse({ files: keyed(41, 'x') }).success).toBe(false)
  })
})

describe('CI cost settings', () => {
  const base = {
    organizationId: '00000000-0000-4000-8000-000000000000', currency: 'USD', fxPerUsd: 1, wattsIdle: 10, wattsLoad: 20,
    pricePerKwh: 0.2, wearPerHour: 0, plan: 'free', includedMinutes: 0, selfHostedFeePerMinuteUsd: 0, machines: [],
  }
  it('stops at the machine and runner caps', () => {
    expect(issues(costSettingsSchema.safeParse({ ...base, machines: times(MANY, {}) }))).toBeLessThan(10)
    const machine = { name: 'pc', runners: times(MANY, 7) }
    expect(issues(costSettingsSchema.safeParse({ ...base, machines: [machine] }))).toBeLessThan(10)
  })
})

describe('releases', () => {
  it('stops at 1,000 ticket ids', () => {
    expect(issues(releaseTicketIdsSchema.safeParse(times(MANY, 'not-a-uuid')))).toBe(1)
    expect(releaseTicketIdsSchema.safeParse(times(2, '00000000-0000-4000-8000-000000000000')).success).toBe(true)
  })
})

describe('rewards admin batches', () => {
  it('stops at 200 rules or tiers', () => {
    expect(issues(rewardRulesBatchSchema.safeParse(times(MANY, {})))).toBe(1)
    expect(issues(rewardTiersBatchSchema.safeParse(times(MANY, {})))).toBe(1)
    expect(rewardRulesBatchSchema.safeParse([{ action: 'x', base_points: 1 }]).success).toBe(true)
  })
})

describe('SDK report body (SDK key)', () => {
  // Only the field under test matters: the rest of the report is left out,
  // so count the issues on that field's path.
  const report = { projectId: 'p', category: 'bug', description: 'The save button does nothing when tapped.' }
  const on = (field: string, r: { success: boolean; error?: { issues: { path: (string | number)[] }[] } }) =>
    r.success ? 0 : r.error!.issues.filter((i) => i.path[0] === field).length
  it('piles up no issue past the tag, Sentry tag and log caps', () => {
    expect(on('tags', reportSubmissionSchema.safeParse({ ...report, tags: keyed(MANY, {}) }))).toBe(1)
    expect(on('sentryContext', reportSubmissionSchema.safeParse({ ...report, sentryContext: { tags: keyed(MANY, {}) } }))).toBe(1)
    // A list is shortened, never refused (`newestOf`), so it leaves no issue at all.
    expect(on('consoleLogs', reportSubmissionSchema.safeParse({ ...report, consoleLogs: times(MANY, {}) }))).toBe(0)
  })
  it('still takes what the SDKs send: 64 tags, 50 breadcrumbs', () => {
    const crumbs = times(50, { timestamp: 1, category: 'ui', message: 'tap' })
    const r = reportSubmissionSchema.safeParse({ ...report, tags: keyed(64, 'v'), sentryContext: { tags: keyed(64, 'v'), breadcrumbs: crumbs } })
    expect(on('tags', r) + on('sentryContext', r)).toBe(0)
  })
})

describe('boundedRecord', () => {
  const s = boundedRecord(z.string().max(3), z.number(), 2, 'at most 2')
  it('counts keys before checking any', () => {
    expect(issues(s.safeParse(keyed(MANY, 'x')))).toBe(1)
    expect(s.safeParse({ a: 1, b: 2 }).success).toBe(true)
    expect(s.safeParse({ a: 'x' }).error?.issues[0]?.path).toEqual(['a'])
  })
})
