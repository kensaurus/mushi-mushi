import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { mirrorEdgeToAge, mirrorNodeToAge } from './age-graph.ts'

// v1 node + edge types (negative side of the graph + legacy v1 nodes).
export type NodeTypeV1 = 'report_group' | 'component' | 'page' | 'version'
export type EdgeTypeV1 =
  | 'causes'
  | 'related_to'
  | 'regression_of'
  | 'duplicate_of'
  | 'affects'
  | 'fix_attempted'
  | 'fix_applied'
  | 'fix_verified'

// v2 positive-side node + edge types (whitepaper §3.1, §3.2). Stored in
// the same graph_nodes / graph_edges tables — the DB columns are TEXT,
// so the union below is purely a type-level guardrail.
export type NodeTypeV2 =
  | 'app'
  | 'page_v2'
  | 'element'
  | 'action'
  | 'api_dep'
  | 'db_dep'
  | 'test'
  | 'user_story'
export type EdgeTypeV2 =
  | 'contains'
  | 'triggers'
  | 'calls'
  | 'writes'
  | 'reads'
  | 'verified_by'
  | 'implements'
  | 'reports_against'
  | 'errors_on'
  | 'similar_to'
  | 'fixed_by'

export type NodeType = NodeTypeV1 | NodeTypeV2
export type EdgeType = EdgeTypeV1 | EdgeTypeV2

export async function findOrCreateNode(
  db: SupabaseClient,
  projectId: string,
  nodeType: NodeType,
  label: string,
  metadata?: Record<string, unknown>,
): Promise<string> {
  // The oldest row wins. `.single()` returned nothing once two rows existed,
  // so every later call added another copy (98 extra rows on prod,
  // 2026-11-13); migration 20261113090100 merged them and added a unique
  // index for the knowledge-graph types.
  const lookup = () =>
    db
      .from('graph_nodes')
      .select('id')
      .eq('project_id', projectId)
      .eq('node_type', nodeType)
      .eq('label', label)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()
  const { data: existing } = await lookup()

  if (existing) {
    // Best-effort AGE mirror — covers the case where the project just
    // opted into sql_age_parallel and existing nodes need backfilling.
    void mirrorNodeToAge(db, { projectId, nodeId: existing.id, nodeType, label })
    return existing.id
  }

  const { data: created, error } = await db
    .from('graph_nodes')
    .insert({ project_id: projectId, node_type: nodeType, label, metadata })
    .select('id')
    .single()

  if (error) {
    // Lost a race to a concurrent insert of the same node: use that one.
    if (error.code === '23505') {
      const { data: winner } = await lookup()
      if (winner) return winner.id as string
    }
    throw new Error(`Failed to create graph node: ${error.message}`)
  }
  const nodeId = created!.id as string
  void mirrorNodeToAge(db, { projectId, nodeId, nodeType, label })
  return nodeId
}

export async function createEdge(
  db: SupabaseClient,
  projectId: string,
  sourceNodeId: string,
  targetNodeId: string,
  edgeType: EdgeType,
  weight = 1.0,
  metadata?: Record<string, unknown>,
): Promise<string> {
  const { data: existing } = await db
    .from('graph_edges')
    .select('id')
    .eq('source_node_id', sourceNodeId)
    .eq('target_node_id', targetNodeId)
    .eq('edge_type', edgeType)
    .single()

  if (existing) {
    await db.from('graph_edges').update({ weight, metadata }).eq('id', existing.id)
    void mirrorEdgeToAge(db, {
      projectId,
      edgeId: existing.id,
      sourceNodeId,
      targetNodeId,
      edgeType,
      weight,
    })
    return existing.id
  }

  const { data, error } = await db
    .from('graph_edges')
    .insert({ project_id: projectId, source_node_id: sourceNodeId, target_node_id: targetNodeId, edge_type: edgeType, weight, metadata })
    .select('id')
    .single()

  if (error) throw new Error(`Failed to create graph edge: ${error.message}`)
  const edgeId = data!.id as string
  void mirrorEdgeToAge(db, {
    projectId,
    edgeId,
    sourceNodeId,
    targetNodeId,
    edgeType,
    weight,
  })
  return edgeId
}

