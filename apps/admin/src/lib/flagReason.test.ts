/**
 * FILE: apps/admin/src/lib/flagReason.test.ts
 * PURPOSE: The server's known reasons in plain words, and every other reason untouched.
 */

import { describe, expect, it } from 'vitest'
import { flagReason, flagReasonLine } from './flagReason'

describe('flagReason', () => {
  it('puts the two reasons the server writes in plain words, with their numbers', () => {
    expect(flagReasonLine('Velocity anomaly: 11 reports in 24h')).toBe('Too many reports: 11 in 24 hours')
    expect(flagReasonLine('Multi-account: 4 reporter tokens from same device')).toBe('Many accounts: 4 on one device')
  })

  it('leaves a reason it does not know as it was written', () => {
    const script = 'Multi-account: 48 reporter tokens from one scripted client (curl). A server sending reports for many users looks like this.'
    expect(flagReason(script)).toEqual({ what: script, detail: null, alone: script })
    expect(flagReasonLine('  Seen on two shared tablets ')).toBe('Seen on two shared tablets')
    expect(flagReason('  ')).toBeNull()
    expect(flagReasonLine(null)).toBeNull()
  })
})
