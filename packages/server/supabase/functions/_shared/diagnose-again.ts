/**
 * FILE: packages/server/supabase/functions/_shared/diagnose-again.ts
 * PURPOSE: Offer "Diagnose again" when the code index grew a lot after a report was diagnosed (J3).
 *
 * user-walk 2026-12-06: a report diagnosed while 41 files were indexed still said "Read 5 files",
 * cause unknown, after the index reached 154. Stage 2 now records how many files the index held
 * (code_context.indexedFiles, from project_repos.index_files_indexed); the report page compares it
 * with the count now. Reports diagnosed before this have no count, so nothing is offered for them.
 */

/** The index has to have grown by this share since the diagnosis. */
export const DIAGNOSE_AGAIN_GROWTH = 0.5

export interface DiagnoseAgain {
  offer: boolean
  indexedAtDiagnosis: number
  indexedNow: number
}

/** The indexed-file count Stage 2 recorded, or null when it recorded none. */
export function indexedAtDiagnosis(stage2: unknown): number | null {
  const ctx = (stage2 as { code_context?: { indexedFiles?: unknown } } | null)?.code_context
  const n = ctx?.indexedFiles
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
}

/** Whether to offer a new diagnosis; null when either count is unknown. */
export function diagnoseAgainOffer(stage2: unknown, indexedNow: number | null): DiagnoseAgain | null {
  const at = indexedAtDiagnosis(stage2)
  if (at == null || indexedNow == null) return null
  const offer = at === 0 ? indexedNow > 0 : indexedNow >= at * (1 + DIAGNOSE_AGAIN_GROWTH)
  return { offer, indexedAtDiagnosis: at, indexedNow }
}

// deno-lint-ignore no-explicit-any
type Db = { from: (t: string) => any }

/** Files indexed for the app's primary repository now (one single-row read); null when unknown. */
export async function readIndexedFiles(db: Db, projectId: string): Promise<number | null> {
  try {
    const { data, error } = await db
      .from('project_repos')
      .select('index_files_indexed')
      .eq('project_id', projectId)
      .eq('is_primary', true)
      .maybeSingle()
    const n = (data as { index_files_indexed?: unknown } | null)?.index_files_indexed
    return !error && typeof n === 'number' && Number.isFinite(n) ? n : null
  } catch {
    return null
  }
}
