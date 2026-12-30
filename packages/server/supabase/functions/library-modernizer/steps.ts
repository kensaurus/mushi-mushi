/**
 * One call per repo. A worker has 2 seconds of computing time and the platform ends it in the
 * middle when that is used up (HTTP 546, "CPU Time exceeded"). The weekly run did every repo in
 * one worker, so the run stopped before the last repos (2026-12-13 and 2026-12-20).
 *
 * The sweep only hands out repos: it calls this same function once per repo and waits for each
 * answer, so a repo that did not come back is known. One after the other: a worker that has used
 * little of its time may take the next call too, and calls at the same moment would share it. It
 * answers within the 150 s the platform and pg_net wait. The platform allows about 30 calls a
 * minute in one chain (https://supabase.com/docs/guides/functions/recursive-functions).
 */

/** @internal Exported for tests too. Repos one sweep hands out; with more, the next week goes on after these. */
export const SWEEP_MAX = 24
const SWEEP_MS = 140_000
const STEP_MS = 90_000
/** A repo is not started with less time than this left. */
const STEP_MIN_MS = 45_000

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

export interface RepoResult {
  scanned: number
  created: number
  skipped: string | null
}

type StepAnswer =
  | { is: 'done'; result: RepoResult }
  /** The worker was ended by the platform (546). */
  | { is: 'cut' }
  | { is: 'late' }
  /** Too many calls in a minute: the rest of the sweep stops too. */
  | { is: 'limited' }
  | { is: 'failed'; why: string }

export type CallStep = (repoId: string, waitMs: number) => Promise<StepAnswer>

interface SweepResult {
  done: Array<{ repoId: string } & RepoResult>
  failed: Array<{ repoId: string; why: string }>
  /** Not started: no time left, or no more calls allowed. */
  left: string[]
}

/**
 * The repos of this week's sweep. The first one changes every week, so a repo that a sweep had no
 * time for is not the last one again. With more repos than one sweep takes, the weekly step shares
 * no divisor with their number: 24 of 48 would start at the same two repos for ever, and those a
 * short sweep never reached would never be checked.
 */
export function reposThisWeek(repoIds: readonly string[], now: number): string[] {
  const ids = [...repoIds].sort()
  if (ids.length === 0) return ids
  let step = ids.length <= SWEEP_MAX ? 1 : SWEEP_MAX
  while (commonDivisor(step, ids.length) > 1) step--
  const start = (Math.floor(now / WEEK_MS) * step) % ids.length
  return [...ids.slice(start), ...ids.slice(0, start)].slice(0, SWEEP_MAX)
}

function commonDivisor(a: number, b: number): number {
  return b === 0 ? a : commonDivisor(b, a % b)
}

export async function runSweep(repoIds: readonly string[], call: CallStep, clock: () => number = Date.now): Promise<SweepResult> {
  const out: SweepResult = { done: [], failed: [], left: [] }
  const began = clock()
  for (const [i, repoId] of repoIds.entries()) {
    const leftMs = SWEEP_MS - (clock() - began)
    const a = leftMs < STEP_MIN_MS
      ? { is: 'limited' as const }
      : await call(repoId, Math.min(STEP_MS, leftMs)).catch((err: unknown): StepAnswer => ({ is: 'failed', why: String(err).slice(0, 200) }))
    if (a.is === 'limited') {
      out.left = repoIds.slice(i)
      break
    }
    if (a.is === 'done') out.done.push({ repoId, ...a.result })
    else out.failed.push({ repoId, why: a.is === 'failed' ? a.why : a.is })
  }
  return out
}

/** The call for one repo, to this same function. */
export function stepCaller(to: { url: string; secret: string }, fetchImpl: typeof fetch = fetch): CallStep {
  return async (repoId, waitMs) => {
    try {
      const res = await fetchImpl(`${to.url}/functions/v1/library-modernizer`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${to.secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId }),
        signal: AbortSignal.timeout(waitMs),
      })
      if (res.status === 546) return { is: 'cut' }
      if (res.status === 504) return { is: 'late' }
      if (res.status === 429) return { is: 'limited' }
      const body = (await res.json().catch(() => null)) as { ok?: boolean; result?: RepoResult } | null
      return res.ok && body?.ok && body.result ? { is: 'done', result: body.result } : { is: 'failed', why: `HTTP ${res.status}` }
    } catch (err) {
      const name = err instanceof Error ? err.name : ''
      if (name === 'RateLimitError') return { is: 'limited' }
      return name === 'TimeoutError' ? { is: 'late' } : { is: 'failed', why: String(err).slice(0, 200) }
    }
  }
}
