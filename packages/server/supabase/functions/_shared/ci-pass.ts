/**
 * FILE: packages/server/supabase/functions/_shared/ci-pass.ts
 * PURPOSE: One pass of `ci-sync` (every 10 minutes): it calls `ci-step` once per step, one after the
 *          other, and does no work of its own (ADR 0157). A worker has 2 seconds of computing time in
 *          all, and one pass in one worker came to 1.9; now each step has a worker's time to itself.
 *
 *          What stops one step never stops the others: a cut, an error and a late answer are written
 *          down with the step's name and time, and the pass goes on. The checks come first in every
 *          pass. When the time or the calls run out, the next pass goes on after them with the step
 *          this one did not reach.
 *
 * Platform limits this counts with (read 2026-12-24):
 *   https://supabase.com/docs/guides/functions/limits               2 s of computing time per worker, an answer within 150 s
 *   https://supabase.com/docs/guides/functions/recursive-functions  30 calls a minute in one chain of functions
 *   https://supabase.com/docs/guides/functions/status-codes         546: the worker was over a limit and ended
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { runInBackground } from './background.ts'
import { claimMark, endMark, markCut } from './ci-step-marks.ts'
import { log as rootLog } from './logger.ts'

const log = rootLog.child('ci-sync')

/** The checks come first in every pass: a person waits for a check, nobody for the release search. The others take turns. */
export const CI_STEPS = ['checks', 'attempts', 'fixing', 'ships', 'reverts', 'pairwise', 'expectations'] as const
export type CiStep = (typeof CI_STEPS)[number]
const [CHECKS, ...OTHERS] = CI_STEPS

/** Attempts one step reads; the pass calls it until MUSHI_CI_SYNC_BATCH are read. */
export const ATTEMPTS_PER_STEP = 10
/** How often a pass calls each step, and how long it waits for an answer. */
const PLAN: Record<CiStep, { calls: number; waitMs: number }> = {
  attempts: { calls: 2, waitMs: 60_000 },
  fixing: { calls: 1, waitMs: 30_000 },
  checks: { calls: 10, waitMs: 60_000 },
  // Every closed fix is looked at each 6 hours: with 300 of them that takes 9 visits a pass, about 1.5 a step.
  ships: { calls: 8, waitMs: 45_000 },
  reverts: { calls: 3, waitMs: 30_000 },
  // Three looks of up to a minute each, side by side.
  pairwise: { calls: 2, waitMs: 90_000 },
  expectations: { calls: 1, waitMs: 30_000 },
}
/** The caller hears back within 150 s; no step starts whose wait would go past this. */
const PASS_MS = 140_000
/** Below the platform's 30 a minute, which also counts what the steps call themselves. */
const PASS_CALLS = 24

export type StepAnswer =
  | { is: 'done'; more: boolean; data: Record<string, unknown> }
  /** Another worker does this step now. */
  | { is: 'held' }
  /** The platform ended the worker in the middle. */
  | { is: 'cut' }
  /** No answer in time: it may still be at work, and its mark says so. */
  | { is: 'late' }
  /** The platform takes no more calls from this chain now. */
  | { is: 'limited'; why: string }
  | { is: 'failed'; why: string }

export type CallStep = (step: CiStep, run: string, waitMs: number) => Promise<StepAnswer>

export interface PassResult {
  /** Another pass is still handing out steps. */
  held: boolean
  /** Steps that were at work. */
  ran: number
  steps: Array<{ step: CiStep; is: StepAnswer['is']; ms: number; data?: Record<string, unknown> }>
  failed: Array<{ step: CiStep; why: string }>
  /** The step this pass did not reach; the next one goes on there, after the checks. */
  next: CiStep | null
}

