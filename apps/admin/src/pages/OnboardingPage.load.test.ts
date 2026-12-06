/**
 * @vitest-environment jsdom
 *
 * UW-5 (user walk, 2026-12-06): a background refresh of /onboarding timed out and the whole loaded
 * page (the sample diagnosis and the install card) turned into "The server took too long to answer
 * [Retry]". A failed read replaces the page only when nothing has loaded yet.
 */
import { describe, expect, it } from 'vitest'
import { onboardingLoadOutcome } from './OnboardingPage'

describe('onboardingLoadOutcome', () => {
  it('nothing loaded yet: the error is the page', () => {
    expect(onboardingLoadOutcome({ setupError: 'TIMEOUT', hasSetup: false, statsError: null, hasStats: false })).toEqual({ kind: 'setup-error' })
    expect(onboardingLoadOutcome({ setupError: null, hasSetup: true, statsError: 'TIMEOUT', hasStats: false })).toEqual({ kind: 'stats-error' })
  })

  it('data on screen: a failed refresh is one stale-data line, the page stays', () => {
    expect(onboardingLoadOutcome({ setupError: 'TIMEOUT', hasSetup: true, statsError: null, hasStats: true })).toEqual({ kind: 'stale', error: 'TIMEOUT' })
    expect(onboardingLoadOutcome({ setupError: null, hasSetup: true, statsError: 'TIMEOUT', hasStats: true })).toEqual({ kind: 'stale', error: 'TIMEOUT' })
    expect(onboardingLoadOutcome({ setupError: null, hasSetup: true, statsError: null, hasStats: true })).toEqual({ kind: 'ok' })
  })
})
