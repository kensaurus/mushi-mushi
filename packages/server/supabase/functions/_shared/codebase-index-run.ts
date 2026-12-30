/**
 * FILE: packages/server/supabase/functions/_shared/codebase-index-run.ts
 * PURPOSE: Put a list of files into the codebase index, a few at a time.
 *          The sweep, a push and a stack-frame run all go through indexFiles.
 *
 * Every group of files is finished before the next is read: parts written,
 * parts that no longer exist marked as deleted, then the blob id recorded. A
 * run that is stopped in the middle loses one group, never the rest, and a
 * file's blob id is only ever stored beside the parts it was made from.
 *
 * `read` and `embed` are injected, so the tests run it without GitHub, OpenAI
 * or Deno.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { chunk, sha256Hex, type SymbolChunk } from './code-indexer.ts'
import { chunkKey, planChunkWrites, type PlannedChunk, type StoredChunk } from './codebase-index-plan.ts'
import { CODEBASE_CHUNK_UPSERT_BATCH, upsertCodebaseChunks, type CodebaseChunkWrite } from './codebase-chunk-upsert.ts'
import { dbDiagnosticMessage, logDbFailure } from './error-codes.ts'
import { GITHUB_CALLS_KEPT, blobGroups, type BlobRead, type TreeFile } from './github-blobs.ts'
import { extractImportSpecifiers } from './import-resolve.ts'
import type { IndexBudget, IndexedFile, IndexState } from './index-work.ts'
import { log as rootLog } from './logger.ts'
import { pgSafeSlice, pgSafeText } from './pg-text.ts'

const log = rootLog.child('codebase-index')

/** Files read, embedded and recorded together. */
const FILES_PER_GROUP = 25
/**
 * Bytes of source per group, unless one file alone has more. A run stops only
 * between groups, so a group must stay small: dense code has a part every 400
 * to 1,000 bytes, which makes this 100 to 250 parts, about 0.2 s.
 */
const BYTES_PER_GROUP = 100_000
/** Embeddings per request; the API takes 2,048, smaller batches keep the token rate even. */
const DEFAULT_EMBED_BATCH = 96
/** Rows with a new vector per write: one is about 30 KB of JSON. */
const EMBEDDED_ROWS_PER_WRITE = 10
/** PostgREST answers at most this many rows, whatever is asked for. */
const PAGE = 1_000
const EMBEDDING_MODEL = 'text-embedding-3-small'
const STATE_TABLE = 'project_codebase_index_files'

interface IndexChunk extends PlannedChunk {
  chunk: SymbolChunk
  text: string
}

/**
 * One file's parts, hashed, with the whole file's imports. Two parts of one
 * name (overloads) share a row, so only the last is kept: the others would
 * differ from the stored text and be embedded on every run.
 */
async function chunksForFile(path: string, rawSource: string): Promise<IndexChunk[]> {
  // A NUL in a source file failed every chunk row of it (MUSHI-MUSHI-SERVER-2B).
  const source = pgSafeText(rawSource)
  const imports = extractImportSpecifiers(source)
  const byName = new Map<string | null, SymbolChunk>()
  for (const ch of chunk(path, source)) byName.set(ch.symbolName, ch)
  const out: IndexChunk[] = []
  for (const ch of byName.values()) {
    out.push({
      path,
      symbolName: ch.symbolName,
      hash: await sha256Hex(ch.body),
      imports,
      lineStart: ch.lineStart,
      lineEnd: ch.lineEnd,
      chunk: ch,
      text: `${path}::${ch.symbolName ?? 'whole'}\n${ch.body}`,
    })
  }
  return out
}

interface StoredRow extends StoredChunk {
  id: string
  file_path: string
  symbol_name: string | null
}

/**
 * Every stored part of `paths`, deleted ones included. Paged: a file can have
 * hundreds of parts and one answer holds 1,000 rows. A failed read throws:
 * guessing "nothing stored" would embed everything again, guessing "all
 * stored" would skip changed code.
 */
