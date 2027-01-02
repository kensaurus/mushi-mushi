/**
 * FILE: packages/server/src/__tests__/paged-read-rows.test.ts
 * PURPOSE: PostgREST answers at most 1,000 rows a request, whatever `.limit()` asks for. A sum, a count
 *          or a decision over a longer table has to see every row, and a read that could not must say so.
 */
import { describe, expect, it } from 'vitest'
import { readRows } from '../../supabase/functions/_shared/paged-read.ts'

/** A table behind a server that never sends more than `cap` rows, and counts only when asked. */
function server(size: number, cap = 1000, counts = true) {
  const asked: Array<[number, number]> = []
  const orders: string[] = []
  const query = (count?: 'exact') => {
    const q = {
      order: (column: string) => { orders.push(column); return q },
      range: (from: number, to: number) => {
        asked.push([from, to])
        const data = Array.from({ length: Math.max(0, Math.min(size, to + 1, from + cap) - from) }, (_, i) => ({ id: from + i, usd: 1 }))
        return Promise.resolve({ data, error: null, count: counts && count ? size : null })
      },
    }
    return q
  }
  return { query, asked, orders }
}
const sum = (rows: unknown) => (rows as Array<{ usd: number }>).reduce((n, r) => n + r.usd, 0)

describe('readRows', () => {
  it('adds up all 2,345 rows, not the first 1,000', async () => {
    const s = server(2345)
    const { data, error } = await readRows('spend', s.query)
    expect([sum(data), error]).toEqual([2345, null])
    expect(s.asked).toHaveLength(3)
  })

  it('reads every row when the server sends fewer a page than asked', async () => {
    expect(sum((await readRows('spend', server(1200, 500).query)).data)).toBe(1200)
  })

  it('needs one request for a short table, with or without a count', async () => {
    for (const counts of [true, false]) {
      const s = server(7, 1000, counts)
      expect((await readRows('spend', s.query)).data).toHaveLength(7)
      expect(s.asked).toHaveLength(1)
    }
  })

  it('orders by a unique key, so no row is read twice or skipped', async () => {
    const one = server(3)
    await readRows('spend', one.query)
    expect(one.orders).toEqual(['id'])
    const two = server(3)
    await readRows('spend', two.query, { by: ['project_id', 'day'] })
    expect(two.orders).toEqual(['project_id', 'day'])
  })

  it('says so when a sum would be a part of the whole, and gives a list its first rows', async () => {
    const sumRead = await readRows('spend', server(50_001).query)
    expect(sumRead).toEqual({ data: null, error: { message: 'spend: more than 50000 rows' } })
    const list = await readRows('visits', server(50_001).query, { atMost: 2500 })
    expect([list.data?.length, list.error]).toEqual([2500, null])
  })

  it('passes a refused page on, with its code', async () => {
    const refused = { order: () => ({ range: () => Promise.resolve({ data: null, error: { message: 'no', code: '42P01' } }) }) }
    expect(await readRows('spend', () => refused)).toMatchObject({ data: null, error: { code: '42P01' } })
  })
})
