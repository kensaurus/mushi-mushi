/**
 * FILE: apps/admin/src/lib/freshEyes.ts
 * PURPOSE: Types and wording for the First-time user test page (fresh-eyes
 *          runs, ADR 0053 and its 2026-10-28 amendment): a first-time visitor
 *          tries one goal and the time it takes. Run now queues a test that
 *          a computer of the user's runs; the page says plainly when none can.
 *          A test can play one of the app's personas (ADR 0073, lib/personas.ts).
 *          Look around and "file what stops them" both stop at the sign-up
 *          page, so the untouched default task for those modes is a visit
 *          that can finish there. Signing up with a test account keeps the
 *          signup task, which that mode can attempt.
 */

import type { PersonaFields } from './personas'
import { cliCommand } from './cliSetupCommands'

/** A persona as the test page reads it (GET …/fresh-eyes `personas`): the saved fields, no brief. */
export type FreshEyesPersona = PersonaFields & { id: string }

export type FreshEyesStallReason = 'signup_wall' | 'captcha' | 'external' | 'dead_end' | 'blocked' | 'error' | 'model_gave_up' | 'model_unavailable' | 'out_of_steps' | 'unverified'

export interface FreshEyesStep {
  n: number
  action: string
  path: string
  screen: string
  model_ms: number
  app_ms: number
  read_ms: number
  outcome: 'ok' | 'refused' | 'failed' | 'blocked' | 'left-app' | 'terminal'
  note: string | null
  opinion: { category: string; why: string } | null
  backtrack: boolean
  dead_end: boolean
  requirements: string[]
  signals: string[]
  shot: string | null
  /** The wait hit its cap (the page kept a loading sign): the time is the cap, not the app's. */
  capped?: boolean
}

export interface FreshEyesSession {
  index: number
  outcome: 'reached' | 'stalled'
  stall: { step: number; screen: string; reason: FreshEyesStallReason; detail: string } | null
  ttfv_seconds: number | null
  app_seconds: number
  read_seconds: number
  model_seconds: number
  backtracks: number
  steps: FreshEyesStep[]
}

interface FreshEyesFindingSummary {
  fingerprint: string
  severity: 'high' | 'medium' | 'low'
  basis: 'measured' | 'opinion'
  summary: string
  sessions: number[]
}

type FreshEyesRunStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped'

export interface FreshEyesRunListItem {
  local_run_id: string
  status: FreshEyesRunStatus
  model: string | null
  goal: string | null
  start_url: string | null
  ttfv_seconds: number | null
  steps: number | null
  reached: number | null
  stalled_at: { screen: string; reason: FreshEyesStallReason; sessions: number } | null
  findings: FreshEyesFindingSummary[] | null
  dry_run: boolean | null
  has_account: boolean | null
  counts: { sessions?: number } | null
  started_at: string
  finished_at: string | null
  /** Why a queued or worker-run test failed or stopped, in plain words. */
  detail?: string | null
  sessions_requested?: number | null
  /** The persona the test played; null for a plain first-time visitor. */
  persona_id?: string | null
}

/** Whether a computer of the user's can take a test now (server: freshEyesRunner). */
export interface FreshEyesRunner {
  state: 'ready' | 'busy' | 'paused' | 'outdated' | 'offline' | 'none'
  hostname: string | null
  lastSeenAt: string | null
  /** The computer's platform from its heartbeat ('linux' | 'wsl2' | 'macos' | 'windows'): picks the update command. */
  platform?: string | null
}

export interface FreshEyesListData {
  runs: FreshEyesRunListItem[]
  trend: FreshEyesTrendPoint[]
  defaults?: { url: string | null; urlSource: string | null; goal: string; sessions: number }
  /** The app turned test accounts on and the caller may grant them (an owner or admin, in the console). */
  canUseTestAccount?: boolean
  /** How the app makes test accounts, and why they are not offered (null when they are). */
  testAccounts?: { mode: 'off' | 'mushi' | 'hook'; unavailable: string | null }
  /** The personas a test can play, oldest first. */
  personas?: FreshEyesPersona[]
  /** null: Mushi could not read the computers just now. */
  runner?: FreshEyesRunner | null
}

interface FreshEyesTrendPoint {
  metric_name: 'fresh_eyes.ttfv_seconds' | 'fresh_eyes.steps'
  dimension: string
  value: number
  ts: string
}

export interface FreshEyesRunDetail {
  run: FreshEyesRunListItem & { timeline: FreshEyesSession[] | null }
  shots: Record<string, string>
  reports: Array<{ id: string; title: string; status: string; severity: string | null; created_at: string }>
}