async function loadStoredRows(
  db: SupabaseClient,
  projectId: string,
  paths: readonly string[],
): Promise<{ rows: StoredRow[]; withVector: Set<string> }> {
  const rows: StoredRow[] = []
  const withVector = new Set<string>()
  for (const vector of [false, true]) {
    for (let from = 0; ; from += PAGE) {
      let q = db
        .from('project_codebase_files')
        .select('id, file_path, symbol_name, content_hash, imports, tombstoned_at, line_start, line_end')
        .eq('project_id', projectId)
        .in('file_path', paths as string[])
      q = vector ? q.not('embedding_768', 'is', null) : q.is('embedding_768', null)
      const { data, error } = await q.order('id', { ascending: true }).range(from, from + PAGE - 1)
      if (error) throw new Error(`stored chunk lookup failed: ${error.message}`)
      for (const r of (data ?? []) as StoredRow[]) {
        rows.push(r)
        if (vector) withVector.add(r.id)
      }
      if ((data?.length ?? 0) < PAGE) break
    }
  }
  return { rows, withVector }
}

/** Row columns for a part, without the vector. */
function chunkRow(projectId: string, c: IndexChunk): CodebaseChunkWrite {
  return {
    project_id: projectId,
    file_path: c.path,
    symbol_name: c.chunk.symbolName,
    signature: c.chunk.signature,
    line_start: c.chunk.lineStart,
    line_end: c.chunk.lineEnd,
    language: c.chunk.language,
    content_hash: c.hash,
    content_preview: pgSafeSlice(c.chunk.body, 600),
    imports: c.imports,
    last_modified: new Date().toISOString(),
    tombstoned_at: null,
  }
}

/** What the index holds for each path of the app, and the blob ids recorded for this repo. Throws on a read error. */
export async function loadIndexState(db: SupabaseClient, projectId: string, repoId: string): Promise<IndexState> {
  const { data, error } = await db.rpc('codebase_index_state', { p_project: projectId, p_repo: repoId })
  if (error) throw new Error(`index state lookup failed: ${error.message}`)
  const out = new Map<string, IndexedFile>()
  type Row = [string, string | null, string | null, number | null, string | null, boolean]
  for (const [path, writtenAt, sha, parts, failedAt, uploaded] of (data ?? []) as Row[]) {
    out.set(path, { live: writtenAt !== null, sha, parts, writtenAt, failedAt, uploaded })
  }
  return out
}

/**
 * Mark every part of `paths` as deleted, and forget their blob ids. The rows
 * and their vectors stay, so a file that comes back is found again without a
 * new embedding. Throws on a write error.
 */
export async function removeFromIndex(db: SupabaseClient, projectId: string, paths: readonly string[]): Promise<number> {
  for (let i = 0; i < paths.length; i += 100) {
    const some = paths.slice(i, i + 100)
    const { error } = await db
      .from('project_codebase_files')
      .update({ tombstoned_at: new Date().toISOString() })
      .eq('project_id', projectId)
      .in('file_path', some)
      .is('tombstoned_at', null)
    if (error) throw new Error(`marking files as deleted failed: ${error.message}`)
    const { error: stateErr } = await db.from(STATE_TABLE).delete().eq('project_id', projectId).in('file_path', some)
    if (stateErr) throw new Error(`forgetting the blob ids of deleted files failed: ${stateErr.message}`)
  }
  return paths.length
}

/**
 * `mushi index` stored this file: no repo's blob id describes the parts any
 * more, and no tree may call the file gone. Best effort, like the upload's own
 * writes: without it the next sweep that reads the file corrects the index.
 */
export async function noteUploadedFile(db: SupabaseClient, projectId: string, path: string): Promise<void> {
  const { error } = await db.from(STATE_TABLE).delete().eq('project_id', projectId).eq('file_path', path)
  const { error: insertErr } = error
    ? { error }
    : await db.from(STATE_TABLE).insert({ project_id: projectId, repo_id: null, file_path: path })
  if (insertErr) log.warn('uploaded file not noted', { projectId, err: dbDiagnosticMessage(insertErr.message) })
}

