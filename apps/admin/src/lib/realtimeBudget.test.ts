/**
 * FILE: apps/admin/src/lib/realtimeBudget.test.ts
 * PURPOSE: MB-089 request budget for an open Home tab while a fix pipeline writes, from the real
 *          subscription (lib/homeRealtime.ts) and the real reload scheduler (lib/realtime.ts).
 *
 * Reloads per minute come from simulatedReloads (the same debounce and maxWait as
 * useRealtimeReload). Queries per reload come from the server pin in
 * packages/server/src/__tests__/project-home-routes.test.ts ("reads per load"): 44 on its seed
 * (62 before MB-089 counted the 14-day window from one series read; 42 before Home read the
 * grader's agreement, 2026-12-09; 43 before the person's own gates, review r7 S5, 2026-12-11),
 * with the pipeline and access reads mocked, so live costs are higher. These are attended-tab
 * numbers: the idle gate (lib/userIdle.ts) cuts an unattended tab to one reload per 5 minutes.
 */

import { describe, expect, it, vi } from 'vitest'

vi.mock('./supabase', () => ({ supabase: { channel: vi.fn(), removeChannel: vi.fn() } }))

import { simulatedReloads } from './realtime'
import { HOME_RELOAD_TABLES, HOME_RELOAD_TIMING } from './homeRealtime'

/** Keep equal to the server pin (project-home-routes.test.ts, "reads per load"). */
const HOME_READS_PER_LOAD = 44
/** One Home load before MB-089 (the "before" figures below). */
const HOME_READS_BEFORE = 62
/** Home before MB-089: the same timing, and fix_events too. */
const HOME_TABLES_BEFORE = ['reports', 'fix_attempts', 'fix_events', 'fix_dispatch_jobs'] as const

type Event = { table: string; at: number }
const MINUTE = 60_000

/** One minute of a busy pipeline: a fix event every second, an attempt status change every `statusEveryMs`. */
function busyMinute(statusEveryMs: number | null): Event[] {
  const events: Event[] = []
  for (let at = 0; at < MINUTE; at += 1000) events.push({ table: 'fix_events', at })
  if (statusEveryMs) for (let at = statusEveryMs; at < MINUTE; at += statusEveryMs) events.push({ table: 'fix_attempts', at })
  return events
}

/** Reloads inside the minute for a page subscribed to `tables`. */
function reloadsPerMinute(events: Event[], tables: readonly string[]): number {
  const heard = events.filter((e) => tables.includes(e.table)).map((e) => e.at)
  return simulatedReloads(heard, HOME_RELOAD_TIMING.debounceMs, HOME_RELOAD_TIMING.maxWaitMs).filter((t) => t < MINUTE).length
}

describe('Home request budget (an attended tab, one app)', () => {
  it('the scheduler: a steady stream reloads once per maxWait; one event reloads once after the debounce', () => {
    const every = Array.from({ length: 60 }, (_, i) => i * 1000)
    expect(simulatedReloads(every, 5000, 15_000).filter((t) => t < MINUTE)).toEqual([15_000, 30_000, 45_000])
    expect(simulatedReloads([10_000], 5000, 15_000)).toEqual([15_000])
  })

  it('fix_events alone: before, 3 reloads a minute (186 reads); now none', () => {
    const events = busyMinute(null)
    const before = reloadsPerMinute(events, HOME_TABLES_BEFORE)
    const after = reloadsPerMinute(events, HOME_RELOAD_TABLES)
    expect(before).toBe(3)
    expect(after).toBe(0)
    expect(before * HOME_READS_BEFORE).toBe(186)
    expect(after * HOME_READS_PER_LOAD).toBeLessThanOrEqual(30)
  })

  it('with an attempt status change every 30 s: one reload per change, not one per 15 s', () => {
    const events = busyMinute(30_000)
    expect(reloadsPerMinute(events, HOME_TABLES_BEFORE)).toBe(3)
    expect(reloadsPerMinute(events, HOME_RELOAD_TABLES)).toBe(1)
    // 186 reads a minute before; 44 now (one reload of the cheaper Home).
    expect(reloadsPerMinute(events, HOME_RELOAD_TABLES) * HOME_READS_PER_LOAD).toBe(44)
  })

  it('a new upkeep list of 2,000 entries reloads the menu counts and the map once each', () => {
    // Written 500 at a time (upkeep-store.ts); one event per entry, a batch every 400 ms.
    const list = Array.from({ length: 2_000 }, (_, i) => Math.floor(i / 500) * 400 + (i % 500) / 10)
    expect(simulatedReloads(list, 1500)).toHaveLength(1) // useNavCounts.ts
    expect(simulatedReloads(list, 1200)).toHaveLength(1) // InventoryPage.tsx
  })

  it('Home no longer listens to fix_events', () => {
    expect(HOME_RELOAD_TABLES).not.toContain('fix_events')
  })
})
