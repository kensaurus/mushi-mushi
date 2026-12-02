/**
 * FILE: apps/admin/src/components/explore/exploreTypes.ts
 * PURPOSE: Shared types for the /explore codebase-atlas page.
 *          Kept separate from the report-causality graph types in
 *          components/graph/types.ts — these are read-only structural nodes
 *          (files, symbols) rather than mutable quality-signal nodes.
 */

export type ExploreLayer = 'ui' | 'lib' | 'backend' | 'test' | 'config' | 'other'

interface ExploreNodeMeta {
  file_path: string
  symbol_name: string | null
  signature: string | null
  line_start: number | null
  line_end: number | null
  language: string | null
  layer: ExploreLayer
  content_preview: string | null
  last_modified: string | null
  language_notes?: string[] | null
  tags?: string[] | null
}

/** Node as returned by GET /v1/admin/projects/:id/codebase/explore */
export interface ExploreNode {
  id: string
  node_type: 'code_file' | 'code_symbol'
  label: string
  metadata: ExploreNodeMeta
}

/** Import edge as returned by the explore endpoint */
export interface ExploreEdge {
  id: string
  source_node_id: string
  target_node_id: string
  edge_type: 'imports'
  weight: number
}

/**
 * Files mode from the stored graph: every indexed file and its resolved
 * imports, compact. `edges` are index pairs into `paths`.
 */
export interface ExploreFileGraph {
  paths: string[]
  /** Lines per path; 0 when unknown. */
  lines: number[]
  edges: number[]
  layer: ExploreLayer[]
}

export interface ExplorePayload {
  nodes: ExploreNode[]
  edges: ExploreEdge[]
  /** Present in files mode once the analyze worker stored a graph (nodes/edges are then empty). */
  file_graph?: ExploreFileGraph
  /** Map of layer → file count */
  layers: Record<string, number>
  total_files: number
}

/** Explore nodes and edges from the compact file graph. Node ids are paths. */
export function expandFileGraph(fg: ExploreFileGraph): { nodes: ExploreNode[]; edges: ExploreEdge[] } {
  const nodes: ExploreNode[] = fg.paths.map((p, i) => ({
    id: p,
    node_type: 'code_file',
    label: p.split('/').pop() ?? p,
    metadata: {
      file_path: p,
      symbol_name: null,
      signature: null,
      line_start: fg.lines[i] ? 1 : null,
      line_end: fg.lines[i] || null,
      language: null,
      layer: fg.layer[i] ?? 'other',
      content_preview: null,
      last_modified: null,
    },
  }))
  const edges: ExploreEdge[] = []
  for (let i = 0; i + 1 < fg.edges.length; i += 2) {
    const s = fg.paths[fg.edges[i]]
    const t = fg.paths[fg.edges[i + 1]]
    if (s === undefined || t === undefined) continue
    edges.push({ id: `${s}→${t}`, source_node_id: s, target_node_id: t, edge_type: 'imports', weight: 1 })
  }
  return { nodes, edges }
}

/** A single semantic search hit */
export interface ExploreSearchHit {
  id: string
  file_path: string
  symbol_name: string | null
  signature: string | null
  line_start: number | null
  line_end: number | null
  content_preview: string | null
  layer: ExploreLayer
  similarity: number
}