export async function runCiPass(db: SupabaseClient, call: CallStep, opts: { only?: CiStep; batch?: number; clock?: () => number } = {}): Promise<PassResult> {
  const clock = opts.clock ?? Date.now
  const out: PassResult = { held: false, ran: 0, steps: [], failed: [], next: null }
  const mark = await claimMark(db, opts.only ? `pass-${opts.only}` : 'pass', { step: false })
  if (!mark) {
    log.info('ci-sync pass already running')
    return { ...out, held: true }
  }
  const began = clock()
  const stored = (mark.payload as { next?: CiStep } | null)?.next
  const first = Math.max(OTHERS.findIndex((s) => s === stored), 0)
  const order: CiStep[] = opts.only ? [opts.only] : [CHECKS, ...OTHERS.slice(first), ...OTHERS.slice(0, first)]
  /** A step that had a call in this pass gives its turn to the one after it: one long step never keeps the rest waiting. */
  const nextFrom = (step: CiStep, calledBefore: boolean): CiStep => {
    if (opts.only) return step
    const at = OTHERS.findIndex((s) => s === step)
    if (at < 0) return OTHERS[first]!
    return calledBefore ? OTHERS[(at + 1) % OTHERS.length]! : step
  }
  let calls = 0
  try {
    pass: for (const step of order) {
      const plan = PLAN[step]
      const times = step === 'attempts' && opts.batch ? Math.ceil(opts.batch / ATTEMPTS_PER_STEP) : plan.calls
      for (let i = 0; i < times; i++) {
        if (calls >= PASS_CALLS || clock() - began + plan.waitMs > PASS_MS) {
          out.next = nextFrom(step, i > 0)
          break pass
        }
        calls++
        const run = crypto.randomUUID()
        const at = clock()
        const a = await call(step, run, plan.waitMs).catch((err: unknown): StepAnswer => ({ is: 'failed', why: String(err).slice(0, 200) }))
        const ms = clock() - at
        out.steps.push({ step, is: a.is, ms, ...(a.is === 'done' ? { data: a.data } : {}) })
        if (a.is === 'done' || a.is === 'cut') out.ran++
        if (a.is === 'done' && a.more) continue
        if (a.is === 'cut') {
          const noted = await markCut(db, run)
          log.error('ci step cut', { step, ms, noted })
          // Once more, with less to do. Without a mark nothing would be less: the next step.
          if (noted > 0) continue
        } else if (a.is === 'limited') {
          log.warn('ci step not started', { step, ms, why: a.why })
          out.next = nextFrom(step, i > 0)
          break pass
        } else if (a.is === 'failed') {
          log.error('ci step failed', { step, ms, why: a.why })
          out.failed.push({ step, why: a.why })
        } else if (a.is === 'late') log.warn('ci step late', { step, ms })
        break
      }
    }
  } finally {
    await endMark(db, mark, out.next ? { next: out.next } : null)
  }
  log.info('ci-sync pass complete', { ran: out.ran, ms: clock() - began, steps: out.steps, failed: out.failed, next: out.next })
  return out
}

function internal(): { url: string; secret: string } | null {
  if (typeof Deno === 'undefined') return null
  const url = Deno.env.get('SUPABASE_URL')
  const secret = Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  return url && secret ? { url: `${url}/functions/v1`, secret } : null
}

/** What the answer of `ci-step` says about the step. */
export async function readStepAnswer(res: Response): Promise<StepAnswer> {
  if (res.status === 546) return { is: 'cut' }
  if (res.status === 504) return { is: 'late' }
  if (res.status === 429) return { is: 'limited', why: '429' }
  const body = (await res.json().catch(() => null)) as { ok?: boolean; data?: Record<string, unknown> & { more?: boolean; held?: boolean }; error?: { code?: string; message?: string } } | null
  // A self-hosted server has no 546: deploy/edge/main answers 500 with this code when a worker ends early.
  if (body?.error?.code === 'WORKER_FAILED') return { is: 'cut' }
  if (!res.ok || !body?.ok || !body.data) return { is: 'failed', why: `${res.status}${body?.error?.message ? ` ${body.error.message.slice(0, 200)}` : ''}` }
  return body.data.held ? { is: 'held' } : { is: 'done', more: body.data.more === true, data: body.data }
}

export async function callCiStep(step: CiStep, run: string, waitMs: number): Promise<StepAnswer> {
  const to = internal()
  if (!to) return { is: 'failed', why: 'SUPABASE_URL or the internal secret is not set' }
  try {
    const res = await fetch(`${to.url}/ci-step`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${to.secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ step, run }),
      signal: AbortSignal.timeout(waitMs),
    })
    return await readStepAnswer(res)
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    if (name === 'RateLimitError') return { is: 'limited', why: name }
    return name === 'TimeoutError' ? { is: 'late' } : { is: 'failed', why: String(err).slice(0, 200) }
  }
}

/** A large check was just handed over: do its parts now, not at the next pass. Lost calls wait for that one. */
export function askForChecks(): void {
  const to = internal()
  if (!to) return
  runInBackground(
    fetch(`${to.url}/ci-sync`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${to.secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ only: 'checks' }),
    }),
    'checks now',
  )
}
