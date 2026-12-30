// SPDX-License-Identifier: MIT
/**
 * Ctrl+C in the studio. Without a handler the program just dies: its agent, install or
 * dev server can outlive it, and the console goes on saying "Running".
 */

export interface GoingRun {
  abort: AbortController
  /** Settles when the run has put its things away, its last console sync included. */
  done: Promise<unknown>
}

/** The first press stops the runs and waits for them; the second ends at once. */
export function endRuns(going: Iterable<GoingRun>, exit: (code: number) => void, say: (text: string) => void): () => void {
  let pressed = false
  return () => {
    const runs = [...going]
    if (pressed || !runs.length) return exit(130)
    pressed = true
    say('\nStopping the run… (Ctrl+C again to force)')
    for (const r of runs) r.abort.abort()
    void Promise.allSettled(runs.map((r) => r.done)).then(() => exit(130))
  }
}
