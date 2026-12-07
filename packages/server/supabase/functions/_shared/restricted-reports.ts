/**
 * FILE: packages/server/supabase/functions/_shared/restricted-reports.ts
 * PURPOSE: Reports restricted while their person's erasure waits for a legal
 *          hold (legal review L1, rule 4; GDPR Art. 18). Migration
 *          20261212600000 sets and clears reports.restricted_at. While it is
 *          set, no AI runs on the report and no notification goes out about
 *          it. The data stays; the owner can still read and export it.
 *          The guard test (src/__tests__/legal-hold-restrict.test.ts) lists
 *          every place that must check it.
 */
import type { getServiceClient } from './db.ts'

type Db = ReturnType<typeof getServiceClient>

export const RESTRICTED_REASON =
  "This report is restricted while its person's erasure waits for a legal hold: no AI runs on it and no notifications go out about it."

/**
 * processing_attempts of a report held back while it is restricted (migration
 * 20261212600000 writes the same number). Pipeline recovery skips it, and the
 * daily sweep puts it back once the mark is gone. It is held on purpose, so
 * stuck and failed counts leave it out (notParked).
 */
export const PARKED_ATTEMPTS = 1000

/** A reports query without parked reports. processing_attempts is NOT NULL, so no row is lost to a null. */
export function notParked<Q extends { lt(column: string, value: number): Q }>(query: Q): Q {
  return query.lt('processing_attempts', PARKED_ATTEMPTS)
}

export function isRestricted(row: { restricted_at?: unknown } | null | undefined): boolean {
  return Boolean(row?.restricted_at)
}

/**
 * Whether one report is restricted. A database without the column (functions
 * deployed before the migration) reads as not restricted; any other failed
 * read counts as restricted, so nothing goes out on a guess.
 */
export async function reportRestricted(db: Db, reportId: string): Promise<boolean> {
  const { data, error } = await db.from('reports').select('restricted_at').eq('id', reportId).maybeSingle()
  if (error) return !/restricted_at|42703|schema cache/i.test(`${error.code ?? ''} ${error.message ?? ''}`)
  return isRestricted(data as { restricted_at?: unknown } | null)
}
