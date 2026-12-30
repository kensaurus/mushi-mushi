/**
 * FILE: packages/server/supabase/functions/_shared/repeated-verdict.ts
 * PURPOSE: When the coding agent gives the same no-PR answer twice in a row,
 *          a third automatic run is pointless: Mushi stops retrying the
 *          report on its own and leaves it to a person.
 *
 * Before 2026-12-06 a report whose agent answered "needs a person" was picked
 * again by a lane after the 7-day cooldown, every week: four reports took 6,
 * 7, 9 and 6 runs, each with the same answer ("already done", "only the owner
 * can do this"). Runs that say nothing about the report (a stop, a reaped run,
 * a machine failure, an account out of usage, a rate limit) are not tries and
 * are skipped, so they neither break nor make a streak.
 *
 * Pure: no Deno globals, no npm: specifiers, so vitest imports it directly.
 */

import { isAgentOutOfUsageError } from './agent-out-of-usage.ts'
import { AGENT_VERDICT_CATEGORIES } from './fix-report-truth.ts'

/** How many identical answers in a row stop automatic retries. */
const REPEATED_VERDICT_STOP = 2

interface VerdictAttempt {
  status?: string | null
  failure_category?: string | null
  error?: string | null
  pr_url?: string | null
  created_at?: string | null
}

/** Error text of a run that ended for the machine or the account, not the report. */
const NOT_A_TRY = /^(?:mushi work stopped|mushi work infra:|Reaped:)|rate.?limit|weekly (?:usage )?limit|\b429\b|overloaded/i

/**
 * True when the run says nothing about the report: stopped, reaped, an infra
 * failure, the agent's account out of usage, or a provider rate limit.
 */
function notATry(a: VerdictAttempt): boolean {
  const status = (a.status ?? '').toLowerCase()
  if (status.startsWith('skipped')) return true
  if (a.failure_category === 'llm_rate_limit' || a.failure_category === 'github_rate_limit') return true
  const error = a.error ?? ''
  return NOT_A_TRY.test(error) || isAgentOutOfUsageError(error)
}

/**
 * The agent's answer when its last REPEATED_VERDICT_STOP real tries on the
 * report all ended with the same no-PR verdict; otherwise null. Attempts may
 * come in any order: they are read newest first by `created_at` (input order
 * when it is missing).
 */
export function repeatedAgentVerdict(attempts: readonly VerdictAttempt[]): string | null {
  const ordered = attempts
    .map((a, i) => ({ a, i, at: Date.parse(a.created_at ?? '') }))
    .sort((x, y) => (Number.isFinite(x.at) && Number.isFinite(y.at) ? y.at - x.at : x.i - y.i))
    .map((x) => x.a)
  const tries = ordered.filter((a) => !notATry(a)).slice(0, REPEATED_VERDICT_STOP)
  if (tries.length < REPEATED_VERDICT_STOP) return null
  const first = (tries[0].failure_category ?? '').toLowerCase()
  if (!AGENT_VERDICT_CATEGORIES.has(first)) return null
  const same = tries.every(
    (a) => (a.status ?? '').toLowerCase() === 'failed' && !a.pr_url && (a.failure_category ?? '').toLowerCase() === first,
  )
  return same ? first : null
}

/** What the console says about a report Mushi stopped retrying. */
export const REPEATED_VERDICT_NOTE = 'It gave the same answer twice in a row, so Mushi Mushi will not run it again on its own.'
