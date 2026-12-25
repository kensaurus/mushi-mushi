/**
 * The two database functions of the codebase index over the in-memory rows of
 * FakeDb: codebase_index_state (migration 20261224200000) and
 * upsert_codebase_chunks (migration 20261111134117).
 */
import type { FakeDb, Row } from './fake-supabase.ts'

export const PARTS = 'project_codebase_files'
export const FILES = 'project_codebase_index_files'

/** What the SQL function codebase_index_state answers, over the fake's rows. */
function indexState(db: FakeDb, args: Record<string, unknown>): unknown {
  const written = new Map<string, string | null>()
  for (const r of db.table(PARTS)) {
    if (r.project_id !== args.p_project) continue
    const path = r.file_path as string
    const at = r.tombstoned_at === null ? ((r.last_modified as string) ?? 'old') : null
    written.set(path, written.get(path) ?? at)
  }
  const own = new Map(db.table(FILES).filter((r) => r.repo_id === args.p_repo).map((r) => [r.file_path as string, r]))
  const sent = new Set(db.table(FILES).filter((r) => (r.repo_id ?? null) === null).map((r) => r.file_path as string))
  return [...new Set([...written.keys(), ...own.keys(), ...sent])].map((p) => [
    p, written.get(p) ?? null, own.get(p)?.blob_sha ?? null, own.get(p)?.parts ?? null, own.get(p)?.failed_at ?? null, sent.has(p),
  ])
}

/** The SQL function upsert_codebase_chunks: one row per (app, path, name); a row sent without a vector keeps the stored one. */
function upsertParts(db: FakeDb, rows: Row[]): null {
  for (const row of rows) {
    const { embedding, ...rest } = row
    const found = db.table(PARTS).find((r) => r.project_id === row.project_id && r.file_path === row.file_path && r.symbol_name === row.symbol_name)
    if (found) Object.assign(found, rest, embedding ? { embedding_768: embedding } : {})
    else db.table(PARTS).push({ id: `part-${db.table(PARTS).length}`, ...rest, embedding_768: embedding ?? null })
  }
  return null
}

/** For FakeDb's `rpc` option. */
export function codeIndexRpc(db: FakeDb, fn: string, args: Record<string, unknown>): unknown {
  if (fn === 'codebase_index_state') return indexState(db, args)
  if (fn === 'upsert_codebase_chunks') return upsertParts(db, args.p_rows as Row[])
  return null
}