/** The server's default task (fresh-eyes-queue.ts DEFAULT_FRESH_EYES_GOAL). */
export const DEFAULT_FRESH_EYES_GOAL = 'sign up and start using the app'
/**
 * What a visitor can finish when the run stops at the sign-up page.
 * Look around and "file what stops them" both stop there.
 */
export const PRE_SIGNUP_FRESH_EYES_GOAL = 'see what the app does and find where to start'

export type FreshEyesRunMode = 'look' | 'file' | 'account'

/**
 * The task the form shows for a mode, until the person types their own.
 * A mode that stops at the sign-up page does not ask the visitor to sign up
 * and use the app. A custom goal, including a persona's, is kept.
 */
export function freshEyesGoalForMode(mode: FreshEyesRunMode, goal: string): string {
  const text = goal.trim()
  if (mode === 'account') {
    if (!text || text === PRE_SIGNUP_FRESH_EYES_GOAL) return DEFAULT_FRESH_EYES_GOAL
    return text
  }
  if (!text || text === DEFAULT_FRESH_EYES_GOAL) return PRE_SIGNUP_FRESH_EYES_GOAL
  return text
}

export const STALL_LABEL: Record<FreshEyesStallReason, string> = {
  signup_wall: 'Needs an account to go on',
  captcha: 'Stopped by a captcha',
  external: 'Needs something outside the app',
  dead_end: 'Dead end: no way forward',
  blocked: 'A refused request',
  error: 'An error stopped it',
  model_gave_up: 'Did not know what to do next',
  model_unavailable: 'The model did not answer (not your app)',
  out_of_steps: 'Ran out of steps',
  unverified: 'Not verified: nothing proved the goal',
}

/** "6 min 12 s", "45 s", "1 h 3 min". */
export function formatSeconds(s: number | null | undefined): string {
  if (s == null || !Number.isFinite(s)) return 'not reached'
  const total = Math.round(s)
  if (total < 60) return `${total} s`
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const sec = total % 60
  if (h) return `${h} h ${m} min`
  return sec ? `${m} min ${sec} s` : `${m} min`
}

/** The run in one line: how many sessions got there, how long, how many steps. */
export function runHeadline(r: Pick<FreshEyesRunListItem, 'reached' | 'counts' | 'ttfv_seconds' | 'steps' | 'stalled_at' | 'status' | 'detail' | 'dry_run'>): string {
  const sessions = r.counts?.sessions ?? 0
  if (r.status === 'queued') return 'Waiting for your computer'
  if (r.status === 'running') return 'Running on your computer'
  if (r.status === 'stopped') return r.detail ?? 'Stopped'
  if (r.status === 'failed' && !r.counts?.sessions) return r.detail ? plainRunDetail(r.detail) : 'Failed before it started'
  if ((r.reached ?? 0) > 0) return `${r.reached} of ${sessions} reached the goal · ${formatSeconds(r.ttfv_seconds)} · ${r.steps ?? 0} steps`
  // Looking around stops at the sign-up page on purpose: that is the end of the visit, not a failed signup.
  if (r.dry_run && r.stalled_at?.reason === 'signup_wall') return `Stopped at the sign-up page (${r.stalled_at.screen}), as far as looking around goes`
  if (r.stalled_at) return `Stalled at ${r.stalled_at.screen}: ${STALL_LABEL[r.stalled_at.reason].toLowerCase()}`
  return `None of ${sessions} reached the goal`
}

/** What a step cost the visitor: the app's wait and the reading, never the model's own thinking. */
export function stepSeconds(st: Pick<FreshEyesStep, 'app_ms' | 'read_ms'>): number {
  return (st.app_ms + st.read_ms) / 1000
}

/** How one visitor's try ended, as a mark and in a few words. */
export function tryEnd(s: FreshEyesSession, lookAround: boolean): { status: 'passed' | 'failed' | 'idle'; words: string } {
  if (s.outcome === 'reached') return { status: 'passed', words: s.ttfv_seconds == null ? 'Reached the goal, time not measured' : `Reached the goal in ${formatSeconds(s.ttfv_seconds)}` }
  if (lookAround && s.stall?.reason === 'signup_wall') return { status: 'idle', words: 'Ended at sign-up' }
  return { status: 'failed', words: s.stall ? `Stopped at step ${s.stall.step}` : 'Got stuck' }
}

/** The last test's time against the one before it; null without two. */
export function timeChange(runs: readonly Pick<FreshEyesRunListItem, 'ttfv_seconds' | 'dry_run'>[]): string | null {
  const [now, before] = runs.filter((r) => !r.dry_run && r.ttfv_seconds != null).map((r) => Math.round(r.ttfv_seconds!))
  if (now === undefined || before === undefined) return null
  return now === before ? 'as long as the time before' : `${formatSeconds(Math.abs(now - before))} ${now < before ? 'faster' : 'slower'} than the time before`
}

