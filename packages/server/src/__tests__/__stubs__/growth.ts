/**
 * FILE: growth.ts
 * PURPOSE: Tells a slow pattern from a slow machine. A clock limit fails when the machine is busy;
 *          here the same work is done on a text and on one four times as long, and only their relation counts.
 */
import { expect, vi } from 'vitest'

// For the files that import this: loading the routes, or measuring eight rounds, can pass 30 s on a full CI machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

/**
 * Three times as long for twice the text, over two doublings. A healthy check takes about four times as long,
 * a pattern that starts again at every character sixteen times: both are far enough from nine for a busy machine.
 */
const MOST = 9
/** Work this short says nothing about growth; a slow pattern on these texts takes far longer. */
const TOO_SHORT_MS = 20
/** Only against a pattern that hardly ends: no healthy run comes near it, on any machine. */
const HANGS_MS = 10_000
const ROUNDS = { least: 3, most: 8, stopAfterMs: 15_000 }

/** This thread's computing time where Node has it, so other programs do not count; else the clock. */
const threadTime = (process as { threadCpuUsage?: () => { user: number; system: number } }).threadCpuUsage
const now = (): number => {
  // Windows counts it in steps of 16 ms.
  if (!threadTime || process.platform === 'win32') return performance.now()
  const used = threadTime.call(process)
  return (used.user + used.system) / 1000
}

/**
 * `prepare` builds a text of the usual length (`times` 1) or four times that (4) and returns the work to measure.
 * The first round only warms the engine up; the best of the others counts, so one undisturbed run is enough.
 */
export async function expectSteadyGrowth(prepare: (times: 1 | 4) => (() => unknown) | Promise<() => unknown>): Promise<void> {
  const best = { 1: Infinity, 4: Infinity }
  const steady = () => best[4] <= MOST * best[1] + TOO_SHORT_MS && best[4] <= HANGS_MS
  const start = performance.now()
  for (let round = 0; round <= ROUNDS.most; round++) {
    for (const times of [1, 4] as const) {
      const work = await prepare(times)
      const from = now()
      await work()
      if (round > 0) best[times] = Math.min(best[times], now() - from)
    }
    if (round >= ROUNDS.least && steady()) return
    if (round > 0 && performance.now() - start > ROUNDS.stopAfterMs) break
  }
  expect(steady(), `the text took ${Math.round(best[1])} ms, four times the text ${Math.round(best[4])} ms`).toBe(true)
}
