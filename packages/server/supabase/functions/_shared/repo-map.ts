/**
 * FILE: packages/server/supabase/functions/_shared/repo-map.ts
 * PURPOSE: A repo map for the fix agent (2026-12-02, B2).
 *
 * The fix context finds files by evidence: a literal the report quotes, a
 * stack frame, a RAG hit. The file that holds the bug often has none of
 * those. A checkout form throws, but the wrong total comes from the price
 * helper it imports, which quotes nothing the user saw. This module walks
 * the import graph from the evidence files:
 *   - personalized PageRank, restarting at the evidence files (weighted by
 *     how strong their evidence is), along imports and, at half weight,
 *     back to the files that import them;
 *   - the best-connected files that are not candidates yet join the
 *     candidate list, so the strongest can be read in full;
 *   - a short "repo map" section lists the next files with their exported
 *     signatures from the index, so the agent knows what exists nearby
 *     without spending the budget on whole files.
 *
 * The idea comes from Aider's repository map (aider.chat, Apache-2.0),
 * which ranks a repo's files with PageRank over references and shows their
 * signatures. No Aider code is used here; Aider ranks by identifier
 * references from tree-sitter tags, this ranks by the resolved imports the
 * analyze worker already stores (`project_codebase_graph.graph.fileGraph`).
 */

import { isTestOrDocPath, TEST_OR_DOC_PENALTY, type ContextCandidate, type RepoAttribution } from './fix-context.ts'

/** The stored compact file graph (codebase-graph-build.ts `CompactFileGraph`). */
export interface RepoGraph {
  paths: string[]
  /** Flat [importer, imported] index pairs into `paths`. */
  edges: number[]
}

export const REPO_MAP_LIMITS = {
  /** Neighbours added to the candidate list. */
  maxAddedCandidates: 3,
  /** Files listed in the map section. */
  maxMapFiles: 12,
  /** Signatures per file in the map. */
  maxSignaturesPerFile: 5,
  /** Bytes the map section may take out of the full-file budget. */
  maxMapBytes: 6_000,
} as const

/**
 * Score a neighbour earns at most. Below a stack frame (2) and a literal
 * hit (3), above the best RAG similarity (at most 1): a file the stack
 * file imports is better evidence than one that only reads similar.
 */
const NEIGHBOUR_WEIGHT = 1.5
const DAMPING = 0.85
const ITERATIONS = 40
/** Walking back to a file's importers counts half as much as following its imports. */
const BACK_WEIGHT = 0.5

/**
 * Seed weight of a file the report names as the place to fix (a native_config
 * report's config file): as strong as three literal hits, the most any
 * evidence file gets, so the walk starts mostly from it.
 */
export const PINNED_SEED_WEIGHT = 9

/** How strongly a candidate's own evidence points at it (0 = none to seed from). */
function evidenceWeight(c: ContextCandidate): number {
  const w = 3 * Math.min(c.literals.length, 3) + (c.inStack ? 2 : 0)
  if (c.pinned) return Math.max(w, PINNED_SEED_WEIGHT)
  return isTestOrDocPath(c.path) ? w / 4 : w
}

/**
 * Personalized PageRank over the import graph, restarting at `seeds`
 * (path → weight). Returns a score per path that is reachable; seeds
 * included. Deterministic; O(iterations × edges).
 */
export function personalizedPageRank(graph: RepoGraph, seeds: ReadonlyMap<string, number>): Map<string, number> {
  const n = graph.paths.length
  const index = new Map<string, number>()
  graph.paths.forEach((p, i) => index.set(p, i))
  const restart = new Float64Array(n)
  let seedTotal = 0
  for (const [p, w] of seeds) {
    const i = index.get(p)
    if (i === undefined || !(w > 0)) continue
    restart[i] += w
    seedTotal += w
  }
  const out = new Map<string, number>()
  if (seedTotal === 0) return out
  for (let i = 0; i < n; i++) restart[i] /= seedTotal

  // Adjacency with weights: imports forward, importers back at BACK_WEIGHT.
  // An import of a file everything imports (a Button, a format helper)
  // says little about this bug, so each edge is divided by the square root
  // of how common that end is: the import-graph form of Aider weighting
  // identifiers defined in few files above common ones.
  const inDeg = new Uint32Array(n)
  const outDeg = new Uint32Array(n)
  const valid = (a: number, b: number) => a !== b && a >= 0 && b >= 0 && a < n && b < n
  for (let k = 0; k + 1 < graph.edges.length; k += 2) {
    const a = graph.edges[k]
    const b = graph.edges[k + 1]
    if (!valid(a, b)) continue
    outDeg[a]++
    inDeg[b]++
  }
  const nbrs: Array<Array<[number, number]>> = Array.from({ length: n }, () => [])
  for (let k = 0; k + 1 < graph.edges.length; k += 2) {
    const a = graph.edges[k]
    const b = graph.edges[k + 1]
    if (!valid(a, b)) continue
    nbrs[a].push([b, 1 / Math.sqrt(inDeg[b])])
    nbrs[b].push([a, BACK_WEIGHT / Math.sqrt(outDeg[a])])
  }
  const outWeight = new Float64Array(n)
  for (let i = 0; i < n; i++) for (const [, w] of nbrs[i]) outWeight[i] += w

  let rank = Float64Array.from(restart)
  for (let it = 0; it < ITERATIONS; it++) {
    const next = new Float64Array(n)
    let dangling = 0
    for (let i = 0; i < n; i++) {
      const r = rank[i]
      if (r === 0) continue
      if (outWeight[i] === 0) {
        dangling += r
        continue
      }
      const share = (DAMPING * r) / outWeight[i]
      for (const [j, w] of nbrs[i]) next[j] += share * w
    }
    // Restart mass plus what dead ends drop goes back to the seeds.
    const back = 1 - DAMPING + DAMPING * dangling
    for (let i = 0; i < n; i++) next[i] += back * restart[i]
    rank = next
  }
  for (let i = 0; i < n; i++) if (rank[i] > 1e-9) out.set(graph.paths[i], rank[i])
  return out
}

