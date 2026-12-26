/**
 * Pure helpers for codebase Understand features — chat prompts, tour ordering,
 * import-impact analysis. Imported by api/routes/codebase-understand.ts and
 * unit-tested from packages/server/src/__tests__/codebase-understand.test.ts.
 */

import { withPlainWriting } from './plain-writing.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { createEmbedding } from './embeddings.ts'
import { formatCodeContext, type CodeContext } from './rag.ts'
import { hitsToAskFor, keepReadable, loadCodeReading, type CodeReading, type OffRepo } from './code-index-use.ts'
import { pathMatchesScope, type CodebaseScopeSettings } from './codebase-scope.ts'
import { createImportResolver, extractImportSpecifiers } from './import-resolve.ts'
import type { CompactFileGraph, IndexedFileRow } from './codebase-graph-build.ts'
import { listIndexedFileRows } from './codebase-graph-write.ts'

export interface CodebaseCitation {
  file_path: string
  line_start: number | null
  line_end: number | null
  symbol_name: string | null
  similarity?: number
}

export interface ExploreGraphNode {
  id: string
  label: string
  node_type: 'code_file' | 'code_symbol'
  metadata: {
    file_path: string
    symbol_name: string | null
    layer: string
    content_preview: string | null
  }
}

export interface ExploreGraphEdge {
  id: string
  source_node_id: string
  target_node_id: string
  edge_type: string
}

export interface TourStop {
  order: number
  title: string
  rationale: string
  node_ids: string[]
  file_paths: string[]
  layer: string
}

export interface DomainStep {
  id: string
  name: string
  description: string
  file_paths: string[]
}

export interface DomainFlow {
  id: string
  name: string
  description: string
  steps: DomainStep[]
}

export interface DomainView {
  id: string
  name: string
  description: string
  flows: DomainFlow[]
}

export type ExploreLayer = 'ui' | 'lib' | 'backend' | 'test' | 'config' | 'other'