/**
 * `mushi index ./src` once stored `app.ts` for the file it now calls `src/app.ts`; the command names
 * that path when the repo has no file there. That entry may go only in an app whose entries can only
 * come from the command: with a connected repo, reading the repo settles what is gone. 'held': the
 * index lists it as sent; 'may go': it is not listed; null: leave it. Throws on a read error.
 */
export async function formerUpload(db: SupabaseClient, projectId: string, path: string, formerPath: string): Promise<'held' | 'may go' | null> {
  if (!formerPath || !path.endsWith(`/${formerPath}`)) return null
  const { data: repos, error } = await db.from('project_repos').select('id').eq('project_id', projectId).limit(1)
  if (error) throw new Error(error.message)
  if (repos.length > 0) return null
  const { data: listed, error: listErr } = await db.from(STATE_TABLE).select('repo_id')
    .eq('project_id', projectId).eq('file_path', formerPath)
  if (listErr) throw new Error(listErr.message)
  if (listed.some((r: { repo_id: string | null }) => r.repo_id)) return null
  return listed.length > 0 ? 'held' : 'may go'
}

/** Marks that old entry as deleted. Best effort, like `noteUploadedFile`; a read that fails removes nothing. */
export async function clearFormerUpload(db: SupabaseClient, projectId: string, path: string, formerPath: string): Promise<void> {
  try {
    if (await formerUpload(db, projectId, path, formerPath)) await removeFromIndex(db, projectId, [formerPath])
  } catch (err) {
    log.warn('former path of an uploaded file not cleared', { projectId, err: dbDiagnosticMessage(err instanceof Error ? err.message : String(err)) })
  }
}

export interface IndexRunResult {
  /** Files whose current version the index now holds. */
  done: string[]
  /** Of those, the files with a part that was written or marked as deleted. */
  written: string[]
  /** Parts embedded (new or changed text). */
  inserted: number
  /** Parts whose text was the same but whose row was refreshed; no embedding paid. */
  refreshed: number
  /** Parts left alone. */
  unchanged: number
  /** Parts of finished files that no longer exist (a removed or renamed function). */
  removedParts: number
  /** Parts whose embedding failed, and parts whose write failed. */
  embedFailures: number
  writeFailures: number
  lastError?: string
  /** Files that can never be indexed (gone, empty, too large). */
  unstorable: number
  fetchErrors: number
  lastFetchError?: string
  /** Why the run ended before the last file. */
  stopped: 'budget' | 'github_calls' | 'embedding' | null
}