export interface RepoMapRanking {
  /** Non-seed paths, best connected first, with their PageRank. */
  ranked: Array<{ path: string; score: number }>
  /**
   * The most a neighbour may score. NEIGHBOUR_WEIGHT when literal or stack
   * evidence seeded the walk; with only RAG hits to start from, just under
   * the best hit's similarity, so neighbours never push real matches out.
   */
  maxBoost: number
  /** For each ranked path, the evidence file it connects to most directly, and how. */
  via: Map<string, { path: string; relation: 'imported by' | 'imports' }>
}

/** Rank the files around the candidates' evidence. Empty when nothing seeds or the graph lacks the files. */
export function rankRepoMap(
  graph: RepoGraph,
  candidates: readonly ContextCandidate[],
  attribute?: (path: string) => RepoAttribution,
): RepoMapRanking {
  const seeds = new Map<string, number>()
  for (const c of candidates) {
    const w = evidenceWeight(c)
    if (w > 0) seeds.set(c.path, (seeds.get(c.path) ?? 0) + w)
  }
  // No literal or stack evidence: the RAG hits are all there is to start from.
  let maxBoost = NEIGHBOUR_WEIGHT
  if (seeds.size === 0) {
    let best = 0
    for (const c of candidates) {
      if (c.ragSimilarity != null && c.ragSimilarity > 0) {
        seeds.set(c.path, c.ragSimilarity)
        best = Math.max(best, c.ragSimilarity)
      }
    }
    maxBoost = Math.min(NEIGHBOUR_WEIGHT, best * 0.9)
  }
  const pr = personalizedPageRank(graph, seeds)
  const ranked = [...pr.entries()]
    .filter(([p]) => !seeds.has(p) && !isTestOrDocPath(p) && (attribute?.(p) ?? 'target') !== 'other')
    .map(([path, score]) => ({ path, score }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))

  // Name the strongest seed each ranked file touches, for the header.
  const index = new Map<string, number>()
  graph.paths.forEach((p, i) => index.set(p, i))
  const via = new Map<string, { path: string; relation: 'imported by' | 'imports' }>()
  const want = new Set(ranked.slice(0, REPO_MAP_LIMITS.maxMapFiles + REPO_MAP_LIMITS.maxAddedCandidates).map((r) => r.path))
  for (let k = 0; k + 1 < graph.edges.length; k += 2) {
    const a = graph.paths[graph.edges[k]]
    const b = graph.paths[graph.edges[k + 1]]
    if (a === undefined || b === undefined) continue
    const consider = (target: string, seed: string, relation: 'imported by' | 'imports') => {
      if (!want.has(target) || !seeds.has(seed)) return
      const cur = via.get(target)
      if (!cur || (seeds.get(seed) ?? 0) > (seeds.get(cur.path) ?? 0)) via.set(target, { path: seed, relation })
    }
    consider(b, a, 'imported by') // seed a imports b
    consider(a, b, 'imports') // a imports seed b
  }
  return { ranked, via, maxBoost }
}

/**
 * The candidate list with the best-connected neighbours added. A neighbour
 * scores up to NEIGHBOUR_WEIGHT, scaled by its PageRank against the best
 * neighbour; candidates already present with only a RAG signal get the
 * same boost. Order is otherwise unchanged (stable).
 */