export async function getBlastRadius(
  db: SupabaseClient,
  nodeId: string,
): Promise<Array<{ target_node_id: string; node_type: string; label: string; min_depth: number }>> {
  const { data } = await db.rpc('get_blast_radius', { p_node_id: nodeId })
  return data ?? []
}

export async function getNodeEdges(
  db: SupabaseClient,
  nodeId: string,
  direction: 'outgoing' | 'incoming' | 'both' = 'both',
): Promise<Array<{ id: string; edge_type: string; source_node_id: string; target_node_id: string; weight: number }>> {
  let query = db.from('graph_edges').select('id, edge_type, source_node_id, target_node_id, weight')

  if (direction === 'outgoing') {
    query = query.eq('source_node_id', nodeId)
  } else if (direction === 'incoming') {
    query = query.eq('target_node_id', nodeId)
  } else {
    query = query.or(`source_node_id.eq.${nodeId},target_node_id.eq.${nodeId}`)
  }

  const { data } = await query.limit(100)
  return data ?? []
}

export async function buildReportGraph(
  db: SupabaseClient,
  projectId: string,
  reportId: string,
  component?: string,
  pageUrl?: string,
  groupId?: string,
): Promise<void> {
  const nodes: string[] = []

  if (groupId) {
    const groupNodeId = await findOrCreateNode(db, projectId, 'report_group', groupId, { reportId })
    nodes.push(groupNodeId)
  }

  if (component) {
    const compNodeId = await findOrCreateNode(db, projectId, 'component', component)
    if (nodes.length > 0) {
      await createEdge(db, projectId, nodes[0], compNodeId, 'affects')
    }
    nodes.push(compNodeId)
  }

  if (pageUrl) {
    const pagePath = new URL(pageUrl, 'https://placeholder').pathname
    const pageNodeId = await findOrCreateNode(db, projectId, 'page', pagePath)
    if (nodes.length > 0) {
      await createEdge(db, projectId, nodes[0], pageNodeId, 'affects')
    }
  }
}

// A bug that comes back after any of these was fixed before. Only 'fixed' used to count, so a
// recurrence of a resolved or verified report went unnoticed.
const CLOSED_AS_FIXED = ['fixed', 'resolved', 'verified']

export async function detectRegression(
  db: SupabaseClient,
  projectId: string,
  reportId: string,
  embeddingText: string,
  groupId?: string,
): Promise<{ isRegression: boolean; originalGroupId?: string; originalReportId?: string }> {
  const { createEmbedding } = await import('./embeddings.ts')
  const embedding = await createEmbedding(embeddingText, { projectId, functionName: 'knowledge-graph' })

  // The pgvector RPC expects `[v1,v2,...]` literal text. Pass numeric arrays
  // through PostgREST as that string form so it casts cleanly to `vector`.
  const embeddingLiteral = `[${embedding.join(',')}]`

  const { data: matches, error: matchError } = await db.rpc('match_report_embeddings', {
    query_embedding: embeddingLiteral,
    match_threshold: 0.85,
    match_count: 5,
    p_project_id: projectId,
  })

  if (matchError) {
    throw new Error(`match_report_embeddings RPC failed: ${matchError.message}`)
  }

  if (!matches?.length) return { isRegression: false }

  for (const match of matches) {
    if (match.report_id === reportId) continue

    const { data: report } = await db
      .from('reports')
      .select('id, status, report_group_id')
      .eq('id', match.report_id)
      .single()

    if (report && CLOSED_AS_FIXED.includes(report.status) && report.report_group_id) {
      await db.from('reports').update({ regressed_at: new Date().toISOString() }).eq('id', reportId)
      // The declared edge: this report's group is a regression of the fixed one (createEdge
      // updates an existing edge, so a repeat detection writes no second row).
      if (groupId && groupId !== report.report_group_id) {
        const from = await findOrCreateNode(db, projectId, 'report_group', groupId, { reportId })
        const to = await findOrCreateNode(db, projectId, 'report_group', report.report_group_id, { reportId: report.id })
        await createEdge(db, projectId, from, to, 'regression_of', 1.0, { reportId, originalReportId: report.id })
      }

      return {
        isRegression: true,
        originalGroupId: report.report_group_id,
        originalReportId: report.id,
      }
    }
  }

  return { isRegression: false }
}
