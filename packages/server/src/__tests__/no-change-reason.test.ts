/**
 * FILE: packages/server/src/__tests__/no-change-reason.test.ts
 * PURPOSE: The owner's question is an explicit request. A no-change answer
 *          that only restates the report, paraphrases it, or records what
 *          was checked is never that question (report 818d37be). Covers
 *          _shared/no-change-reason.ts.
 */
import { describe, expect, it } from 'vitest'

import { ownerRequest } from '../../supabase/functions/_shared/no-change-reason.ts'

describe('the owner\'s question is an explicit request', () => {
  // mushi-report: 818d37be-b55d-4dac-ae8e-18cf29cdbc73
  it('a paraphrased echo of the report is not a request', () => {
    expect(ownerRequest('An exception in the handler produces an HTTP 500.')).toBeNull()
    expect(ownerRequest('Agent says this needs a person: An exception in the handler produces HTTP 500.')).toBeNull()
  })

  it('a finding that contradicts the report is not a request', () => {
    expect(ownerRequest('The handler never returns 500 when it throws.')).toBeNull()
  })

  it('investigation notes with no request leave the question empty', () => {
    expect(ownerRequest('Returns 500 when the handler throws. I checked api/orders.ts.')).toBeNull()
  })

  it('a stored Request line is the question', () => {
    expect(ownerRequest('Request: Send the server log. Returns 500 when the handler throws.')).toBe('Send the server log.')
  })

  it('a statement in the Request field is not the question', () => {
    expect(ownerRequest('Request: The endpoint returns 500 when the handler throws. I checked api/orders.ts.')).toBeNull()
  })

  it('an explicit null request does not scan a symptom that starts with a request verb', () => {
    expect(ownerRequest('Request: none. Add to cart returns 500.')).toBeNull()
  })

  it('keeps underscores and globs in the question', () => {
    expect(ownerRequest('Confirm ETAX_PAY_STEPS and Bash(*).')).toBe('Confirm ETAX_PAY_STEPS and Bash(*).')
  })

  it('a question or a request verb is the question, even in the report\'s words', () => {
    expect(ownerRequest('Confirm the handler returns 500 when it throws.')).toBe('Confirm the handler returns 500 when it throws.')
    expect(ownerRequest('Does the handler return 500 every time it throws?')).toBe('Does the handler return 500 every time it throws?')
    expect(ownerRequest('Returns 500 when the handler throws. I checked api/orders.ts. Send the server log.')).toBe('Send the server log.')
    expect(ownerRequest('I changed nothing. **Which tier** should get the new limit?')).toBe('Which tier should get the new limit?')
  })
})

