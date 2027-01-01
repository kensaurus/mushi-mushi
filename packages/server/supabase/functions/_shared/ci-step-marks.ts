/**
 * FILE: packages/server/supabase/functions/_shared/ci-step-marks.ts
 * PURPOSE: Who does which step of the ci-sync pass now, and how often a step was cut (ADR 0157,
 *          table ci_step_marks). A worker over its computing time ends without a word: it throws
 *          nothing and writes nothing. So a step notes itself before it starts and takes the note
 *          away at its end, errors included. A note whose lease ran out is a cut.
 *
 *          The database's clock decides, in one statement per call (claim_ci_step), so two passes
 *          that start together never do the same step.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'

const mlog = log.child('ci-step-marks')

/** Longer than any worker lives (400 s), shorter than the time between two passes (600 s). */
const LEASE_SEC = 480

export interface StepMark {
  key: string
  /** This holder; a pass passes it along, so it can say which call was cut. */
  run: string
  /** Steps of this key cut in a row before this one. */
  cuts: number
  /** The holder before never came to its end. */
  takenOver: boolean
  /** A person or GitHub asked for it again while the holder before was at work. */
  again: boolean
  /** The parts already done, as endMark stored them. */
  payload: unknown
}

/**
 * Take a key. Null: another worker holds it now. Throws when the marks cannot be read: without them
 * the same step could run twice, so nothing starts.
 * `step`: a step of a pass (its cuts count); the webhook and the console pass false.
 * `force`: a person or GitHub asked again. A free key starts from nothing; a held one is done once more.
 */
export async function claimMark(db: SupabaseClient, key: string, opts: { step: boolean; run?: string; force?: boolean; prCheckId?: string }): Promise<StepMark | null> {
  const run = opts.run ?? crypto.randomUUID()
  const { data, error } = await db.rpc('claim_ci_step', { p_key: key, p_run: run, p_seconds: LEASE_SEC, p_step: opts.step, p_force: opts.force === true, p_pr_check_id: opts.prCheckId ?? null })
  const r = (Array.isArray(data) ? data[0] : data) as { claimed?: boolean; cuts?: number; taken_over?: boolean; again?: boolean; payload?: unknown } | null | undefined
  if (error || !r) throw new Error(`ci step ${key}: not claimed: ${error?.message ?? 'no answer'}`)
  return r.claimed ? { key, run, cuts: Number(r.cuts) || 0, takenOver: r.taken_over === true, again: r.again === true, payload: r.payload ?? null } : null
}

/**
 * The orderly end, after a success and after an error alike. With `payload` more parts follow.
 * Tried twice: a note that stays would be counted as a cut. Never throws.
 */
export async function endMark(db: SupabaseClient, mark: Pick<StepMark, 'key' | 'run'>, payload: unknown = null): Promise<'ended' | 'again' | 'lost'> {
  let why = ''
  for (let i = 0; i < 2; i++) {
    const { data, error } = await db.rpc('end_ci_step', { p_key: mark.key, p_run: mark.run, p_payload: payload }).then((r) => r, (err: unknown) => ({ data: null, error: { message: String(err) } }))
    if (!error && (data === 'ended' || data === 'again')) return data
    why = error?.message ?? String(data)
    if (!error) break
  }
  mlog.error('step not ended', { step: mark.key, why })
  return 'lost'
}

/** The platform said this call was cut: its keys are free at once, and the next claim counts the cut. */
export async function markCut(db: SupabaseClient, run: string): Promise<number> {
  const { data, error } = await db.rpc('cut_ci_step', { p_run: run })
  // Its lease runs out by itself.
  if (error) mlog.warn('cut not noted', { why: errorForLog(error) })
  return Number(data) || 0
}
