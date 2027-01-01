import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { codeIsRead, keepReadable, loadCodeReading } from './code-index-use.ts'
import { createEmbedding } from './embeddings.ts'
import { isTestOrDocPath } from './fix-context.ts'
import { orFilterTerm } from './postgrest-filter.ts'
import { textForModel } from './report-for-model.ts'
import { indexAgeLine } from './index-age.ts'
import { log } from './logger.ts'
import { dbDiagnosticMessage, logDbFailure } from './error-codes.ts'

const ragLog = log.child('rag')

export interface CodeContext {
  filePath: string
  preview: string
  componentTag?: string
  similarity: number
  symbolName?: string | null
  signature?: string | null
  lineStart?: number | null
  lineEnd?: number | null
  /** The last time this was the file's text (withReadTimes); the packets for agents say so. */
  readAt?: string
  /** The report names this file; it stays ahead of files that are only similar. */
  named?: true
}

/** What the search looks for. */
interface CodeQuery {
  symptom?: string
  action?: string
  component?: string
  /** Files the report names (sourceNamedByReport in report-seeds.ts). Only paths the index holds come back, never this text. */
  named?: readonly string[]
}

export type RagSkipReason =
  | 'disabled'
  /** The app's repo, or the repo the matching files are from, has its indexing switched off. */
  | 'switched_off'
  /** Whether the code may be read could not be checked. */
  | 'not_checked'
  | 'empty_query'
  | 'embedding_failed'
  | 'rpc_failed'
  | 'no_matches'

/** Files a diagnosis gets from the search. */
const MATCHES = 5
/** What the search is asked for (its own limit), so that the places can be given out below. */
const HITS = 50
/** Of the matches, the most that may be files the report names. */
const NAMED_MATCHES = 3
/** Names looked up per report. */
const NAMES_READ = 8
/**
 * Of the matches, the most that may be a test or a doc. They repeat a feature's words, so they used to
 * take two of the five places; none at all would hide the file of a bug that is in a test.
 */
const TEST_MATCHES = 1

/**
 * The index's path for a name: the same path, or the only one that ends with it. First and last in
 * path order being the same file means it is the only one. A failed read finds nothing (logged).
 */
async function indexedPath(db: SupabaseClient, projectId: string, name: string): Promise<string | null> {
  const files = () => db.from('project_codebase_files').select('file_path').eq('project_id', projectId).is('tombstoned_at', null)
  const ending = `%/${orFilterTerm(name)}`
  const [same, first, last] = await Promise.all([
    files().eq('file_path', name).limit(1),
    files().like('file_path', ending).order('file_path', { ascending: true }).limit(1),
    files().like('file_path', ending).order('file_path', { ascending: false }).limit(1),
  ])
  const error = same.error ?? first.error ?? last.error
  if (error) {
    logDbFailure(ragLog, 'named file lookup failed', error, { projectId })
    return null
  }
  const path = (r: { data: unknown }) => (r.data as Array<{ file_path: string }> | null)?.[0]?.file_path ?? null
  return path(same) ?? (path(first) === path(last) ? path(first) : null)
}

/** The named files the index holds, the most exact names first. */
async function indexedPaths(db: SupabaseClient, projectId: string, names: readonly string[]): Promise<string[]> {
  const asked = [...new Set(names)].sort((a, b) => b.length - a.length).slice(0, NAMES_READ)
  const found = await Promise.all(asked.map((n) => indexedPath(db, projectId, n)))
  return [...new Set(found.filter((p): p is string => p !== null))].slice(0, NAMED_MATCHES)
}

export interface RagResult {
  files: CodeContext[]
  reason: RagSkipReason | 'ok'
  detail?: string
}

/** Back-compat wrapper used by callers that only need the list. */
export async function getRelevantCode(
  db: SupabaseClient,
  projectId: string,
  extraction: CodeQuery,
): Promise<CodeContext[]> {
  const r = await getRelevantCodeWithReason(db, projectId, extraction)
  return r.files
}

