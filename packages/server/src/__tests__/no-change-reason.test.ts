/**
 * FILE: packages/server/src/__tests__/no-change-reason.test.ts
 * PURPOSE: A no-change answer that only repeats the report is screened out
 *          before the bug page quotes it as the owner's question (report
 *          818d37be). Covers _shared/no-change-reason.ts.
 */
import { describe, expect, it } from 'vitest'

import {
  NO_CAUSE_REASON,
  dropRestated,
  noChangeReason,
  restatesReport,
} from '../../supabase/functions/_shared/no-change-reason.ts'

const REPORT = { summary: 'Returns 500 when the handler throws', description: 'What happens: the orders API returns a 500 error when the handler throws.' }

describe('an answer that only repeats the report', () => {
  // mushi-report: 818d37be-b55d-4dac-ae8e-18cf29cdbc73
  it('is replaced by a plain "no cause found" when it restates the report summary', () => {
    expect(restatesReport('The endpoint returns 500 when the handler throws.', REPORT)).toBe(true)
    expect(noChangeReason('Returns 500 when the handler throws.', REPORT)).toBe(NO_CAUSE_REASON)
  })

  it('matches the description opening too', () => {
    expect(restatesReport('The orders API returns a 500 error.', { summary: 'Checkout broken', description: REPORT.description })).toBe(true)
  })

  it('keeps the sentences that say what was read or what is needed', () => {
    const answer = 'Returns 500 when the handler throws. I read api/orders.ts and found no throw path. Send one failing request id.'
    expect(dropRestated(answer, REPORT)).toBe('I read api/orders.ts and found no throw path. Send one failing request id.')
    expect(noChangeReason(answer, REPORT)).toBe('I read api/orders.ts and found no throw path. Send one failing request id.')
  })

  it('never screens a real question, or anything when the report has no words', () => {
    expect(restatesReport('Which Safari version shows the login button doing nothing?', { summary: 'Login button does nothing on Safari' })).toBe(false)
    expect(restatesReport('Returns 500 when the handler throws.', { summary: null, description: null })).toBe(false)
    expect(restatesReport('Yes.', REPORT)).toBe(false)
  })

  it('an empty answer says no cause was found', () => {
    expect(noChangeReason('  ', REPORT)).toBe(NO_CAUSE_REASON)
  })
})
