/**
 * Timing tests on a fake clock. `setTimeout` and `performance` are fake
 * (Date stays real, so code that compares against a fixed NOW is unchanged);
 * the clock moves `step` ms at a time until the call settles. The answer is
 * the fake milliseconds the call took, so a loaded test machine cannot change
 * it: the wall-clock versions failed under a 4-way suite (2026-12-04).
 *
 * Used by pipeline-routes.test.ts and project-home-routes.test.ts.
 */
import { vi } from 'vitest'

export async function fakeElapsed<T>(start: () => Promise<T>, step: number, maxMs = 10_000): Promise<{ value: T; ms: number }> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    const t0 = performance.now()
    let settled = false
    let value: T | undefined
    let failure: { error: unknown } | null = null
    void start().then(
      (v) => {
        value = v
        settled = true
      },
      (error: unknown) => {
        failure = { error }
        settled = true
      },
    )
    // Let the call start its reads before the clock moves.
    await vi.advanceTimersByTimeAsync(0)
    while (!settled && performance.now() - t0 < maxMs) await vi.advanceTimersByTimeAsync(step)
    if (failure) throw (failure as { error: unknown }).error
    if (!settled) throw new Error(`the call did not settle within ${maxMs} fake ms`)
    return { value: value as T, ms: performance.now() - t0 }
  } finally {
    vi.useRealTimers()
  }
}
