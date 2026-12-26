/**
 * FILE: packages/server/src/__tests__/watch-reads.test.ts
 * PURPOSE: watchReads notes a read that failed or came back full, also when the reader itself swallows it,
 *          and leaves a missing table to the reader.
 */
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { watchReads } from '../../supabase/functions/_shared/watch-reads.ts'

const make = (fail: Record<string, string | { code: string; message: string }> = {}) =>
  makeFakeDb({ reports: [{ id: '1' }, { id: '2' }], fix_attempts: [] }, { failRead: (t) => fail[t] ?? null }) as unknown as {
    from: (t: string) => { select: (c: string) => { in: (c: string, v: string[]) => PromiseLike<{ data: unknown[] | null }> } }
  }

describe('watchReads', () => {
  it('gives the same answers and notes nothing when all is well', async () => {
    const w = watchReads(make(), 3)
    expect((await w.db.from('reports').select('id').in('id', ['1', '2'])).data).toHaveLength(2)
    expect([w.failed(), w.full()]).toEqual([null, false])
  })

  it('notes a failed read that the reader takes as empty, through Promise.all and catch too', async () => {
    const w = watchReads(make({ reports: 'timeout' }), 3)
    const [res] = await Promise.all([Promise.resolve(w.db.from('reports').select('id').in('id', ['1'])).catch(() => ({ data: null }))])
    expect(res.data ?? []).toEqual([])
    expect(w.failed()).toBe('timeout')
  })

  it('notes a read that is as long as the server allows', async () => {
    const w = watchReads(make(), 2)
    await w.db.from('reports').select('id').in('id', ['1', '2'])
    expect([w.failed(), w.full()]).toEqual([null, true])
  })

  it('a table that is not there yet is no failed read', async () => {
    const w = watchReads(make({ reports: { code: '42P01', message: 'relation does not exist' } }), 3)
    await w.db.from('reports').select('id').in('id', ['1'])
    expect(w.failed()).toBeNull()
  })
})
