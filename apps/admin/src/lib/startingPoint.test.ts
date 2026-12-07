/**
 * @vitest-environment jsdom
 */
/**
 * The starting point (ADR 0128): six goals, kept in `mushi_goal` user metadata and in this
 * browser; a preference, so a bad value reads as nothing. The suggestion from the sign-up is only
 * a suggestion. A failed account write is reported (the ring-0 promotion counts them).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  updateUser: vi.fn(),
  captureMessage: vi.fn(),
  trackSelf: vi.fn(),
}))
vi.mock('./supabase', () => ({ supabase: { auth: { updateUser: mocks.updateUser } } }))
vi.mock('@sentry/react', () => ({ captureMessage: mocks.captureMessage }))
vi.mock('./track', () => ({ trackSelf: mocks.trackSelf }))

import {
  GOAL_IDS,
  GOAL_OPTIONS,
  goalOfMeta,
  parseGoal,
  rememberStartingPointFlag,
  resetStartingPointCache,
  setStartingPoint,
  suggestStartingPoint,
  syncStartingPointFromAccount,
} from './startingPoint'

beforeEach(() => {
  window.localStorage.clear()
  resetStartingPointCache()
  mocks.updateUser.mockReset().mockResolvedValue({ error: null })
  mocks.captureMessage.mockReset()
  mocks.trackSelf.mockReset()
})
afterEach(() => window.localStorage.clear())

describe('the goals', () => {
  it('are six, each with one answer in the question', () => {
    expect(GOAL_IDS).toEqual(['web', 'pr_check', 'mobile', 'agent', 'self_host', 'explore'])
    expect(GOAL_OPTIONS.map((o) => o.id)).toEqual([...GOAL_IDS])
  })

  it('read nothing from a value that is not one of them', () => {
    expect(parseGoal('agent')).toBe('agent')
    expect(parseGoal('admin')).toBeNull()
    expect(parseGoal(undefined)).toBeNull()
    expect(goalOfMeta({ id: 'pr_check', at: 'x', from: 'home', v: 1 })).toBe('pr_check')
    expect(goalOfMeta({ id: 'billing_owner' })).toBeNull()
    expect(goalOfMeta('web')).toBeNull()
  })
})

describe('suggestStartingPoint', () => {
  it('suggests from the sign-up answer, its ?src= and a claimed site check', () => {
    expect(suggestStartingPoint({ signup_source: 'claude_code' })).toBe('agent')
    expect(suggestStartingPoint({ signup_source: 'cursor_directory' })).toBe('agent')
    expect(suggestStartingPoint({ signup_source: 'lovable_bolt' })).toBe('web')
    expect(suggestStartingPoint({ signup_check_id: 'abc123' })).toBe('web')
    expect(suggestStartingPoint({ signup_src: 'docs-quickstart-mcp' })).toBe('agent')
    expect(suggestStartingPoint({ signup_src: 'docs-expo' })).toBe('mobile')
    expect(suggestStartingPoint({ signup_src: 'self-hosting' })).toBe('self_host')
  })

  it('suggests nothing when the sign-up said nothing about the job', () => {
    expect(suggestStartingPoint({ signup_source: 'hn' })).toBeNull()
    expect(suggestStartingPoint(null)).toBeNull()
  })
})

describe('setStartingPoint', () => {
  it('keeps the goal here and in the account, as { id, at, from, v: 1 }, and says it was chosen', async () => {
    expect(await setStartingPoint('pr_check', 'first_run', true)).toBe(true)
    expect(window.localStorage.getItem('mushi:starting-point')).toBe('pr_check')
    const data = mocks.updateUser.mock.calls[0]![0].data
    expect(data.mushi_goal).toMatchObject({ id: 'pr_check', from: 'first_run', v: 1 })
    expect(typeof data.mushi_goal.at).toBe('string')
    expect(mocks.trackSelf).toHaveBeenCalledWith('starting_point_chosen', { goal: 'pr_check', from: 'first_run', suggested: true })
  })

  it('reports a failed account write and keeps the browser choice', async () => {
    mocks.updateUser.mockResolvedValue({ error: new Error('network') })
    expect(await setStartingPoint('agent', 'home')).toBe(false)
    expect(window.localStorage.getItem('mushi:starting-point')).toBe('agent')
    expect(mocks.captureMessage).toHaveBeenCalledWith('starting point: metadata write failed', expect.objectContaining({ level: 'warning' }))
  })
})

describe('syncStartingPointFromAccount', () => {
  it("takes the account's goal over this browser's, and ignores a bad one", () => {
    window.localStorage.setItem('mushi:starting-point', 'web')
    resetStartingPointCache()
    syncStartingPointFromAccount({ id: 'mobile', at: 'x', from: 'settings', v: 1 })
    expect(window.localStorage.getItem('mushi:starting-point')).toBe('mobile')
    syncStartingPointFromAccount({ id: 'nope' })
    expect(window.localStorage.getItem('mushi:starting-point')).toBe('mobile')
  })
})

describe('rememberStartingPointFlag', () => {
  it("keeps Home's answer per app for the pages that do not read Home", () => {
    rememberStartingPointFlag('p1', true)
    rememberStartingPointFlag('p2', false)
    expect(JSON.parse(window.localStorage.getItem('mushi:starting-point-apps')!)).toEqual({ p1: true, p2: false })
  })
})

// ADR 0128 rollout: the preview walk is for dev builds only. A production build (DEV false) never
// asks the question or follows the answer because of `?starting-point=preview`.
describe('startingPointPreview', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    window.sessionStorage.clear()
  })

  it('turns on for the session in a dev build', async () => {
    vi.stubEnv('DEV', true)
    const { startingPointPreview } = await import('./startingPoint')
    expect(startingPointPreview('?starting-point=preview')).toBe(true)
    expect(startingPointPreview('')).toBe(true)
  })

  it('is ignored by a production build, even with the param and a session left from dev', async () => {
    vi.stubEnv('DEV', false)
    vi.stubEnv('PROD', true)
    window.sessionStorage.setItem('mushi:starting-point-preview', '1')
    const { startingPointPreview } = await import('./startingPoint')
    expect(startingPointPreview('?starting-point=preview')).toBe(false)
    expect(startingPointPreview('')).toBe(false)
  })
})
