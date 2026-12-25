/**
 * FILE: packages/server/supabase/functions/_shared/ci-steps.ts
 * PURPOSE: The steps of the ci-sync pass (ADR 0157), one per call of `ci-step`. Each finds its own
 *          work in the database, does a small portion and says whether more is left.
 *
 *          Sizes: a worker takes no new request after about 1,000 ms of computing time (our own
 *          reading of 139 passes, 2026-12-23 03:00 to 2026-12-24 02:30 UTC: 45 of 63 workers that
 *          ended at 1,000 to 1,099 ms closed within a second of their last answer, 1 of 34 at 900 to
 *          999), and may serve a request before that, so a step stays below about 900. After a cut the
 *          same step takes one item; after a second cut in a row it leaves that item to a later
 *          visit and says so in the log.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log as rootLog } from './logger.ts'
import { claimMark, endMark, type StepMark } from './ci-step-marks.ts'
import { ATTEMPTS_PER_STEP, type CiStep } from './ci-pass.ts'
import { ATTEMPT_COLUMNS, shipToken, SWEEP_REVISIT_MS, sweepDueFilter, syncOne, type FixAttemptRow } from './ci-attempt-sync.ts'
import { reconcileStuckFixingReports } from './fix-merge.ts'
import { reconcileReleaseShips } from './fix-release-ship.ts'
import { syncRevertPrs } from './revert-prs.ts'
import { liveRevertGithub } from './revert-prs-github.ts'
import { sweepPrChecks } from './pr-check-db.ts'
import { liveDetailsUrl, liveGithub } from './pr-check-github.ts'
import { liveJudge, pairwiseSweep } from './screen-pairwise-db.ts'
import { fillMissingExpectations } from './expectation-fill.ts'

const log = rootLog.child('ci-step')

const SHIPS_PER_STEP = 3
/** GitHub reads of one release search step, and of a fix that needed more, alone in its step. A read costs about 10 ms of computing time. */
const SHIP_READS = 45
const SHIP_READS_ALONE = 90
const REVERTS_PER_STEP = 5
/** Cuts in a row after which a step leaves its first item. */
const CUTS_MAX = 2

export type StepResult = Record<string, unknown> & { more: boolean; held?: boolean }

/** `n`, or one item after a cut. */
const portion = (mark: StepMark, n: number) => (mark.cuts > 0 ? 1 : n)

export async function runCiStep(db: SupabaseClient, step: CiStep, run: string, now: Date = new Date()): Promise<StepResult> {
  // Each check has a mark of its own, so two workers may do two checks.
  if (step === 'checks') return { ...(await sweepPrChecks(db as never, { gh: liveGithub(), detailsUrl: liveDetailsUrl, now }, { run })) }
  const mark = await claimMark(db, step, { step: true, run })
  if (!mark) return { held: true, more: false }
  let keep: unknown = null
  try {
    const giveUp = mark.cuts >= CUTS_MAX
    if (giveUp) log.error('ci step cut twice, its first item waits for a later visit', { step, cuts: mark.cuts })
    if (step === 'attempts') return await attemptsStep(db, mark, giveUp, now)
    if (step === 'ships') {
      const { result, alone } = await shipsStep(db, mark, giveUp, now)
      keep = alone ? { alone } : null
      return result
    }
    if (step === 'reverts') {
      const limit = portion(mark, REVERTS_PER_STEP)
      const r = await syncRevertPrs(db, liveRevertGithub(db), { now, limit, passOver: giveUp })
      return { ...r, more: r.read + r.unread >= limit }
    }
    if (giveUp) return { more: false, givenUp: true }
    // No report stays in 'fixing' once nothing behind it is alive.
    if (step === 'fixing') return { ...(await reconcileStuckFixingReports(db)), more: false }
    // ADR 0122: one page per step, three looks side by side.
    if (step === 'pairwise') {
      const r = await pairwiseSweep(db as never, liveJudge(db as never), now, 1)
      return { ...r, more: r.compared + r.failed > 0 }
    }
    // ADR 0124, review r3, N6: a fix whose own PR the check never read gets its contract from its file list.
    if (Deno.env.get('MUSHI_EXPECTATION_FILL') === 'off') {
      log.info('expectation fill held (MUSHI_EXPECTATION_FILL=off)')
      return { more: false }
    }
    return { ...(await fillMissingExpectations(db as never, { now, ...(mark.cuts > 0 ? { limit: 10 } : {}) })), more: false }
  } finally {
    await endMark(db, mark, keep)
  }
}

