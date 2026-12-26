/**
 * FILE: apps/admin/src/lib/freshEyes.test.ts
 * PURPOSE: The words and marks of the First-time user test: its states, its computer, its form's rules.
 */

import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FRESH_EYES_GOAL,
  formatSeconds,
  freshEyesGoalForMode,
  goalNeedsAccount,
  isStartUrl,
  lastTestWords,
  plainRunDetail,
  PRE_SIGNUP_FRESH_EYES_GOAL,
  runHeadline,
  runMark,
  runnerFix,
  runnerMessage,
  runNowBlocker,
  runWord,
  stepNotes,
  timeChange,
  tryEnd,
  type FreshEyesStep,
} from './freshEyes'

const RUN = {
  local_run_id: '20261027-210000-ab12',
  status: 'done',
  model: 'grok-4.7-high-fast',
  goal: 'get my first bug explained',
  start_url: 'https://kensaur.us/mushi-mushi/',
  ttfv_seconds: 372,
  steps: 11,
  reached: 2,
  stalled_at: { screen: '/mushi-mushi/admin/onboarding', reason: 'model_gave_up', sessions: 1 },
  findings: [{ fingerprint: 'abcdef0123456789', severity: 'medium', basis: 'measured', summary: 'Setting up needs a terminal at /mushi-mushi/admin/onboarding', sessions: [1, 2] }],
  dry_run: false,
  has_account: true,
  counts: { sessions: 3 },
  started_at: '2026-10-27T21:00:00Z',
  finished_at: '2026-10-27T21:20:00Z',
}

const step = (n: number, over: Partial<FreshEyesStep> = {}): FreshEyesStep => ({
  n,
  action: n === 0 ? 'Open https://kensaur.us/mushi-mushi/' : `Click the button "Next ${n}"`,
  path: '/mushi-mushi/',
  screen: '/mushi-mushi/',
  model_ms: 40_000,
  app_ms: 1500,
  read_ms: n === 0 ? 60_000 : 0,
  outcome: 'ok',
  note: null,
  opinion: null,
  backtrack: false,
  dead_end: false,
  requirements: [],
  signals: [],
  shot: `s1-step0${n}.png`,
  ...over,
})