/**
 * What the Run now card says about the user's computers: a plain sentence,
 * whether Run now can work, and the one thing to do when it cannot.
 */
export function runnerMessage(r: FreshEyesRunner | null | undefined, now: number = Date.now()): { tone: 'ok' | 'info' | 'warn'; text: string; canRun: boolean; setup: 'install' | 'workers' | 'update' | null } {
  const host = r?.hostname ? r.hostname : 'your computer'
  if (r == null) return { tone: 'info', text: 'Mushi Mushi could not check your computers just now. You can still press Run now.', canRun: true, setup: null }
  switch (r.state) {
    case 'ready':
      return { tone: 'ok', text: `${host} runs it. It takes about 10 to 30 minutes, and this page updates by itself.`, canRun: true, setup: null }
    case 'busy':
      return { tone: 'info', text: `${host} is busy with another job. The test starts when that job ends.`, canRun: true, setup: null }
    case 'paused':
      return { tone: 'warn', text: `Every lane for this app on ${host} is paused or only fixes review findings. Turn one back on to run the test.`, canRun: false, setup: 'workers' }
    case 'outdated':
      return { tone: 'warn', text: `The Mushi Mushi on ${host} is too old to run this test. Update it there.`, canRun: false, setup: 'update' }
    case 'offline':
      return { tone: 'warn', text: `${host} is offline${r.lastSeenAt ? ` (last seen ${agoText(r.lastSeenAt, now)})` : ''}. Turn it on, or start the worker on it, to run the test.`, canRun: false, setup: 'workers' }
    case 'none':
      // Never set up is a first step, not a warning (round-2 sweep 2026-11-18).
      return { tone: 'info', text: 'The test runs on your computer, where its browser and AI run. Install the Mushi Mushi worker there once:', canRun: false, setup: 'install' }
  }
}

/**
 * Step 1's state as a mark, so "Finish step 1 first." points at something that says done or
 * not done (2026-11-19: the step had no mark while Run now was greyed out for it).
 */
export function runnerMark(r: FreshEyesRunner | null | undefined): { status: 'passed' | 'running' | 'waiting' | 'idle'; label: string } {
  const host = r?.hostname ? r.hostname : 'Your computer'
  if (r == null) return { status: 'idle', label: 'Not checked' }
  switch (r.state) {
    case 'ready':
      return { status: 'passed', label: `${host} online` }
    case 'busy':
      return { status: 'running', label: `${host} busy` }
    case 'paused':
      return { status: 'waiting', label: 'Lanes paused' }
    case 'outdated':
      return { status: 'waiting', label: 'Worker out of date' }
    case 'offline':
      return { status: 'waiting', label: `${host} offline` }
    case 'none':
      return { status: 'idle', label: 'No worker online' }
  }
}

/**
 * The one command that starts a computer that cannot run the test (2026-11-19: "alienwarex16 offline"
 * blocked Run now with no command to copy). Null when it can run it, when the fix is a switch in
 * Workers (paused), and for an old one: WorkerUpdateHint has that command and its docs.
 */
export function runnerFix(r: FreshEyesRunner | null | undefined): { command: string; after: string | null } | null {
  if (r?.state === 'offline') return { command: 'mushi work --daemon', after: `Run it on ${r.hostname ?? 'your computer'}.` }
  if (r?.state === 'none') return { command: cliCommand('mushi worker install'), after: null }
  return null
}

/** A test in the history as one state mark: reached ✓, stalled ✕, running ●, waiting ◷, stopped ⊘. */
export function runMark(r: Pick<FreshEyesRunListItem, 'status' | 'reached' | 'dry_run' | 'stalled_at'>): 'passed' | 'failed' | 'running' | 'waiting' | 'cancelled' | 'idle' {
  switch (r.status) {
    case 'queued':
      return 'waiting'
    case 'running':
      return 'running'
    case 'failed':
      return 'failed'
    case 'stopped':
      return 'cancelled'
    case 'done':
      if ((r.reached ?? 0) > 0) return 'passed'
      // A look-around test stops at the sign-up page by design: no verdict, not a failure.
      if (r.dry_run && (!r.stalled_at || r.stalled_at.reason === 'signup_wall')) return 'idle'
      return 'failed'
  }
}

/** The mark in one or two words, beside it. */
export function runWord(r: Pick<FreshEyesRunListItem, 'status' | 'reached' | 'dry_run' | 'stalled_at'>): string {
  switch (runMark(r)) {
    case 'waiting':
      return 'Waiting'
    case 'running':
      return 'Running'
    case 'cancelled':
      return 'Stopped'
    case 'passed':
      return 'Reached the goal'
    case 'idle':
      return 'Ended at sign-up'
    case 'failed':
      return r.status === 'failed' ? 'Did not run' : 'Got stuck'
  }
}

