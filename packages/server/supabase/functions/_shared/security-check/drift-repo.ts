/**
 * FILE: packages/server/supabase/functions/_shared/security-check/drift-repo.ts
 * PURPOSE: Read the SQL migrations of the app's connected GitHub repo for the
 *          "made outside your migrations" check (drift.ts), through the same
 *          GitHub App reader the recipe and the AI scan use (recipe-github.ts).
 *          The default branch at one pinned commit; nothing is cloned or kept.
 *
 * A partial read can not say what is missing, so anything short of every
 * migration file read whole is "not checked", with the reason. Never a pass.
 */

import type { getServiceClient } from '../db.ts'
import type { RecipeRepo, RecipeRepoResolution, TreeEntry } from '../recipe-github.ts'
import { migrationPaths } from './drift.ts'

type Db = ReturnType<typeof getServiceClient>

/**
 * At most this many migration files, and bytes in all, per run. The scan runs in one edge function
 * (2 s of CPU, 256 MB): reading and parsing 5 MB of SQL (1,286 files) takes about 50 ms, so 16 MB
 * keeps the drift check far below both limits. A bigger repo is "not checked", with the reason.
 */
export const MAX_MIGRATION_FILES = 3000
export const MAX_MIGRATION_BYTES = 16 * 1024 * 1024
/** Files at most this size are read in GraphQL batches; larger ones one by one. */
const BATCH_READ_MAX = 400 * 1024
/** Largest single file read. */
const MAX_FILE_BYTES = 8 * 1024 * 1024

export type RepoMigrations =
  | { ok: true; repo: string; sha: string; files: Array<{ path: string; text: string }> }
  | { ok: false; reason: string }

export interface RepoReaderDeps {
  resolveRepo: (db: Db, projectId: string) => Promise<RecipeRepoResolution>
  getDefaultHead: (repo: RecipeRepo) => Promise<{ branch: string; sha: string }>
  listTree: (repo: RecipeRepo, sha: string) => Promise<{ entries: TreeEntry[]; truncated: boolean }>
  readBlobs: (repo: RecipeRepo, sha: string, paths: readonly string[]) => Promise<Map<string, string | null>>
  readBlobText: (repo: RecipeRepo, blobSha: string, size: number, maxBytes: number) => Promise<string | null>
}

export async function readRepoMigrations(db: Db, projectId: string, deps: RepoReaderDeps): Promise<RepoMigrations> {
  const res = await deps.resolveRepo(db, projectId)
  if (!res.ok) {
    return { ok: false, reason: res.repoConnected ? `${res.reason} Reconnect GitHub (Connect › GitHub) so Mushi Mushi can read your migrations.` : 'No GitHub repo is connected to this app, so Mushi Mushi cannot compare your live database with your migrations. Connect it under Connect › GitHub.' }
  }
  const repo = res.repo
  const name = `${repo.ref.owner}/${repo.ref.repo}`
  try {
    const head = await deps.getDefaultHead(repo)
    const tree = await deps.listTree(repo, head.sha)
    if (tree.truncated) return { ok: false, reason: `${name} is too large for GitHub to list in one read, so Mushi Mushi could not find every migration.` }
    const paths = migrationPaths(tree.entries)
    if (paths.length === 0) return { ok: false, reason: `No SQL migrations found in ${name} at ${head.sha.slice(0, 7)} (Mushi Mushi looked for supabase/, migrations/ and schemas/ folders).` }
    if (paths.length > MAX_MIGRATION_FILES) return { ok: false, reason: `${name} has ${paths.length} SQL migration files, more than the ${MAX_MIGRATION_FILES} Mushi Mushi reads in one run.` }
    const size = new Map(tree.entries.map((e) => [e.path, e]))
    const total = paths.reduce((n, p) => n + (size.get(p)?.size ?? 0), 0)
    if (total > MAX_MIGRATION_BYTES) return { ok: false, reason: `${name}'s SQL migrations are ${Math.round(total / 1048576)} MB, more than the ${MAX_MIGRATION_BYTES / 1048576} MB Mushi Mushi reads in one run.` }
    const small = paths.filter((p) => (size.get(p)?.size ?? 0) <= BATCH_READ_MAX)
    const large = paths.filter((p) => (size.get(p)?.size ?? 0) > BATCH_READ_MAX)
    const texts = small.length ? await deps.readBlobs(repo, head.sha, small) : new Map<string, string | null>()
    for (const p of large) {
      const e = size.get(p)!
      texts.set(p, e.size > MAX_FILE_BYTES ? null : await deps.readBlobText(repo, e.sha, e.size, MAX_FILE_BYTES))
    }
    const files: Array<{ path: string; text: string }> = []
    const unread: string[] = []
    for (const p of paths) {
      const t = texts.get(p)
      if (typeof t === 'string') files.push({ path: p, text: t })
      else unread.push(p)
    }
    if (unread.length) return { ok: false, reason: `Mushi Mushi could not read ${unread.length} of ${paths.length} SQL files in ${name} (for example ${unread[0]}), and a partial read cannot say what is missing.` }
    return { ok: true, repo: name, sha: head.sha, files }
  } catch (e) {
    return { ok: false, reason: `Mushi Mushi could not read ${name}: ${String((e as Error)?.message ?? e).slice(0, 160)}.` }
  }
}