describe('freshEyes helpers', () => {
  it('format durations people read', () => {
    expect(formatSeconds(null)).toBe('not reached')
    expect(formatSeconds(45)).toBe('45 s')
    expect(formatSeconds(360)).toBe('6 min')
    expect(formatSeconds(3780)).toBe('1 h 3 min')
  })

  it('summarize a test in one line, waiting and stopped ones too', () => {
    expect(runHeadline(RUN as never)).toBe('2 of 3 reached the goal · 6 min 12 s · 11 steps')
    expect(runHeadline({ ...RUN, reached: 0, stalled_at: { screen: '/x', reason: 'signup_wall', sessions: 3 } } as never)).toBe('Stalled at /x: needs an account to go on')
    expect(runHeadline({ ...RUN, dry_run: true, reached: 0, stalled_at: { screen: '/signup', reason: 'signup_wall', sessions: 1 } } as never)).toBe('Stopped at the sign-up page (/signup), as far as looking around goes')
    expect(freshEyesGoalForMode('look', DEFAULT_FRESH_EYES_GOAL)).toBe(PRE_SIGNUP_FRESH_EYES_GOAL)
    expect(freshEyesGoalForMode('file', DEFAULT_FRESH_EYES_GOAL)).toBe(PRE_SIGNUP_FRESH_EYES_GOAL)
    expect(freshEyesGoalForMode('account', DEFAULT_FRESH_EYES_GOAL)).toBe(DEFAULT_FRESH_EYES_GOAL)
    expect(freshEyesGoalForMode('account', PRE_SIGNUP_FRESH_EYES_GOAL)).toBe(DEFAULT_FRESH_EYES_GOAL)
    expect(freshEyesGoalForMode('look', 'get my first bug explained')).toBe('get my first bug explained')
    expect(runHeadline({ ...RUN, status: 'queued' } as never)).toBe('Waiting for your computer')
    expect(runHeadline({ ...RUN, status: 'stopped', detail: 'Cancelled before a computer started it.' } as never)).toBe('Cancelled before a computer started it.')
  })

  it('say what a computer can do in plain words', () => {
    const now = Date.parse('2026-10-28T12:00:00Z')
    expect(runnerMessage({ state: 'offline', hostname: 'alienware', lastSeenAt: '2026-10-28T09:00:00Z' }, now)).toMatchObject({ canRun: false, setup: 'workers', text: expect.stringContaining('alienware is offline (last seen 3 h ago)') })
    expect(runnerMessage({ state: 'busy', hostname: 'alienware', lastSeenAt: null }, now)).toMatchObject({ canRun: true })
    expect(runnerMessage(null, now)).toMatchObject({ canRun: true, setup: null })
    expect(runnerMessage({ state: 'paused', hostname: 'alienware', lastSeenAt: null }, now).setup).toBe('workers')
  })

  it('say why Run now is off: the computer first, then the start page, then the goal', () => {
    const ok = { runnerCanRun: true, runnerSetup: null, url: 'https://glot.it', goal: 'sign up' } as const
    expect(runNowBlocker(ok)).toBeNull()
    expect(runNowBlocker({ ...ok, runnerCanRun: false, runnerSetup: 'install', url: '' })).toBe('Get your computer ready first (above).')
    expect(runNowBlocker({ ...ok, url: '' })).toBe('Add a start page.')
    expect(runNowBlocker({ ...ok, url: 'ftp://x' })).toContain('https://')
    expect(runNowBlocker({ ...ok, goal: '  ' })).toContain('came to do')
  })

  it('will not run a goal that needs an account in a mode that stops at the sign-up page (Screens check 2026-12-04)', () => {
    const ok = { runnerCanRun: true, runnerSetup: null, url: 'https://glot.it' } as const
    const goal = 'sign up for Mushi Mushi and get to the first plain-English diagnosis of a bug report'
    expect(runNowBlocker({ ...ok, goal, mode: 'look' })).toContain('needs an account')
    expect(runNowBlocker({ ...ok, goal, mode: 'file' })).toContain('needs an account')
    expect(runNowBlocker({ ...ok, goal, mode: 'account' })).toBeNull()
    expect(runNowBlocker({ ...ok, goal: PRE_SIGNUP_FRESH_EYES_GOAL, mode: 'look' })).toBeNull()
    expect(goalNeedsAccount('Log in and open the dashboard')).toBe(true)
    expect(goalNeedsAccount('find the pricing page')).toBe(false)
    expect(goalNeedsAccount('read the sign-up terms')).toBe(true)
  })

  it('take only http(s) start pages and keep the trend to time', () => {
    expect(isStartUrl('https://glot.it')).toBe(true)
    expect(isStartUrl('javascript:alert(1)')).toBe(false)
    expect(isStartUrl('https://u:p@glot.it')).toBe(false)
    expect(stepNotes({ ...step(1), outcome: 'refused', note: 'refused: "Upgrade" reads as destructive' })).toEqual(['refused: "Upgrade" reads as destructive'])
  })

  it('say how a try ended, and never count a look around that stops at sign-up as a failure', () => {
    const s = { index: 1, outcome: 'reached', stall: null, ttfv_seconds: 86, app_seconds: 0, read_seconds: 0, model_seconds: 0, backtracks: 0, steps: [] } as const
    const stuck = { ...s, outcome: 'stalled', ttfv_seconds: null, stall: { step: 4, screen: '/sign-up', reason: 'signup_wall', detail: '' } } as const
    expect(tryEnd({ ...s, steps: [] }, false)).toEqual({ status: 'passed', words: 'Reached the goal in 1 min 26 s' })
    expect(tryEnd({ ...s, steps: [], ttfv_seconds: null }, false).words).toBe('Reached the goal, time not measured')
    expect(tryEnd({ ...stuck, steps: [] }, false)).toEqual({ status: 'failed', words: 'Stopped at step 4' })
    expect(tryEnd({ ...stuck, steps: [] }, true)).toEqual({ status: 'idle', words: 'Ended at sign-up' })
  })

  it('compare the time with the test before it, leaving out look-arounds and tests that did not get there', () => {
    expect(timeChange([{ ttfv_seconds: 86, dry_run: false }, { ttfv_seconds: 9, dry_run: true }, { ttfv_seconds: null, dry_run: false }, { ttfv_seconds: 74, dry_run: false }])).toBe('12 s slower than the time before')
    expect(timeChange([{ ttfv_seconds: 60, dry_run: false }, { ttfv_seconds: 74, dry_run: false }])).toBe('14 s faster than the time before')
    expect(timeChange([{ ttfv_seconds: 60, dry_run: false }])).toBeNull()
  })

  it('give the one command that starts a computer, per state', () => {
    expect(runnerFix({ state: 'offline', hostname: 'alienware', lastSeenAt: null })).toEqual({ command: 'mushi work --daemon', after: 'Run it on alienware.' })
    expect(runnerFix({ state: 'none', hostname: null, lastSeenAt: null })!.command).toBe('mushi worker install')
    // An old one has WorkerUpdateHint; paused is a switch in Workers; ready and busy need nothing; unknown is not a guess.
    expect(runnerFix({ state: 'outdated', hostname: 'alienware', lastSeenAt: null })).toBeNull()
    expect(runnerFix({ state: 'paused', hostname: 'alienware', lastSeenAt: null })).toBeNull()
    expect(runnerFix({ state: 'ready', hostname: 'alienware', lastSeenAt: null })).toBeNull()
    expect(runnerFix(null)).toBeNull()
  })

  it('mark each test by how it ended', () => {
    expect(runMark({ status: 'queued', reached: null, dry_run: false, stalled_at: null })).toBe('waiting')
    expect(runMark({ status: 'running', reached: null, dry_run: false, stalled_at: null })).toBe('running')
    expect(runMark({ status: 'failed', reached: null, dry_run: false, stalled_at: null })).toBe('failed')
    expect(runMark({ status: 'stopped', reached: null, dry_run: false, stalled_at: null })).toBe('cancelled')
    expect(runMark({ status: 'done', reached: 1, dry_run: false, stalled_at: null })).toBe('passed')
    expect(runMark({ status: 'done', reached: 0, dry_run: false, stalled_at: { screen: '/x', reason: 'dead_end', sessions: 3 } })).toBe('failed')
    // A look-around test stops at sign-up by design: no verdict. An error on the way is still a failure.
    expect(runMark({ status: 'done', reached: 0, dry_run: true, stalled_at: { screen: '/signup', reason: 'signup_wall', sessions: 3 } })).toBe('idle')
    expect(runMark({ status: 'done', reached: 0, dry_run: true, stalled_at: { screen: '/x', reason: 'error', sessions: 1 } })).toBe('failed')
  })

  it('say each end in a word or two, beside its mark', () => {
    const r = { reached: 0, dry_run: false, stalled_at: null } as const
    expect(runWord({ ...r, status: 'queued' })).toBe('Waiting')
    expect(runWord({ ...r, status: 'running' })).toBe('Running')
    expect(runWord({ ...r, status: 'failed' })).toBe('Did not run')
    expect(runWord({ ...r, status: 'stopped' })).toBe('Stopped')
    expect(runWord({ ...r, status: 'done', reached: 1 })).toBe('Reached the goal')
    expect(runWord({ ...r, status: 'done', stalled_at: { screen: '/x', reason: 'dead_end', sessions: 3 } })).toBe('Got stuck')
    expect(runWord({ ...r, status: 'done', dry_run: true, stalled_at: { screen: '/signup', reason: 'signup_wall', sessions: 3 } })).toBe('Ended at sign-up')
  })

  it('lead with how the last test went', () => {
    expect(lastTestWords(null)).toMatch(/^No finished test yet/)
    expect(lastTestWords(RUN as never)).toBe('2 of 3 visitors reached the goal in the last test.')
    expect(lastTestWords({ ...RUN, reached: 3 } as never)).toBe('Every visitor reached the goal in the last test.')
    expect(lastTestWords({ ...RUN, reached: 0 } as never)).toContain('stuck at /mushi-mushi/admin/onboarding')
  })

  it('say in words that a command is missing on the computer', () => {
    const detail = 'mushi-ux could not start on this computer: spawn npx ENOENT'
    expect(plainRunDetail(detail)).toBe('mushi-ux could not start on this computer: the npx command was not found on that computer (install Node.js 20 or newer there, then try again)')
    expect(runHeadline({ ...RUN, status: 'failed', counts: null, detail } as never)).toBe(plainRunDetail(detail))
  })
})
