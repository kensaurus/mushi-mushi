/**
 * FILE: counting-db.ts
 * PURPOSE: Count the PostgREST requests a handler would send, on the in-memory fake database.
 *
 * Wraps a fake db so every `from()` chain and `rpc()` is recorded. Inside one fan-out window the
 * service client sends identical GETs once (_shared/request-memo.ts fanoutCoalescingFetch), so
 * `coalesced()` counts identical read chains once. RPCs and writes are POSTs and always count. A
 * chain filtered by the current time down to the millisecond never repeats in production either,
 * so it always counts.
 */

const WRITES = new Set(['insert', 'update', 'upsert', 'delete'])
const MS_TIMESTAMP = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.(?!000Z)\d{3}Z/

interface Chain {
  table: string
  calls: string[]
  write: boolean
}

export interface ReadCounter {
  /** Every request, as if nothing were shared. */
  raw(): number
  /** Requests when identical reads share one (one fan-out window). */
  coalesced(): number
  reset(): void
}

export function countReads<T extends object>(db: T): { db: T; counter: ReadCounter } {
  let chains: Chain[] = []
  let rpcs = 0

  const wrap = (target: object, chain: Chain): unknown =>
    new Proxy(target, {
      get(obj, prop) {
        const value = Reflect.get(obj, prop, obj) as unknown
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          if (prop !== 'then') {
            chain.calls.push(`${String(prop)}(${JSON.stringify(args)})`)
            if (WRITES.has(String(prop))) chain.write = true
          }
          let out: unknown
          try {
            out = value.apply(obj, args)
          } catch (err) {
            // A filter the fake cannot parse changes which rows match, not how many requests go out.
            if (prop !== 'or') throw err
            out = obj
          }
          return out === obj ? wrap(obj, chain) : out
        }
      },
    })

  const proxied = new Proxy(db, {
    get(obj, prop) {
      const value = Reflect.get(obj, prop, obj) as unknown
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        if (prop === 'rpc') rpcs += 1
        const out = value.apply(obj, args) as object
        if (prop !== 'from') return out
        const chain: Chain = { table: String(args[0]), calls: [], write: false }
        chains.push(chain)
        return wrap(out, chain)
      }
    },
  })

  return {
    db: proxied,
    counter: {
      raw: () => chains.length + rpcs,
      coalesced: () => {
        const seen = new Set<string>()
        let always = rpcs
        for (const c of chains) {
          const key = `${c.table}.${c.calls.join('.')}`
          if (c.write || MS_TIMESTAMP.test(key)) always += 1
          else seen.add(key)
        }
        return seen.size + always
      },
      reset: () => {
        chains = []
        rpcs = 0
      },
    },
  }
}
