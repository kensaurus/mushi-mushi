/**
 * FILE: packages/server/supabase/functions/_shared/read-watch.ts
 * PURPOSE: Know that a read failed when the shared loader that made it goes on without the rows. The loaders
 *          behind the Fixes queue treat a failed read as "no rows", so a list for many apps could look
 *          finished with bugs missing. `watchReads` hands out the same client and notes every answer that
 *          holds an error, or as many rows as the read or the database gives at most.
 */

/** The hosted API gives at most this many rows per read (PostgREST max-rows). */
const MAX_ROWS = 1000
/** A smaller `.limit()` is meant (the latest one, a few examples), not a list that was cut. */
const MEANT_LIMIT = 100

export function watchReads<T extends object>(db: T): { db: T; incomplete: () => boolean } {
  let missed = false
  const note = (res: unknown, cap: number) => {
    const { data, error } = (res ?? {}) as { data?: unknown; error?: unknown }
    if (error || (Array.isArray(data) && data.length >= cap)) missed = true
    return res
  }
  const wrap = <O extends object>(target: O, cap = MAX_ROWS): O =>
    new Proxy(target, {
      get(obj, key) {
        const value = Reflect.get(obj, key, obj)
        if (typeof value !== 'function') return value
        if (key === 'then') {
          return (ok?: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
            value.call(obj, (res: unknown) => (ok ? ok(note(res, cap)) : note(res, cap)), (err: unknown) => {
              missed = true
              if (fail) return fail(err)
              throw err
            })
        }
        return (...args: unknown[]) => {
          const next = value.apply(obj, args)
          const limit = key === 'limit' && typeof args[0] === 'number' && args[0] > MEANT_LIMIT ? Math.min(args[0], MAX_ROWS) : cap
          return next && typeof next === 'object' ? wrap(next as object, limit) : next
        }
      },
    })
  return { db: wrap(db), incomplete: () => missed }
}