/** Heuristic architectural layer from file path — shared by explore graph + stats. */
export function detectExploreLayer(filePath: string): ExploreLayer {
  const p = filePath.toLowerCase().replace(/\\/g, '/')
  if (/(^|\/)(tests?|__tests?__|spec|e2e|cypress|playwright)\//.test(p) || /\.(test|spec)\.[jt]sx?$/.test(p)) return 'test'
  if (/(^|\/)(server|api|edge-function|supabase\/functions|backend|routes?)\//.test(p)) return 'backend'
  if (/(^|\/)(app|pages?|screens?|views?|components?|layouts?|ui)\//u.test(p) || /\.(tsx|jsx)$/u.test(p)) return 'ui'
  if (/(^|\/)(lib|libs?|utils?|helpers?|hooks?|contexts?|shared|common|core)\//u.test(p)) return 'lib'
  if (
    /(^|\/)(config|configs?|tooling|scripts?|deploy|\.github|build)\//u.test(p) ||
    /\.(json|yaml|yml|toml|mjs|cjs)$/u.test(p) ||
    /^(vite|next|tailwind|tsconfig|package|turbo)/.test(p.split('/').pop() ?? '')
  ) {
    return 'config'
  }
  return 'other'
}

/** Rows the row-based edge build reads (the fallback when no stored graph exists). */
export interface ImportEdgeRow {
  id: string
  file_path: string
  symbol_name: string | null
  content_preview: string | null
  /** Specifiers of the whole file, stored at index time. */
  imports?: string[] | null
}

/**
 * File-to-file import edges from index rows. Each file's stored `imports`
 * plus the specifiers in its preview, resolved by import-resolve.ts (aliases,
 * workspace packages, `.js` → `.ts`, index files). Symbol rows add nothing:
 * their imports repeat the file's.
 */
export function buildImportEdges(rows: ImportEdgeRow[]): ExploreGraphEdge[] {
  const fileRows = rows.filter((r) => !r.symbol_name)
  const nodeByPath = new Map(fileRows.map((r) => [r.file_path, r.id]))
  const specsById = new Map<string, Set<string>>()
  const bare: string[] = []
  for (const row of fileRows) {
    const specs = new Set<string>(row.imports ?? [])
    if (row.content_preview) for (const s of extractImportSpecifiers(row.content_preview)) specs.add(s)
    for (const s of specs) if (!s.startsWith('.')) bare.push(s)
    specsById.set(row.id, specs)
  }
  const resolver = createImportResolver(nodeByPath.keys(), { specifiers: bare })
  const edges: ExploreGraphEdge[] = []
  const seen = new Set<string>()
  for (const row of fileRows) {
    for (const imp of specsById.get(row.id) ?? []) {
      const target = resolver.resolve(row.file_path, imp)
      const targetId = target ? nodeByPath.get(target) : undefined
      if (!targetId || targetId === row.id) continue
      const key = `${row.id}→${targetId}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({ id: key, source_node_id: row.id, target_node_id: targetId, edge_type: 'imports' })
    }
  }
  return edges
}

/**
 * Explore nodes and edges from a stored graph's compact file layer. Node ids
 * are the file paths, so the files view, the Tour and Impact agree on them.
 */
export function exploreGraphFromFileGraph(
  fg: CompactFileGraph,
  keep: (path: string) => boolean = () => true,
): { nodes: ExploreGraphNode[]; edges: ExploreGraphEdge[]; lines: Map<string, number> } {
  const nodes: ExploreGraphNode[] = []
  const kept = new Set<number>()
  const lines = new Map<string, number>()
  fg.paths.forEach((p, i) => {
    if (!keep(p)) return
    kept.add(i)
    if (fg.lines[i]) lines.set(p, fg.lines[i])
    nodes.push({
      id: p,
      label: p.split('/').pop() ?? p,
      node_type: 'code_file',
      metadata: { file_path: p, symbol_name: null, layer: detectExploreLayer(p), content_preview: null },
    })
  })
  const edges: ExploreGraphEdge[] = []
  for (let i = 0; i + 1 < fg.edges.length; i += 2) {
    const a = fg.edges[i]
    const b = fg.edges[i + 1]
    if (!kept.has(a) || !kept.has(b)) continue
    const s = fg.paths[a]
    const t = fg.paths[b]
    edges.push({ id: `${s}→${t}`, source_node_id: s, target_node_id: t, edge_type: 'imports' })
  }
  return { nodes, edges, lines }
}

/** A stored compact file graph, or null when none was built yet (or the read failed). */
export async function loadCompactFileGraph(db: SupabaseClient, projectId: string): Promise<CompactFileGraph | null> {
  const { data, error } = await db
    .from('project_codebase_graph')
    .select('file_graph:graph->fileGraph')
    .eq('project_id', projectId)
    .maybeSingle()
  if (error || !data) return null
  const fg = (data as { file_graph?: unknown }).file_graph as CompactFileGraph | null | undefined
  if (!fg || fg.v !== 1 || !Array.isArray(fg.paths) || !Array.isArray(fg.edges)) return null
  return fg
}

/** Topological-ish ordering: config/lib first, ui/backend next, tests last. */
export function orderTourStops(
  nodes: ExploreGraphNode[],
  edges: ExploreGraphEdge[],
  maxStops = 10,
): TourStop[] {
  const fileNodes = nodes.filter((n) => n.node_type === 'code_file')
  if (fileNodes.length === 0) return []

  const inDegree = new Map<string, number>()
  const outEdges = new Map<string, string[]>()
  for (const n of fileNodes) {
    inDegree.set(n.id, 0)
    outEdges.set(n.id, [])
  }
  for (const e of edges) {
    if (!inDegree.has(e.source_node_id) || !inDegree.has(e.target_node_id)) continue
    inDegree.set(e.target_node_id, (inDegree.get(e.target_node_id) ?? 0) + 1)
    outEdges.get(e.source_node_id)!.push(e.target_node_id)
  }

  const layerRank: Record<string, number> = {
    config: 0,
    lib: 1,
    backend: 2,
    ui: 3,
    other: 4,
    test: 5,
  }

  const sorted = [...fileNodes].sort((a, b) => {
    const la = layerRank[a.metadata.layer] ?? 4
    const lb = layerRank[b.metadata.layer] ?? 4
    if (la !== lb) return la - lb
    return (inDegree.get(a.id) ?? 0) - (inDegree.get(b.id) ?? 0)
  })

  const picked: ExploreGraphNode[] = []
  const seenLayers = new Set<string>()
  for (const n of sorted) {
    if (picked.length >= maxStops) break
    const layer = n.metadata.layer
    if (seenLayers.has(layer) && picked.length >= 3) continue
    picked.push(n)
    seenLayers.add(layer)
  }
  while (picked.length < Math.min(maxStops, fileNodes.length)) {
    const next = sorted.find((n) => !picked.includes(n))
    if (!next) break
    picked.push(next)
  }

  return picked.map((n, i) => ({
    order: i + 1,
    title: n.label,
    rationale: tourRationale(n.metadata.layer, inDegree.get(n.id) ?? 0, outEdges.get(n.id)?.length ?? 0),
    node_ids: [n.id],
    file_paths: [n.metadata.file_path],
    layer: n.metadata.layer,
  }))
}

function tourRationale(layer: string, inCount: number, outCount: number): string {
  const layerHint: Record<string, string> = {
    config: 'Configuration and tooling — start here to see how the project is wired.',
    lib: 'Shared library code — utilities and helpers other layers depend on.',
    backend: 'Server/API layer — where business logic and data access live.',
    ui: 'User-facing surfaces — pages, components, and screens.',
    test: 'Test coverage — how behaviour is verified.',
    other: 'Supporting code — review to see how it connects to the rest.',
  }
  const base = layerHint[layer] ?? layerHint.other
  if (inCount === 0 && outCount > 0) return `${base} Nothing imports this file yet — it is a root of the dependency tree.`
  if (outCount === 0) return `${base} A leaf node — few outgoing dependencies.`
  return `${base} ${inCount} incoming · ${outCount} outgoing import${outCount === 1 ? '' : 's'}.`
}

/** Find all nodes that transitively depend on changed file paths. */
export function computeImportImpact(
  changedPaths: string[],
  nodes: ExploreGraphNode[],
  edges: ExploreGraphEdge[],
): { affected_node_ids: string[]; affected_file_paths: string[] } {
  const normalized = new Set(changedPaths.map((p) => p.replace(/\\/g, '/').replace(/^\.\//, '')))
  const fileNodes = nodes.filter((n) => n.node_type === 'code_file')
  const pathToId = new Map(fileNodes.map((n) => [n.metadata.file_path, n.id]))
  const idToPath = new Map(fileNodes.map((n) => [n.id, n.metadata.file_path]))

  const seedIds = new Set<string>()
  for (const p of normalized) {
    const id = pathToId.get(p)
    if (id) seedIds.add(id)
  }

  const reverse = new Map<string, string[]>()
  for (const e of edges) {
    if (!reverse.has(e.target_node_id)) reverse.set(e.target_node_id, [])
    reverse.get(e.target_node_id)!.push(e.source_node_id)
  }

  const affected = new Set<string>(seedIds)
  const queue = [...seedIds]
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const src of reverse.get(cur) ?? []) {
      if (affected.has(src)) continue
      affected.add(src)
      queue.push(src)
    }
  }

  const affectedIds = [...affected]
  const affectedPaths = affectedIds
    .map((id) => idToPath.get(id))
    .filter((p): p is string => !!p)

  return { affected_node_ids: affectedIds, affected_file_paths: affectedPaths }
}

export function hitsToCitations(hits: CodeContext[]): CodebaseCitation[] {
  return hits.map((h) => ({
    file_path: h.filePath,
    line_start: h.lineStart ?? null,
    line_end: h.lineEnd ?? null,
    symbol_name: h.symbolName ?? null,
    similarity: h.similarity,
  }))
}

export function buildCodebaseChatSystemPrompt(args: {
  projectName: string | null
  codeContext: string
  citations: CodebaseCitation[]
  fileFocus?: { file_path: string; symbol_name?: string | null } | null
  outputLanguage?: string
  personaDepth?: 'quick' | 'beginner' | 'advanced'
}): string {
  const focusLine = args.fileFocus
    ? `\nThe user is focused on \`${args.fileFocus.file_path}${args.fileFocus.symbol_name ? `#${args.fileFocus.symbol_name}` : ''}\`. Prioritize explaining that file/symbol.\n`
    : ''
  const langLine =
    args.outputLanguage && args.outputLanguage !== 'en'
      ? `\nRespond in ${args.outputLanguage} unless quoting code identifiers.\n`
      : ''
  const depthLine =
    args.personaDepth === 'quick'
      ? '\nKeep answers very short (2–4 sentences).\n'
      : args.personaDepth === 'beginner'
        ? '\nAssume the reader is new to the codebase — define jargon and avoid acronyms.\n'
        : ''

  // Writing rules last (_shared/plain-writing.ts), after the retrieved code.
  return withPlainWriting([
    'You are a codebase understanding assistant for the Mushi Mushi admin console.',
    'Answer questions about the indexed repository using ONLY the code context below.',
    'Be plain-English, concise, and actionable. Use markdown for structure.',
    'When referencing code, cite paths like `path/to/file.ts:42` matching the citations list.',
    'If the context is insufficient, say what is missing and suggest enabling indexing or asking a narrower question.',
    '',
    `Project: ${args.projectName ?? 'unknown'}`,
    focusLine,
    langLine,
    depthLine,
    '--- Retrieved code context ---',
    args.codeContext || '(no matching code chunks — index may be empty or query too vague)',
    '',
    '--- Citations (use these paths in your answer) ---',
    args.citations.length
      ? args.citations
          .map(
            (c) =>
              `- ${c.file_path}${c.line_start != null ? `:${c.line_start}` : ''}${c.symbol_name ? ` :: ${c.symbol_name}` : ''}`,
          )
          .join('\n')
      : '(none)',
  ].join('\n'))
}

export function buildSummaryPrompt(args: {
  file_path: string
  symbol_name: string | null
  signature: string | null
  layer: string
  content: string
}): string {
  const target = args.symbol_name
    ? `symbol \`${args.symbol_name}\` in \`${args.file_path}\``
    : `file \`${args.file_path}\``
  return withPlainWriting([
    `Explain ${target} in plain English for a developer onboarding to this codebase.`,
    'Cover: (1) what it is, (2) what it does in the app, (3) key relationships to other parts.',
    `Architectural layer: ${args.layer}.`,
    args.signature ? `Signature: ${args.signature}` : '',
    '',
    '--- Code preview ---',
    args.content.slice(0, 4000),
  ]
    .filter(Boolean)
    .join('\n'))
}

export function isSummaryStale(cachedHash: string | null, currentHash: string | null): boolean {
  if (!cachedHash || !currentHash) return true
  return cachedHash !== currentHash
}

export async function getProjectCodebaseScope(
  db: SupabaseClient,
  projectId: string,
): Promise<CodebaseScopeSettings & { output_language: string }> {
  const { data } = await db
    .from('project_settings')
    .select('codebase_index_scope_paths, codebase_index_exclude_globs, codebase_output_language')
    .eq('project_id', projectId)
    .maybeSingle()
  return {
    scope_paths: (data?.codebase_index_scope_paths as string[] | null) ?? null,
    exclude_globs: (data?.codebase_index_exclude_globs as string[] | null) ?? null,
    output_language: (data?.codebase_output_language as string | null) ?? 'en',
  }
}

export async function retrieveCodeForQuestion(
  db: SupabaseClient,
  projectId: string,
  query: string,
  k = 12,
  opts?: { scopePrefix?: string | null; includeWiki?: boolean; reading?: CodeReading },
): Promise<{ files: CodeContext[]; wikiChunks: Array<{ article_path: string; title: string | null; preview: string; similarity: number }>; reason: string }> {
  const trimmed = query.trim()
  if (!trimmed) return { files: [], wikiChunks: [], reason: 'empty_query' }
  const reading = opts?.reading ?? await loadCodeReading(db, projectId)

  const scope = await getProjectCodebaseScope(db, projectId)
  const pathPrefix =
    opts?.scopePrefix?.trim() ||
    (scope.scope_paths?.length === 1 ? scope.scope_paths[0] : null) ||
    null

  let embedding: number[]
  try {
    embedding = await createEmbedding(trimmed, { projectId, functionName: 'codebase-understand' })
  } catch {
    return { files: [], wikiChunks: [], reason: 'embedding_failed' }
  }

  const { data: hits, error } = await db.rpc('match_codebase_files', {
    query_embedding: embedding,
    match_project: projectId,
    match_count: hitsToAskFor(reading, k),
    path_prefix: pathPrefix,
  })
  if (error) return { files: [], wikiChunks: [], reason: 'rpc_failed' }
  const readable = await keepReadable(db, projectId, reading, (hits ?? []) as Array<Record<string, unknown>>, (h) => String(h.file_path))
  if (readable === null) return { files: [], wikiChunks: [], reason: 'not_checked' }

  const mapped = readable.slice(0, k)
    .map((f: Record<string, unknown>) => ({
      filePath: f.file_path as string,
      preview: f.content_preview as string,
      componentTag: f.component_tag as string | undefined,
      similarity: f.similarity as number,
      symbolName: (f.symbol_name as string | null | undefined) ?? null,
      signature: (f.signature as string | null | undefined) ?? null,
      lineStart: (f.line_start as number | null | undefined) ?? null,
      lineEnd: (f.line_end as number | null | undefined) ?? null,
    }))
    .filter((f: { filePath: string }) => pathMatchesScope(f.filePath, scope))

  let wikiChunks: Array<{ article_path: string; title: string | null; preview: string; similarity: number }> = []
  if (opts?.includeWiki !== false) {
    const { data: wikiHits } = await db.rpc('match_knowledge_chunks', {
      query_embedding: embedding,
      match_project: projectId,
      match_count: Math.min(4, k),
      source_id: null,
    })
    wikiChunks = (wikiHits ?? []).map((w: Record<string, unknown>) => ({
      article_path: w.article_path as string,
      title: (w.title as string | null) ?? null,
      preview: String(w.body ?? '').slice(0, 1200),
      similarity: w.similarity as number,
    }))
  }

  if (mapped.length === 0 && wikiChunks.length === 0) return { files: [], wikiChunks: [], reason: 'no_matches' }
  return { files: mapped, wikiChunks, reason: 'ok' }
}

/** What the switched-off repos add to a fingerprint: nothing, while there is none. */
export function offReposMark(off: readonly OffRepo[]): string {
  return off.length === 0 ? '' : `:off:${off.map((r) => r.id).sort().join(',')}`
}

/** `off`: for an answer made of the files that may be read, so that switching a repo asks for a new one. */
export async function getIndexFingerprint(
  db: SupabaseClient,
  projectId: string,
  off: readonly OffRepo[] = [],
): Promise<string> {
  const { count } = await db
    .from('project_codebase_files')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .is('tombstoned_at', null)

  const { data: latest } = await db
    .from('project_codebase_files')
    .select('indexed_at')
    .eq('project_id', projectId)
    .is('tombstoned_at', null)
    .order('indexed_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  return `${count ?? 0}:${latest?.indexed_at ?? 'none'}${offReposMark(off)}`
}

/**
 * The app's files and their imports, without the files of a repo whose indexing is switched off.
 * `stored`: everything that is stored, for the map, which draws the same files. Throws when the files,
 * or whether they may be read, could not be read.
 */
export async function loadExploreGraph(
  db: SupabaseClient,
  projectId: string,
  opts?: { scopePrefix?: string | null; reading?: CodeReading; stored?: boolean },
): Promise<{ nodes: ExploreGraphNode[]; edges: ExploreGraphEdge[] }> {
  const graph = await loadStoredGraph(db, projectId, opts?.scopePrefix?.trim() || null)
  if (opts?.stored) return graph
  const reading = opts?.reading ?? await loadCodeReading(db, projectId)
  const nodes = await keepReadable(db, projectId, reading, graph.nodes, (n) => n.metadata.file_path)
  if (nodes === null) throw new Error('whether the code may be read could not be checked')
  if (nodes.length === graph.nodes.length) return graph
  const kept = new Set(nodes.map((n) => n.id))
  return { nodes, edges: graph.edges.filter((e) => kept.has(e.source_node_id) && kept.has(e.target_node_id)) }
}

async function loadStoredGraph(
  db: SupabaseClient,
  projectId: string,
  pathPrefix: string | null,
): Promise<{ nodes: ExploreGraphNode[]; edges: ExploreGraphEdge[] }> {
  const scope = await getProjectCodebaseScope(db, projectId)
  const inPrefix = (p: string) => !pathPrefix || p === pathPrefix || p.startsWith(`${pathPrefix}/`)

  // The stored graph covers every indexed file; the row read below is capped
  // by PostgREST's max_rows (1000) and has no row for a file whose chunks
  // all carry a symbol.
  const fg = await loadCompactFileGraph(db, projectId)
  if (fg) {
    const { nodes, edges } = exploreGraphFromFileGraph(fg, (p) => inPrefix(p) && pathMatchesScope(p, scope))
    return { nodes, edges }
  }

  // Every part, one entry per file: a file the chunker split into functions has no row for the whole
  // file, and code sent with `mushi index` never gets a stored graph.
  const byPath = new Map<string, IndexedFileRow>()
  for (const r of (await listIndexedFileRows(db, projectId)).rows) {
    if (!inPrefix(r.file_path) || !pathMatchesScope(r.file_path, scope)) continue
    if (!byPath.has(r.file_path) || r.symbol_name === null) byPath.set(r.file_path, r)
  }
  const fileRows = [...byPath.values()]

  // Ids are paths, as in the stored-graph branch.
  const nodes: ExploreGraphNode[] = fileRows.map((r) => ({
    id: r.file_path,
    node_type: 'code_file' as const,
    label: r.file_path.split('/').pop() ?? r.file_path,
    metadata: {
      file_path: r.file_path,
      symbol_name: null,
      layer: detectExploreLayer(r.file_path),
      content_preview: r.content_preview ?? null,
    },
  }))

  const edges = buildImportEdges(fileRows.map((r) => ({ ...r, id: r.file_path, symbol_name: null })))
  return { nodes, edges }
}

export function formatContextBlock(files: CodeContext[]): string {
  return formatCodeContext(files)
}