export function withRepoMapNeighbours(
  candidates: readonly ContextCandidate[],
  ranking: RepoMapRanking,
  maxAdded: number = REPO_MAP_LIMITS.maxAddedCandidates,
): ContextCandidate[] {
  if (ranking.ranked.length === 0) return [...candidates]
  const top = ranking.ranked[0].score
  const boost = new Map(ranking.ranked.map((r) => [r.path, (ranking.maxBoost * r.score) / top]))
  const present = new Set(candidates.map((c) => c.path))
  const out: ContextCandidate[] = candidates.map((c) =>
    boost.has(c.path) ? { ...c, repoMapScore: boost.get(c.path)!, neighbourOf: ranking.via.get(c.path) } : c,
  )
  let added = 0
  for (const r of ranking.ranked) {
    if (added >= maxAdded) break
    if (present.has(r.path)) continue
    out.push({
      path: r.path,
      literals: [],
      inStack: false,
      ragSimilarity: null,
      previews: [],
      repoMapScore: boost.get(r.path)!,
      neighbourOf: ranking.via.get(r.path),
    })
    added++
  }
  return out
    .map((c, i) => ({ c, i, s: candidateScore(c) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(({ c }) => c)
}

/** The same score rankContextCandidates sorts by, plus the repo-map boost. */
function candidateScore(c: ContextCandidate): number {
  return (
    3 * Math.min(c.literals.length, 3) + (c.inStack ? 2 : 0) + (c.ragSimilarity ?? 0) + (c.repoMapScore ?? 0) -
    (isTestOrDocPath(c.path) ? TEST_OR_DOC_PENALTY : 0)
  )
}

/**
 * The repo-map section: the best-connected files the agent will not see in
 * full, with up to five signatures each, within `maxBytes`. Empty string
 * when there is nothing to list.
 */
export function renderRepoMap(
  ranking: RepoMapRanking,
  signatures: ReadonlyMap<string, readonly string[]>,
  exclude: ReadonlySet<string>,
  maxBytes: number = REPO_MAP_LIMITS.maxMapBytes,
): string {
  const header =
    'Repo map: files connected by imports to the stack trace and search hits, best connected first. ' +
    'Signatures only, not whole files: do not write edits for these files; name one in your notes if the fix belongs there.'
  const enc = new TextEncoder()
  let used = enc.encode(header).length
  const entries: string[] = []
  for (const r of ranking.ranked) {
    if (entries.length >= REPO_MAP_LIMITS.maxMapFiles) break
    if (exclude.has(r.path)) continue
    const v = ranking.via.get(r.path)
    const lines = [`${r.path}${v ? ` (${v.relation} ${v.path})` : ''}`]
    for (const s of (signatures.get(r.path) ?? []).slice(0, REPO_MAP_LIMITS.maxSignaturesPerFile)) {
      lines.push(`  ${s.replace(/\s+/g, ' ').trim().slice(0, 160)}`)
    }
    const block = lines.join('\n')
    const bytes = enc.encode(block).length + 1
    if (used + bytes > maxBytes) break
    entries.push(block)
    used += bytes
  }
  return entries.length > 0 ? [header, ...entries].join('\n') : ''
}

// ---------------------------------------------------------------------------
// Loading (fix-worker). Structural client type so this file stays testable.
// ---------------------------------------------------------------------------

interface QueryResult<T> {
  data: T | null
  error: unknown
}

/** The minimal PostgREST surface the loaders use. */
export interface RepoMapDb {
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): {
        maybeSingle(): PromiseLike<QueryResult<Record<string, unknown>>>
        in(column: string, values: string[]): {
          is(column: string, value: null): {
            limit(n: number): PromiseLike<QueryResult<Array<Record<string, unknown>>>>
          }
        }
      }
    }
  }
}

/** The stored file graph, or null before the analyze worker wrote one (graph 1.1.0+). */
export async function loadRepoGraph(db: RepoMapDb, projectId: string): Promise<RepoGraph | null> {
  const { data, error } = await db
    .from('project_codebase_graph')
    .select('file_graph:graph->fileGraph')
    .eq('project_id', projectId)
    .maybeSingle()
  if (error || !data) return null
  const fg = data.file_graph as { v?: number; paths?: unknown; edges?: unknown } | null | undefined
  if (!fg || fg.v !== 1 || !Array.isArray(fg.paths) || !Array.isArray(fg.edges)) return null
  return { paths: fg.paths as string[], edges: fg.edges as number[] }
}

/** Index signatures (symbol rows) for `paths`, in line order. */
export async function loadSignatures(
  db: RepoMapDb,
  projectId: string,
  paths: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  if (paths.length === 0) return out
  const { data, error } = await db
    .from('project_codebase_files')
    .select('file_path, signature, line_start')
    .eq('project_id', projectId)
    .in('file_path', paths)
    .is('tombstoned_at', null)
    .limit(600)
  if (error || !data) return out
  const rows = data
    .filter((r) => typeof r.signature === 'string' && (r.signature as string).trim() !== '')
    .sort((a, b) => Number(a.line_start ?? 0) - Number(b.line_start ?? 0))
  for (const r of rows) {
    const p = String(r.file_path)
    const list = out.get(p) ?? []
    const sig = String(r.signature)
    if (!list.includes(sig)) list.push(sig)
    out.set(p, list)
  }
  return out
}
