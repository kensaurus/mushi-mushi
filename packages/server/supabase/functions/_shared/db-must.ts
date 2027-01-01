/**
 * FILE: packages/server/supabase/functions/_shared/db-must.ts
 * PURPOSE: supabase-js answers a failed write with `{ error }` instead of throwing, so code that
 *          ignores the result carries on as if the row changed. Two ways to look at it:
 *            - `must(result, what)` throws a DbWriteError naming what failed, for a write the
 *              next step depends on: the caller stops, and its next run reads the state again.
 *            - `landed(result, what, log)` logs a failed write with its context and says whether
 *              it landed, for a write the next run rewrites anyway (a status line, a note).
 *          Each call site says in a comment why it throws or logs.
 */

import { errorForLog } from './log-error.ts'

/** The part of a supabase-js result these helpers read. */
export interface DbWriteResult {
  error: { message: string; code?: string | null } | null
}

/** A write that had to land and did not. `what` names it; `code` is PostgREST's or Postgres's. */
export class DbWriteError extends Error {
  readonly what: string
  readonly code: string | null

  constructor(what: string, error: { message: string; code?: string | null }) {
    super(`${what}: ${error.message}`)
    this.name = 'DbWriteError'
    this.what = what
    this.code = error.code ?? null
  }
}

/** Returns `result` when the write landed; throws DbWriteError when it did not. */
export function must<T extends DbWriteResult>(result: T, what: string): T {
  if (result?.error) throw new DbWriteError(what, result.error)
  return result
}

/** Logs a failed write (with `context`) and returns false; true when it landed. */
export function landed(
  result: DbWriteResult,
  what: string,
  log: { warn: (message: string, meta?: Record<string, unknown>) => void },
  context: Record<string, unknown> = {},
): boolean {
  if (!result?.error) return true
  log.warn(`${what}: not written`, { ...context, code: result.error.code ?? null, err: errorForLog(result.error) })
  return false
}
