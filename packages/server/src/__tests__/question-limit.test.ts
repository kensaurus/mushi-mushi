/** The console says a question is too long before it sends it: with the server's number and words. */
import { expect, it } from 'vitest'
import * as server from '../../supabase/functions/_shared/question-limit.ts'
import * as consoleSide from '../../../../apps/admin/src/lib/questionLimit.ts'

it('the console and the server agree on the longest question', () => {
  for (const n of [0, 20_000, 20_001]) expect(consoleSide.questionTooLong('q'.repeat(n))).toBe(server.questionTooLong('q'.repeat(n))?.message ?? null)
  expect(server.questionTooLong('q'.repeat(20_001))).not.toBeNull()
})