export async function getRelevantCodeWithReason(
  db: SupabaseClient,
  projectId: string,
  extraction: CodeQuery,
): Promise<RagResult> {
  // Before the embedding: an app without code pays for none.
  const reading = await loadCodeReading(db, projectId)
  if (reading.use === 'unknown') return { files: [], reason: 'not_checked' }
  if (reading.use === 'off') return { files: [], reason: 'switched_off' }
  if (!codeIsRead(reading.use)) return { files: [], reason: 'disabled' }

  // Report text: it leaves for the embedding provider cleaned, like every prompt.
  const queryText = [extraction.symptom, extraction.action, extraction.component]
    .filter((t): t is string => Boolean(t))
    .map(textForModel)
    .join(' ')

  if (!queryText.trim()) {
    return { files: [], reason: 'empty_query' }
  }

  let embedding: number[]
  try {
    embedding = await createEmbedding(queryText, { projectId, functionName: 'rag' })
  } catch (err) {
    const detail = String(err).slice(0, 240)
    ragLog.error('RAG embedding call failed', { projectId, err: detail })
    return { files: [], reason: 'embedding_failed', detail }
  }

  const search = (count: number, path: string | null) =>
    db.rpc('match_codebase_files', { query_embedding: embedding, match_project: projectId, match_count: count, path_prefix: path })
  const [{ data: files, error }, namedParts] = await Promise.all([
    search(HITS, null),
    // Of a named file, the part that fits the report best.
    indexedPaths(db, projectId, extraction.named ?? []).then((paths) => Promise.all(paths.map((p) => search(1, p)))),
  ])

  if (error) {
    // A gateway page collapses to its title, and an outage is a warn. A
    // statement timeout (57014) is a slow search and stays an error
    // (Sentry 7780281601).
    const detail = dbDiagnosticMessage(error.message).slice(0, 240)
    logDbFailure(ragLog, 'match_codebase_files rpc failed', error, { projectId, err: detail })
    return { files: [], reason: 'rpc_failed', detail }
  }

  const toContext = (f: Record<string, unknown>): CodeContext => ({
    filePath: f.file_path as string,
    preview: f.content_preview as string,
    componentTag: f.component_tag as string | undefined,
    similarity: f.similarity as number,
    symbolName: (f.symbol_name as string | null | undefined) ?? null,
    signature: (f.signature as string | null | undefined) ?? null,
    lineStart: (f.line_start as number | null | undefined) ?? null,
    lineEnd: (f.line_end as number | null | undefined) ?? null,
  })
  const named = namedParts.flatMap((r) => {
    if (r.error) logDbFailure(ragLog, 'named file not read', r.error, { projectId })
    return ((r.data ?? []) as Record<string, unknown>[]).map((f): CodeContext => ({ ...toContext(f), named: true }))
  })
  const namedPaths = new Set(named.map((f) => f.filePath))
  const similar = ((files ?? []) as Record<string, unknown>[]).map(toContext).filter((f) => !namedPaths.has(f.filePath))
  const mapped = [...named, ...similar]

  if (mapped.length === 0) {
    return { files: [], reason: 'no_matches' }
  }
  const kept = await keepReadable(db, projectId, reading, mapped, (f: CodeContext) => f.filePath)
  if (kept === null) return { files: [], reason: 'not_checked' }
  if (kept.length === 0) return { files: [], reason: 'switched_off', detail: 'the matching files are from a repo whose indexing is off' }
  return { files: pickMatches(kept), reason: 'ok' }
}

/** The places of a diagnosis, in order of fit: every named file, then at most TEST_MATCHES tests or docs while source is left. */
function pickMatches(files: readonly CodeContext[]): CodeContext[] {
  let tests = 0
  const first: CodeContext[] = []
  const later: CodeContext[] = []
  for (const f of files) {
    if (!f.named && isTestOrDocPath(f.filePath) && ++tests > TEST_MATCHES) later.push(f)
    else first.push(f)
  }
  return [...first, ...later].slice(0, MATCHES)
}

