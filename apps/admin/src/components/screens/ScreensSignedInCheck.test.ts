/**
 * FILE: ScreensSignedInCheck.test.ts
 * PURPOSE: "Check signed-in pages" (ADR 0110) says the one thing missing with
 *          the place that fixes it, and the newest check in one line.
 */

import { describe, expect, it } from 'vitest'
import { signedInView, type SignedInState } from './ScreensSignedInCheck'

const base: SignedInState = {
  address: 'https://app.example.com/',
  runner: { state: 'ready', hostname: 'k', line: 'Your computer k opens the pages in its own browser.' },
  account: { signsIn: true, why: null },
  newest: null,
}

describe('signedInView', () => {
  it('can start when the app has an address and a computer that takes it', () => {
    expect(signedInView(base, 'p1')).toEqual({ blocker: null, status: null, running: false, computer: 'Your computer k opens the pages in its own browser.' })
    expect(signedInView({ ...base, runner: { ...base.runner!, state: 'busy' } }, 'p1').blocker).toBeNull()
  })

  it('asks for the address first, on Settings', () => {
    expect(signedInView({ ...base, address: null }, 'p1').blocker).toEqual({ text: "Save your app's web address first.", fixLabel: 'Open Settings', fixTo: '/settings?tab=general&project=p1' })
  })

  it("says what is wrong with the computer in the server's words, with Workers to fix it", () => {
    const v = signedInView({ ...base, runner: { state: 'outdated', hostname: 'k', line: 'Update the Mushi CLI on k (npm i -g @mushi-mushi/cli@latest), then restart the worker.' } }, 'p1')
    expect(v.blocker).toEqual({ text: 'Update the Mushi CLI on k (npm i -g @mushi-mushi/cli@latest), then restart the worker.', fixLabel: 'Open Workers', fixTo: '/pipeline?tab=workers&project=p1' })
    // Said once, as the blocker, never again as a fact above it (yen-yen 2026-12-05).
    expect(v.computer).toBeNull()
    const none = signedInView({ ...base, runner: { state: 'none', hostname: null, line: 'No worker for this app. Set one up on Pipeline, Workers: the check runs on a computer of yours.' } }, 'p1')
    expect([none.computer, none.blocker?.text]).toEqual([null, 'No worker for this app. Set one up on Pipeline, Workers: the check runs on a computer of yours.'])
    // With no address, the address is the blocker and the computer stays a fact.
    expect(signedInView({ ...base, address: null, runner: { state: 'none', hostname: null, line: 'No worker for this app.' } }, 'p1').computer).toBe('No worker for this app.')
  })

  it('follows the newest check from waiting to done, and says why one failed', () => {
    const n = { runId: '20261204-080000-ab12', status: 'queued', step: 'waiting' as const, startedAt: '2026-12-04T08:00:00Z', pages: 12, why: null }
    expect(signedInView({ ...base, newest: n }, 'p1')).toMatchObject({ running: true, status: { tone: 'busy', text: 'Waiting for k to start it.' } })
    expect(signedInView({ ...base, newest: { ...n, step: 'capturing' } }, 'p1').status?.text).toBe('Taking 12 pages now. The scores show on Overview when it finishes.')
    expect(signedInView({ ...base, newest: { ...n, step: 'done' } }, 'p1')).toMatchObject({ running: false, status: { tone: 'ok', open: '20261204-080000-ab12' } })
    expect(signedInView({ ...base, newest: { ...n, step: 'failed', why: 'Could not sign in: the password field was still there after signing in' } }, 'p1').status).toEqual({ tone: 'bad', text: 'Could not sign in: the password field was still there after signing in', open: null })
  })
})