/** The page's lead: how the last finished test went. The computer and its fix stand under it. */
export function lastTestWords(latest: Pick<FreshEyesRunListItem, 'reached' | 'counts' | 'stalled_at'> | null): string {
  if (!latest) return 'No finished test yet. Run one to see where a new visitor gets stuck.'
  const sessions = latest.counts?.sessions ?? 0
  const reached = latest.reached ?? 0
  if (reached === 0) {
    return latest.stalled_at
      ? `No visitor reached the goal in the last test: stuck at ${latest.stalled_at.screen} (${STALL_LABEL[latest.stalled_at.reason].toLowerCase()}).`
      : 'No visitor reached the goal in the last test.'
  }
  return reached < sessions ? `${reached} of ${sessions} visitors reached the goal in the last test.` : 'Every visitor reached the goal in the last test.'
}

/**
 * A worker's error in words (consistency pass 2026-12-06): "spawn npx ENOENT" is Node saying the command
 * is not installed on that computer.
 */
export function plainRunDetail(detail: string): string {
  return detail.replace(/:?\s*spawn (\S+) ENOENT/, (_m, cmd: string) => `: the ${cmd} command was not found on that computer (install Node.js 20 or newer there, then try again)`)
}

function agoText(iso: string, now: number): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000))
  if (!Number.isFinite(min)) return 'a while ago'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
}

/**
 * Why Run now is off, in one short line, or null when it can run (2026-11-18
 * sweep: the button was disabled with no reason). The computer comes first:
 * without one, fixing the fields would not help.
 */
/**
 * True when a goal asks the visitor to sign up or sign in. A mode that stops
 * at the sign-up page cannot finish it (Screens check 2026-12-04: "sign up
 * … and get to the first diagnosis" ran as a look-around and stopped there).
 */
export function goalNeedsAccount(goal: string): boolean {
  return /\b(sign(?:ing|s)?[ -]?up|create (?:an |your |a new )?account|register|log(?:ging)?[ -]?in|sign(?:ing)?[ -]?in)\b/i.test(goal)
}

export function runNowBlocker(input: { runnerCanRun: boolean; runnerSetup: 'install' | 'workers' | 'update' | null; url: string; goal: string; mode?: FreshEyesRunMode }): string | null {
  // The computer's state and its fix lead the form; the button only points at them, so the
  // instruction is not said twice (round-2 sweep 2026-11-18).
  if (!input.runnerCanRun) return 'Get your computer ready first (above).'
  if (!input.url.trim()) return 'Add a start page.'
  if (!isStartUrl(input.url)) return 'Use a start page that starts with https://'
  const goal = input.goal.trim()
  if (!goal) return 'Say what a new visitor came to do.'
  if (goal.length > 300) return 'Keep the goal under 300 characters.'
  if (input.mode && input.mode !== 'account' && goalNeedsAccount(goal)) {
    return 'This goal needs an account, and this mode stops at the sign-up page. Pick the mode that signs up with a test account, or use a goal a signed-out visitor can reach.'
  }
  return null
}

/** True for an http(s) address the server will take as a start page. */
export function isStartUrl(value: string): boolean {
  try {
    const u = new URL(value.trim())
    return (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname && !u.username && !u.password
  } catch {
    return false
  }
}

/** What a step's notes say, in plain words. */
export function stepNotes(st: FreshEyesStep): string[] {
  const out: string[] = []
  if (st.outcome === 'refused' || st.outcome === 'blocked' || st.outcome === 'failed') out.push(st.note ?? st.outcome)
  if (st.outcome === 'left-app') out.push(st.note ?? 'Left the app, came back')
  if (st.outcome === 'ok' && st.note?.startsWith('opened a new window')) out.push(st.note)
  if (st.capped && st.outcome === 'ok') out.push('The page kept showing a loading sign, so this is the 20 s limit, not the real wait')
  if (st.outcome === 'terminal' && st.note) out.push(st.note)
  if (st.backtrack) out.push('Went back')
  if (st.dead_end) out.push('Dead end')
  for (const r of st.requirements) out.push(`Needs ${REQUIREMENT_LABEL[r] ?? r}`)
  if (st.signals.length) out.push(`Errors: ${st.signals.join(', ')}`)
  if (st.opinion) out.push(`Felt ${st.opinion.category.replace(/_/g, ' ')}${st.opinion.why ? `: ${st.opinion.why}` : ''}`)
  return out
}

const REQUIREMENT_LABEL: Record<string, string> = {
  inbox: 'an email inbox',
  api_key: 'an API key',
  terminal: 'a terminal',
  third_party_account: 'another account',
}
