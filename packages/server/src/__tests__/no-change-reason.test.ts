/**
 * FILE: packages/server/src/__tests__/no-change-reason.test.ts
 * PURPOSE: A no-change answer that only repeats the report is screened out
 *          before the bug page quotes it as the owner's question (report
 *          818d37be). Covers _shared/no-change-reason.ts.
 */
import { describe, expect, it } from 'vitest'

import { restatesReport } from '../../supabase/functions/_shared/no-change-reason.ts'

const REPORT = { summary: 'Returns 500 when the handler throws' }

describe('a sentence that only repeats the report', () => {
  // mushi-report: 818d37be-b55d-4dac-ae8e-18cf29cdbc73
  it('is an echo when it restates the report summary', () => {
    expect(restatesReport('The endpoint returns 500 when the handler throws.', REPORT)).toBe(true)
    expect(restatesReport('Returns 500 when the handler throws.', REPORT)).toBe(true)
  })

  it('a request or a question to the owner is never an echo, even in the report\'s words', () => {
    expect(restatesReport('Confirm the handler returns 500 when it throws.', REPORT)).toBe(false)
    expect(restatesReport('Does the handler return 500 every time it throws?', REPORT)).toBe(false)
  })

  it('a sentence that shares a few of the report\'s words but says something new is kept', () => {
    expect(restatesReport('The login button uses a disabled prop.', { summary: 'Login button does nothing on Safari' })).toBe(false)
    expect(restatesReport('An exception in the handler produces HTTP 500.', REPORT)).toBe(false)
  })

  it('a sentence that names what was read is not an echo', () => {
    expect(restatesReport('I read api/orders.ts and found no throw path.', REPORT)).toBe(false)
    expect(restatesReport('Which Safari version shows the login button doing nothing?', { summary: 'Login button does nothing on Safari' })).toBe(false)
  })

  it('nothing is an echo when the report has no summary, or the sentence has no words', () => {
    expect(restatesReport('Returns 500 when the handler throws.', { summary: null })).toBe(false)
    expect(restatesReport('Yes.', REPORT)).toBe(false)
  })
})