/**
 * Deterministic signals measured from the report itself (headroom pattern:
 * let the embedding propose, but re-rank with measured signals — embedding
 * similarity alone happily ranks a lookalike file above the one the failing
 * request actually hit).
 */
export interface RerankSignals {
  /** Component tag from Stage-1 extraction / widget element selector. */
  component?: string
  /** Route or URL path the user was on (e.g. '/checkout'). */
  route?: string
  /** Path of a failing captured network request (e.g. '/v1/orders'). */
  failingRequestPath?: string
}

const RERANK_BOOSTS = {
  component: 0.15,
  route: 0.1,
  failingRequestPath: 0.1,
} as const

function pathTokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2)
}

/**
 * Stable re-rank: similarity plus additive boosts when a file's path or
 * component tag overlaps a measured signal. Never removes files, only
 * reorders — the budget in formatCodeContext does the trimming. A file the
 * report names stays first: what it says beats how similar it looks.
 */
export function rerankCodeContext(files: CodeContext[], signals: RerankSignals): CodeContext[] {
  const componentTokens = signals.component ? pathTokens(signals.component) : []
  const routeTokens = signals.route ? pathTokens(signals.route) : []
  const requestTokens = signals.failingRequestPath ? pathTokens(signals.failingRequestPath) : []
  if (!componentTokens.length && !routeTokens.length && !requestTokens.length) return files

  const scored = files.map((f, index) => {
    const fileTokens = new Set(pathTokens(`${f.filePath} ${f.componentTag ?? ''} ${f.symbolName ?? ''}`))
    let score = f.similarity
    if (componentTokens.some((t) => fileTokens.has(t))) score += RERANK_BOOSTS.component
    if (routeTokens.some((t) => fileTokens.has(t))) score += RERANK_BOOSTS.route
    if (requestTokens.some((t) => fileTokens.has(t))) score += RERANK_BOOSTS.failingRequestPath
    return { f, score, index }
  })

  return scored
    .sort((a, b) => Number(b.f.named ?? false) - Number(a.f.named ?? false) || b.score - a.score || a.index - b.index)
    .map((s) => s.f)
}

/** ~4 chars/token; default keeps code context well under the model budget. */
const DEFAULT_CONTEXT_CHAR_BUDGET = 16_000

export function formatCodeContext(
  files: CodeContext[],
  opts: { maxChars?: number } = {},
): string {
  if (!files.length) return ''
  const maxChars = opts.maxChars ?? DEFAULT_CONTEXT_CHAR_BUDGET

  const blocks = files.map(f => {
    const head = f.symbolName
      ? `--- ${f.filePath}:${f.lineStart ?? '?'}-${f.lineEnd ?? '?'} :: ${f.symbolName} (similarity: ${f.similarity.toFixed(2)}) ---`
      : `--- ${f.filePath} (similarity: ${f.similarity.toFixed(2)}) ---`
    const age = indexAgeLine(f.readAt)
    return `${head}\n${age ? `${age}\n` : ''}${f.signature ? `${f.signature}\n` : ''}${f.preview}`
  })

  // Hard budget with an explicit truncation marker — the model (and anyone
  // reading the trace) must know context was dropped, never guess.
  const kept: string[] = []
  let used = 0
  for (const block of blocks) {
    if (used + block.length > maxChars) {
      // A first block that alone exceeds the budget is cut, not sent whole.
      if (kept.length === 0) kept.push(`${block.slice(0, maxChars)}\n... truncated (context budget ${maxChars} chars)`)
      const omitted = blocks.length - kept.length
      if (omitted > 0) kept.push(`... ${omitted} more file(s) omitted (context budget ${maxChars} chars)`)
      break
    }
    kept.push(block)
    used += block.length + 2
  }
  return kept.join('\n\n')
}
