import { describe, expect, it } from 'vitest'
import { afterApproveNotFound, interpretClaimPoll, signInOriginWords } from './cliAuthPoll'

// QA bug 268: a poll blip after approval showed "Couldn't approve" + "Retry approve".
describe('interpretClaimPoll', () => {
  it('a network blip or server error keeps waiting', () => {
    expect(interpretClaimPoll(null)).toEqual({ kind: 'keep-waiting', transient: true })
    expect(interpretClaimPoll({ ok: false, error: { code: 'NETWORK_ERROR' } })).toEqual({ kind: 'keep-waiting', transient: true })
    expect(interpretClaimPoll({ ok: false, error: { code: 'INTERNAL_ERROR' } })).toEqual({ kind: 'keep-waiting', transient: true })
  })

  it('claimed connects; pending keeps waiting quietly', () => {
    expect(interpretClaimPoll({ ok: true, data: { status: 'approved', claimed: true } })).toEqual({ kind: 'connected' })
    expect(interpretClaimPoll({ ok: true, data: { status: 'approved', claimed: false } })).toEqual({ kind: 'keep-waiting', transient: false })
  })

  it('expired, denied and missing requests end the wait', () => {
    expect(interpretClaimPoll({ ok: true, data: { status: 'expired' } }).kind).toBe('ended')
    expect(interpretClaimPoll({ ok: true, data: { status: 'rejected' } }).kind).toBe('ended')
    expect(interpretClaimPoll({ ok: false, error: { code: 'NOT_FOUND' } }).kind).toBe('ended')
  })
})

describe('afterApproveNotFound (approve said "no pending request")', () => {
  it('shows connected when the code was already approved and the terminal has its key (2026-11-11)', () => {
    expect(afterApproveNotFound({ ok: true, data: { status: 'approved', claimed: true } })).toBe('connected')
  })
  it('waits for the terminal when the code was approved but not picked up yet', () => {
    expect(afterApproveNotFound({ ok: true, data: { status: 'approved', claimed: false } })).toBe('waiting')
  })
  it('keeps the error for an expired, denied or unknown code, or when the status read fails', () => {
    expect(afterApproveNotFound({ ok: true, data: { status: 'expired', claimed: false } })).toBe('error')
    expect(afterApproveNotFound({ ok: true, data: { status: 'rejected', claimed: false } })).toBe('error')
    expect(afterApproveNotFound({ ok: false, data: null })).toBe('error')
    expect(afterApproveNotFound(null)).toBe('error')
  })
})

describe('signInOriginWords (RFC 8628 §5.4)', () => {
  const now = Date.parse('2026-12-17T10:02:00Z')
  it('new: says when and from where the sign-in started', () => {
    expect(signInOriginWords({ startedAt: '2026-12-17T10:00:00Z', from: '203.0.113.x' }, now)).toBe(
      'Started 2 minutes ago from 203.0.113.x. Approve only if you started this sign-in yourself.',
    )
    expect(signInOriginWords({ startedAt: '2026-12-17T10:01:50Z', from: null }, now)).toBe('Started just now. Approve only if you started this sign-in yourself.')
  })
  it('old: a server that sends neither keeps only the warning', () => {
    expect(signInOriginWords({}, now)).toBe('Approve only if you started this sign-in yourself.')
    expect(signInOriginWords(null, now)).toBe('Approve only if you started this sign-in yourself.')
  })
})