/** Bring `files` up to date in the index, in the order given, until the budget or GitHub's allowance ends. */
export async function indexFiles(
  db: SupabaseClient,
  args: {
    projectId: string
    /** Null: a file sent with `mushi index`; the caller notes it (noteUploadedFile). */
    repoId: string | null
    files: readonly TreeFile[]
    state: IndexState
    budget: IndexBudget
    read: (files: readonly TreeFile[]) => Promise<{ reads: BlobRead[]; remaining: number | null }>
    embed: (texts: string[]) => Promise<number[][]>
    embedBatch?: number
    /** Pause between embedding requests. */
    throttleMs?: number
  },
): Promise<IndexRunResult> {
  const { projectId, repoId, budget } = args
  const embedBatch = args.embedBatch ?? DEFAULT_EMBED_BATCH
  const out: IndexRunResult = {
    done: [], written: [], inserted: 0, refreshed: 0, unchanged: 0, removedParts: 0, embedFailures: 0, writeFailures: 0,
    unstorable: 0, fetchErrors: 0, stopped: null,
  }

  let next = 0
  while (next < args.files.length) {
    const room = budget.room()
    if (room === 0) {
      out.stopped = 'budget'
      break
    }
    const group = blobGroups(args.files.slice(next, next + Math.min(FILES_PER_GROUP, room)), BYTES_PER_GROUP)[0]
    next += group.length
    if ((group[0].size ?? 0) > BYTES_PER_GROUP) {
      // One very large file could use up what is left of this run. Noted as
      // failed until it is done, it is read last next time, with a whole run
      // for itself if need be.
      await recordFiles(db, args, { complete: [], failed: [group[0].path] })
    }
    const { reads, remaining } = await args.read(group)

    const failed = new Set<string>()
    const chunks: IndexChunk[] = []
    const partsOf = new Map<string, Set<string | null>>()
    const shaOf = new Map<string, string | null>()
    for (const r of reads) {
      shaOf.set(r.path, r.sha)
      if ('skip' in r && r.skip === 'error') {
        failed.add(r.path)
        out.fetchErrors++
        out.lastFetchError = r.detail
        continue
      }
      const own = 'text' in r ? await chunksForFile(r.path, r.text) : []
      if ('skip' in r) out.unstorable++
      partsOf.set(r.path, new Set(own.map((c) => c.symbolName)))
      chunks.push(...own)
    }

    const readable = [...partsOf.keys()]
    const { rows, withVector } = readable.length > 0
      ? await loadStoredRows(db, projectId, readable)
      : { rows: [], withVector: new Set<string>() }
    const stored = new Map(rows.filter((r) => withVector.has(r.id)).map((r) => [chunkKey(r.file_path, r.symbol_name), r]))
    const plan = planChunkWrites(chunks, stored)
    out.unchanged += plan.unchanged
    const touched = new Set<string>()

    for (let i = 0; i < plan.refresh.length; i += CODEBASE_CHUNK_UPSERT_BATCH) {
      const batch = plan.refresh.slice(i, i + CODEBASE_CHUNK_UPSERT_BATCH)
      const { error } = await upsertCodebaseChunks(db, batch.map((c) => chunkRow(projectId, c)))
      if (error) {
        out.writeFailures += batch.length
        out.lastError = `chunk refresh failed: ${error.message}`
        logDbFailure(log, 'chunk refresh failed', error, { projectId, batchSize: batch.length, error: dbDiagnosticMessage(error.message) })
        for (const c of batch) failed.add(c.path)
        continue
      }
      out.refreshed += batch.length
      for (const c of batch) touched.add(c.path)
    }

    for (let i = 0; i < plan.embed.length; i += embedBatch) {
      const batch = plan.embed.slice(i, i + embedBatch)
      if (out.stopped === 'embedding') {
        for (const c of batch) failed.add(c.path)
        continue
      }
      let vectors: number[][]
      try {
        vectors = await args.embed(batch.map((c) => c.text))
      } catch (err) {
        // The call has its own retries: when it gives up, the rest of this run would fail the same way.
        out.embedFailures += batch.length
        out.lastError = err instanceof Error ? err.message : String(err)
        out.stopped = 'embedding'
        log.warn('batch embed failed', { projectId, batchSize: batch.length, firstPath: batch[0]?.path, error: out.lastError.slice(0, 240) })
        for (const c of batch) failed.add(c.path)
        continue
      }
      const withVectors = batch.map((c, j) => ({ c, row: { ...chunkRow(projectId, c), embedding: vectors[j], embedding_model: EMBEDDING_MODEL } }))
      for (let j = 0; j < withVectors.length; j += EMBEDDED_ROWS_PER_WRITE) {
        const some = withVectors.slice(j, j + EMBEDDED_ROWS_PER_WRITE)
        const { error } = await upsertCodebaseChunks(db, some.map((s) => s.row))
        if (!error) {
          out.inserted += some.length
          for (const s of some) touched.add(s.c.path)
          continue
        }
        // One bad row fails the whole write, so each gets its own try.
        for (const s of some) {
          const { error: one } = await upsertCodebaseChunks(db, [s.row])
          if (!one) {
            out.inserted++
            touched.add(s.c.path)
            continue
          }
          out.writeFailures++
          out.lastError = `chunk upsert failed: ${one.message}`
          failed.add(s.c.path)
          // An outage is a warn (the next run writes it); a coded failure, 57014 included, stays an error (Sentry 7772326346).
          logDbFailure(log, 'chunk upsert failed', one, { projectId, path: s.c.path, symbolName: s.c.symbolName, error: dbDiagnosticMessage(one.message) })
        }
      }
      if (args.throttleMs && i + embedBatch < plan.embed.length) await new Promise((r) => setTimeout(r, args.throttleMs))
    }

    // A function that was removed or renamed left its part behind for good, and searches kept finding it.
    const leftover = rows.filter((r) =>
      r.tombstoned_at === null && !failed.has(r.file_path) && !partsOf.get(r.file_path)?.has(r.symbol_name))
    for (let i = 0; i < leftover.length; i += 100) {
      const some = leftover.slice(i, i + 100)
      const { error } = await db
        .from('project_codebase_files')
        .update({ tombstoned_at: new Date().toISOString() })
        .in('id', some.map((r) => r.id))
      if (error) {
        out.writeFailures += some.length
        out.lastError = `marking removed parts failed: ${error.message}`
        logDbFailure(log, 'marking removed parts failed', error, { projectId, error: dbDiagnosticMessage(error.message) })
        for (const r of some) failed.add(r.file_path)
        continue
      }
      out.removedParts += some.length
      for (const r of some) touched.add(r.file_path)
    }

    const complete = readable.filter((p) => !failed.has(p))
    const recordErr = await recordFiles(db, args, {
      complete: complete.map((path) => ({ path, sha: shaOf.get(path) ?? null, parts: partsOf.get(path)!.size })),
      failed: [...failed],
    })
    if (recordErr) {
      out.writeFailures++
      out.lastError = recordErr
    } else {
      out.done.push(...complete)
    }
    out.written.push(...complete.filter((p) => touched.has(p)))

    budget.spend({ files: group.length, checked: chunks.length, embedded: plan.embed.length })
    if (out.stopped) break
    if (remaining !== null && remaining < GITHUB_CALLS_KEPT && next < args.files.length) {
      out.stopped = 'github_calls'
      break
    }
  }
  return out
}

