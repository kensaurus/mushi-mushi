/**
 * A worker's heartbeat on a database that does not know one of its newer
 * abilities yet (work_hosts_takes_check, 23514): stored without it. It used
 * to fail, so every lane of that machine stopped (`local_infer` was never in
 * the check; `continue_pr` waits for migration 20261212300400).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HOST_TAKES, NEWER_TAKES } from '../../supabase/functions/_shared/work-lanes.ts'
import { storeHost } from '../../supabase/functions/api/routes/work-heartbeat.ts'

const OLD = HOST_TAKES.filter((t) => !NEWER_TAKES.includes(t))
const write = (known: readonly string[], calls: string[][]) => async (f: { takes: string[] }) => {
  calls.push(f.takes)
  return f.takes.every((t) => known.includes(t)) ? { data: { id: 'h1' }, error: null } : { data: null, error: { code: '23514', message: 'work_hosts_takes_check' } }
}

describe('storeHost', () => {
  it('stores the beat without the abilities an older database refuses', async () => {
    const calls: string[][] = []
    expect(await storeHost({ takes: ['fix_together', 'local_infer', 'continue_pr'] } as never, write(OLD, calls) as never)).toEqual({ data: { id: 'h1' }, error: null })
    expect(calls).toEqual([['fix_together', 'local_infer', 'continue_pr'], ['fix_together']])
  })
  it('one write when the database knows them all', async () => {
    const calls: string[][] = []
    await storeHost({ takes: ['fix_together', 'continue_pr'] } as never, write(HOST_TAKES, calls) as never)
    expect(calls).toHaveLength(1)
  })
  it('any other error, or a refusal that is not about these, is returned as it is', async () => {
    let n = 0
    const fail = (code: string) => async () => { n++; return { data: null, error: { code, message: 'x' } } }
    expect((await storeHost({ takes: ['continue_pr'] } as never, fail('57014') as never)).error).toMatchObject({ code: '57014' })
    expect((await storeHost({ takes: ['fix_together'] } as never, fail('23514') as never)).error).toMatchObject({ code: '23514' })
    expect(n).toBe(2)
  })
})

// `local_infer` was accepted by the server for a release and never by the database.
it('the database accepts every ability the server does (the newest work_hosts_takes_check)', () => {
  const dir = new URL('../../supabase/migrations/', import.meta.url)
  const files = readdirSync(dir).sort().map((f) => readFileSync(new URL(f, dir), 'utf8').replace(/^\s*--.*$/gm, ''))
  const lists = files.flatMap((sql, at) => [...sql.matchAll(/add constraint work_hosts_takes_check\s+check \(takes <@ array\[([^\]]+)\]/gi)].map((m) => ({ at, words: m[1]! })))
  expect(lists.length).toBeGreaterThan(1)
  const last = lists.at(-1)!
  const wordsOf = (list: string) => [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!)
  // A later file may read the list from the database and extend it (upkeep-runs-migration.runtime.test.ts runs that one).
  const extended = files.slice(last.at + 1).filter((sql) => sql.includes("'work_hosts_takes_check'")).flatMap((sql) => [...sql.matchAll(/v_vals \|\| array\[([^\]]+)\]/g)].flatMap((m) => wordsOf(m[1]!)))
  expect([...wordsOf(last.words), ...extended].sort()).toEqual([...HOST_TAKES].sort())
})
