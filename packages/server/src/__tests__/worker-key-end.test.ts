/**
 * FILE: worker-key-end.test.ts
 * PURPOSE: The one alert before a worker key's end date (_shared/worker-key-end.ts): once per key,
 *          whatever the hourly sweep does after, only for a key a machine runs on, and never for
 *          one that was replaced.
 */

import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { keyEndDate, noticeEndingKeys, readKeyEnds, type KeyEndAlert } from '../../supabase/functions/_shared/worker-key-end.ts'

const NOW = new Date('2026-12-28T00:00:00Z')
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString()
const P1 = '1000000a-0000-4000-8000-000000000000'
const P2 = '1000000b-0000-4000-8000-000000000000'

const key = (over: Record<string, unknown> = {}) => ({ id: 'k1', owner_user_id: 'u1', scopes: ['worker:run'], is_active: true, created_at: days(-60), expires_at: days(6), allowed_project_ids: [P2, P1], ...over })
const machine = (over: Record<string, unknown> = {}) => ({ id: 'h1', owner_user_id: 'u1', api_key_id: 'k1', host_id: 'm1', hostname: 'alienware', last_heartbeat_at: days(0), revoked_at: null, ...over })

/** Hours of the sweep, with the store's own rule: one event per app and dedupe key. */
async function sweep(keys: unknown[], machines: unknown[], opts: { hours?: Date[]; withoutChannel?: string[] } = {}) {
  const db = makeFakeDb({ project_api_keys: keys as never, work_hosts: machines as never })
  const sent = new Map<string, KeyEndAlert>()
  for (const at of opts.hours ?? [NOW]) {
    await noticeEndingKeys(db as never, at, 'https://console.example', async (projectId, alert) => {
      if (opts.withoutChannel?.includes(projectId)) return 'skipped'
      const id = `${projectId}:${alert.dedupeKey}`
      if (sent.has(id)) return 'duplicate'
      sent.set(id, alert)
      return 'created'
    })
  }
  return [...sent.entries()]
}

describe('the alert before a worker key ends', () => {
  it('goes out once per key, on the last 7 days and after the end, not at 8 days', async () => {
    const hours = Array.from({ length: 11 }, (_, d) => new Date(NOW.getTime() + d * 86_400_000))
    const all = await sweep([key({ expires_at: days(8) })], [machine()], { hours })
    expect(all).toHaveLength(1)
    expect(all[0]![0]).toBe(`${P1}:worker-key-end:k1`)
    expect(all[0]![1]).toMatchObject({ severity: 'warn', kind: 'worker.key_ending', title: 'Worker key of alienware ends on 5 January 2027, 00:00 UTC', url: 'https://console.example/pipeline?tab=workers' })
    expect(await sweep([key({ expires_at: days(8) })], [machine()])).toEqual([])
    // Nobody was told before the end: still one, and it says so.
    expect((await sweep([key({ expires_at: days(-1) })], [machine()]))[0]![1].title).toBe('Worker key of alienware ended on 27 December 2026, 00:00 UTC')
  })

  it('uses the next app when the first has no Ops channel', async () => {
    expect((await sweep([key()], [machine()], { withoutChannel: [P1] })).map(([id]) => id)).toEqual([`${P2}:worker-key-end:k1`])
  })

  it('leaves out keys no machine uses, revoked keys and machines, other scopes, and a replaced key', async () => {
    expect(await sweep([key()], [])).toEqual([])
    expect(await sweep([key({ is_active: false })], [machine()])).toEqual([])
    expect(await sweep([key()], [machine({ revoked_at: days(-1) })])).toEqual([])
    expect(await sweep([key({ scopes: ['mcp:read'] })], [machine()])).toEqual([])
    expect(await sweep([key({ expires_at: null })], [machine()])).toEqual([])
    expect(await sweep([key()], [machine({ last_heartbeat_at: days(-1) }), machine({ id: 'h2', api_key_id: 'k2' })])).toEqual([])
  })

  it('a failed read of the end dates reads as "not known", never as ended', async () => {
    const chain = { select: () => chain, in: () => chain, eq: async () => ({ data: null, error: { message: 'down' } }) }
    expect((await readKeyEnds({ from: () => chain } as never, ['k1'])).size).toBe(0)
    expect(keyEndDate('2027-01-03T09:38:00Z')).toBe('3 January 2027, 09:38 UTC')
  })
})