/** Record the blob ids of finished files, and when the others failed. Null, or why it did not work. */
async function recordFiles(
  db: SupabaseClient,
  args: { projectId: string; repoId: string | null; state: IndexState },
  files: { complete: Array<{ path: string; sha: string | null; parts: number }>; failed: string[] },
): Promise<string | null> {
  if (args.repoId === null) return null
  const now = new Date().toISOString()
  const key = { project_id: args.projectId, repo_id: args.repoId }
  const onConflict = 'project_id,repo_id,file_path'
  // A file read by path from a cut tree can lack a blob id: nothing to record, and it is read again.
  const complete = files.complete
    .filter((f) => f.sha !== null)
    .map((f) => ({ ...key, file_path: f.path, blob_sha: f.sha, parts: f.parts, indexed_at: now, failed_at: null }))
  if (complete.length > 0) {
    const { error } = await db.from(STATE_TABLE).upsert(complete, { onConflict })
    if (error) return `recording the indexed files failed: ${error.message}`
    const uploaded = complete.map((f) => f.file_path).filter((p) => args.state.get(p)?.uploaded)
    if (uploaded.length > 0) {
      const { error: upErr } = await db.from(STATE_TABLE).delete()
        .eq('project_id', args.projectId).is('repo_id', null).in('file_path', uploaded)
      if (upErr) return `recording the indexed files failed: ${upErr.message}`
    }
  }
  if (files.failed.length > 0) {
    // The blob id of the last good version stays: only `failed_at` is written.
    const { error } = await db.from(STATE_TABLE)
      .upsert(files.failed.map((path) => ({ ...key, file_path: path, failed_at: now })), { onConflict })
    if (error) return `recording the failed files failed: ${error.message}`
  }
  return null
}