/**
 * One round-robin queue on updated_at: every visit stamps the row, so an attempt whose PR can never be
 * read (no token, repo gone) moves to the back instead of refilling every batch. The old "never synced
 * first" query re-selected those rows each tick and starved every other open PR.
 */
async function attemptsStep(db: SupabaseClient, mark: StepMark, passOver: boolean, now: Date): Promise<StepResult> {
  const limit = portion(mark, Math.min(ATTEMPTS_PER_STEP, Number(Deno.env.get('MUSHI_CI_SYNC_BATCH') ?? '20') | 0))
  const nowMs = now.getTime()
  const cutoff = new Date(nowMs - SWEEP_REVISIT_MS).toISOString()
  // pr_url, not pr_number: syncPrLifecycle parses the number from the URL.
  const { data: due, error } = await db
    .from('fix_attempts')
    .select(ATTEMPT_COLUMNS)
    .eq('status', 'completed')
    .not('pr_url', 'is', null)
    // A combined fix's children follow its lead (ADR 0111): one GitHub read per PR.
    .is('combined_into', null)
    .is('merged_at', null)
    .or(sweepDueFilter(nowMs))
    .lt('updated_at', cutoff)
    .order('updated_at', { ascending: true })
    .limit(limit)
  if (error) throw new Error(`attempts unreadable: ${error.message}`)
  const rows = (due ?? []) as FixAttemptRow[]
  let ok = 0
  for (const attempt of rows) {
    const r = passOver ? { ok: false, stamped: false } : await syncOne(db, attempt)
    // A row the sync did not write is stamped here, so it still moves back.
    // A row it wrote was stamped by the trigger; a second PATCH per attempt
    // was about 1.4k no-op writes a day (2026-11-28).
    if (!r.stamped) await db.from('fix_attempts').update({ updated_at: new Date().toISOString() }).eq('id', attempt.id)
    if (r.ok) ok++
  }
  return { processed: rows.length, succeeded: ok, more: rows.length >= limit }
}

/**
 * A fix PR closed before its release PR merged is merged once the release lands. Webhooks do not reach
 * Mushi, so only this revisit sees it.
 */
async function shipsStep(db: SupabaseClient, mark: StepMark, passOver: boolean, now: Date): Promise<{ result: StepResult; alone: string | null }> {
  // MUSHI_RELEASE_SHIP_SWEEP=off holds this step: after a deploy that changes how ships are found, an
  // operator runs the release_ships dry run before any tick promotes (R11, lead 2026-12-07). The
  // dry run, the webhook and the close check are not held.
  if (Deno.env.get('MUSHI_RELEASE_SHIP_SWEEP') === 'off') {
    log.info('release-ship phase held (MUSHI_RELEASE_SHIP_SWEEP=off)')
    return { result: { more: false }, alone: null }
  }
  // The others were left waiting while one fix had a step to itself.
  const only = (mark.payload as { alone?: string } | null)?.alone
  const r = await reconcileReleaseShips(db, { now, token: shipToken(db), limit: 10, budget: only ? SHIP_READS_ALONE : SHIP_READS, step: { visits: portion(mark, SHIPS_PER_STEP), only, passOver } })
  return { result: { scanned: r.scanned, shipped: r.shipped.length, skipped: r.skipped, more: r.more === true || only !== undefined }, alone: r.alone ?? null }
}
