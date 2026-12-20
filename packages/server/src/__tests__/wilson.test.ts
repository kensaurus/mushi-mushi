/** The server's Wilson interval is the console's, number for number. */
import { describe, expect, it } from 'vitest'
import { wilsonInterval } from '../../supabase/functions/_shared/wilson.ts'
import { wilsonInterval as consoles } from '../../../../apps/admin/src/lib/uncertainty.ts'

describe('wilsonInterval', () => {
  it('agrees with the console on every share of up to 40 rows', () => {
    for (let n = 0; n <= 40; n++) for (let k = -1; k <= n + 1; k++) expect(wilsonInterval(k, n)).toEqual(consoles(k, n))
  })
})
