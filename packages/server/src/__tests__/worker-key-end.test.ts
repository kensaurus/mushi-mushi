/**
 * FILE: worker-key-end.test.ts
 * PURPOSE: The end dates of the keys the machines use (_shared/worker-key-end.ts). The flag and the
 *          Needs you row they feed are in work-flags.test.ts and project-home.test.ts.
 */

import { describe, expect, it } from 'vitest'
import { keyEndDate, readKeyEnds } from '../../supabase/functions/_shared/worker-key-end.ts'

describe('the end dates of worker keys', () => {
  it('a failed read reads as "not known", never as ended', async () => {
    const chain = { select: () => chain, in: () => chain, eq: async () => ({ data: null, error: { message: 'down' } }) }
    expect((await readKeyEnds({ from: () => chain } as never, ['k1'])).size).toBe(0)
  })

  it('says the date with its time zone', () => {
    expect(keyEndDate('2027-01-03T09:38:00Z')).toBe('3 January 2027, 09:38 UTC')
  })
})
