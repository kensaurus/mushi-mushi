import { describe, expect, it } from 'vitest'
import { shareOutcome } from './GitHubShareAccess'
import { cursorCreditsOnWorker, CURSOR_ON_WORKER_NOTE } from './pipeline/WorkersPanel'

describe('Use the same GitHub access', () => {
  it('says done only when the GitHub check passed after the share', () => {
    expect(shareOutcome({ via: 'app', from: 'Alpha', probe: { status: 'ok', detail: '' } }, 'acme/beta')).toEqual({ ok: true, text: "Done: Mushi Mushi can open acme/beta with Alpha's GitHub access." })
    expect(shareOutcome({ via: 'token', from: 'Alpha', probe: { status: 'down', detail: 'x' } }, 'acme/beta').ok).toBe(false)
  })
})

describe('Use Cursor credits on this worker', () => {
  const host = { mine: true, revoked: false, online: true, canSwitchAccount: true, cursorLogin: null, status: { agent: 'claude' } }
  it('is offered to the machine owner on a live machine, and ticks once the Cursor check names the account', () => {
    expect(cursorCreditsOnWorker(host)).toEqual({ offer: true, signedInAs: null, needs: null })
    expect(cursorCreditsOnWorker({ ...host, mine: false }).offer).toBe(false)
    expect(cursorCreditsOnWorker({ ...host, revoked: true }).offer).toBe(false)
    const signedIn = { ...host, status: { agent: 'claude', checks: { cursor: { result: 'expected', account: 'someone@example.com' } } } }
    // Never a whole address on the Workers page (2026-12-05).
    expect(cursorCreditsOnWorker(signedIn).signedInAs).toBe('s***@e***.com')
    const out = { ...host, status: { agent: 'claude', checks: { cursor: { result: 'signed_out', account: 'someone@example.com' } } } }
    expect(cursorCreditsOnWorker(out).signedInAs).toBeNull()
    expect(CURSOR_ON_WORKER_NOTE).toMatch(/own gh/)
  })

  it("ADR 0080: reads Cursor's own check on a Claude Code machine, and says what to do first when it cannot sign in yet", () => {
    const fresh = { ...host, canLaneAgent: true, cursorAccount: 'someone@example.com', status: { agent: 'claude', agentChecks: { cursor: { result: 'signed_in' } } } }
    expect(cursorCreditsOnWorker(fresh).signedInAs).toBe('s***@e***.com')
    const noCli = { ...host, canSwitchAccount: false, canLaneAgent: true, status: { agent: 'claude', agentChecks: { cursor: { result: 'missing' } } } }
    expect(cursorCreditsOnWorker(noCli)).toMatchObject({ offer: false, needs: 'install' })
    expect(cursorCreditsOnWorker({ ...host, canSwitchAccount: false, status: { agent: 'claude' } })).toMatchObject({ offer: false, needs: 'update_cli' })
    expect(cursorCreditsOnWorker({ ...noCli, mine: false }).needs).toBeNull()
    expect(CURSOR_ON_WORKER_NOTE).toMatch(/Coding agent to Cursor/)
  })
})
