/**
 * FILE: packages/server/src/__tests__/request-memo.test.ts
 * PURPOSE: The nav-meta fan-out shares membership reads only inside its own
 *          async context. An ordinary request by the same user that overlaps
 *          the fan-out must read fresh, or a removed or demoted member keeps
 *          their old access while fan-outs stay in flight.
 */

import { describe, expect, it } from 'vitest'
import { fanoutCoalescingFetch, fanoutMemo, withFanoutMemo } from '../../supabase/functions/_shared/request-memo.ts'

const tick = () => new Promise((r) => setTimeout(r, 5))

describe('fanoutMemo', () => {
  it('shares one read inside a fan-out', async () => {
    let calls = 0
    const read = () => fanoutMemo('u1', 'k', async () => ++calls)
    const [a, b] = await withFanoutMemo('u1', () => Promise.all([read(), read()]))
    expect([a, b]).toEqual([1, 1])
    expect(calls).toBe(1)
  })

  it('does not share with a concurrent request outside the fan-out', async () => {
    let calls = 0
    const read = () => fanoutMemo('u1', 'k', async () => ++calls)
    const fanout = withFanoutMemo('u1', async () => {
      const first = await read()
      await tick()
      return first
    })
    await tick()
    const outside = await read()
    expect(await fanout).toBe(1)
    expect(outside).toBe(2)
  })

  it('reads fresh after the fan-out settles', async () => {
    let calls = 0
    const read = () => fanoutMemo('u1', 'k', async () => ++calls)
    await withFanoutMemo('u1', read)
    expect(await read()).toBe(2)
  })

  it('never shares across users', async () => {
    let calls = 0
    await withFanoutMemo('u1', () => fanoutMemo('u2', 'k', async () => ++calls))
    await withFanoutMemo('u1', () => fanoutMemo('u2', 'k', async () => ++calls))
    expect(calls).toBe(2)
  })

  it('evicts a rejected read so a retry runs again', async () => {
    let calls = 0
    await withFanoutMemo('u1', async () => {
      await expect(fanoutMemo('u1', 'k', async () => { calls++; throw new Error('x') })).rejects.toThrow('x')
      await fanoutMemo('u1', 'k', async () => ++calls)
    })
    expect(calls).toBe(2)
  })
})

describe('fanoutCoalescingFetch', () => {
  function counting(status = 200) {
    const seen: string[] = []
    const base = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(`${init?.method ?? 'GET'} ${String(input)}`)
      return new Response(JSON.stringify({ n: seen.length }), { status })
    }) as typeof fetch
    return { seen, f: fanoutCoalescingFetch(base) }
  }
  const url = 'https://x.supabase.co/rest/v1/projects?select=id&id=eq.1'

  it('shares one identical GET inside a fan-out, and each caller can read the body', async () => {
    const { seen, f } = counting()
    const bodies = await withFanoutMemo('u1', () =>
      Promise.all([f(url), f(url), f(url)].map((p) => p.then((r) => r.json()))),
    )
    expect(seen).toHaveLength(1)
    expect(bodies).toEqual([{ n: 1 }, { n: 1 }, { n: 1 }])
  })

  it('never shares writes, RPC posts, or reads with different headers', async () => {
    const { seen, f } = counting()
    await withFanoutMemo('u1', async () => {
      await f(url, { method: 'PATCH', body: '{}' })
      await f(url, { method: 'PATCH', body: '{}' })
      await f('https://x.supabase.co/rest/v1/rpc/claim', { method: 'POST', body: '{}' })
      await f('https://x.supabase.co/rest/v1/rpc/claim', { method: 'POST', body: '{}' })
      await f(url, { headers: { Prefer: 'count=exact' } })
      await f(url, { headers: { Prefer: 'count=planned' } })
    })
    expect(seen).toHaveLength(6)
  })

  it('is plain fetch outside a fan-out', async () => {
    const { seen, f } = counting()
    await f(url)
    await f(url)
    expect(seen).toHaveLength(2)
  })

  it('reads fresh after the fan-out settles and does not keep a failed answer', async () => {
    const ok = counting()
    await withFanoutMemo('u1', () => ok.f(url))
    await withFanoutMemo('u1', () => ok.f(url))
    expect(ok.seen).toHaveLength(2)
    const bad = counting(500)
    await withFanoutMemo('u1', async () => {
      await bad.f(url)
      await bad.f(url)
    })
    expect(bad.seen).toHaveLength(2)
  })
})
