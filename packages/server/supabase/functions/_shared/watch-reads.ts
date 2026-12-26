/**
 * FILE: packages/server/supabase/functions/_shared/watch-reads.ts
 * PURPOSE: Know whether anything went wrong in a group of reads. Many shared readers take a failed read as
 *          "nothing there", which is right for a page and wrong for whoever remembers the answer
 *          (bug-notices-run.ts). watchReads(db) gives a client that works the same and notes each read that
 *          failed or came back full.
 *
 *          A table or column that doesn't exist yet is no failed read: the readers have an answer for it.
 *
 * Pure (no env, no db): vitest imports it directly.
 */

const NOT_THERE = new Set(['42P01', '42703', 'PGRST204', 'PGRST205'])

export interface WatchedReads<T> {
  db: T
  /** The first failure, or null. */
  failed: () => string | null
  /** A read gave back as many rows as the server hands out at once: there may be more. */
  full: () => boolean
}

export function watchReads<T extends object>(db: T, maxRows: number): WatchedReads<T> {
  let failed: string | null = null
  let full = false
  const note = (res: unknown): void => {
    const { data, error } = (res ?? {}) as { data?: unknown; error?: { message?: string; code?: string } | null }
    if (error && !NOT_THERE.has(error.code ?? '')) failed ??= error.message ?? 'read failed'
    if (Array.isArray(data) && data.length >= maxRows) full = true
  }
  const wrap = <O extends object>(target: O): O =>
    new Proxy(target, {
      get(_t, key) {
        const value = Reflect.get(target, key, target) as unknown
        if (typeof value !== 'function') return value
        if (key !== 'then') {
          return (...args: unknown[]) => {
            const made = value.apply(target, args) as unknown
            return typeof made === 'object' && made !== null ? wrap(made) : made
          }
        }
        return (ok?: (res: unknown) => unknown, bad?: (err: unknown) => unknown) =>
          value.call(
            target,
            (res: unknown) => {
              note(res)
              return ok ? ok(res) : res
            },
            (err: unknown) => {
              failed ??= String(err)
              if (bad) return bad(err)
              throw err
            },
          )
      },
    })
  return { db: wrap(db), failed: () => failed, full: () => full }
}
