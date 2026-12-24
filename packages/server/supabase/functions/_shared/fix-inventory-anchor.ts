import type { getServiceClient } from './db.ts';

type Db = ReturnType<typeof getServiceClient>;

/**
 * Inventory anchor recovered from the bidirectional graph at dispatch time.
 * The Edge fix-worker's twin of `FixContext.inventoryAction` in
 * `@mushi-mushi/agents` — kept structurally compatible so the docs / admin
 * UI / future Node-side judge can treat them as one shape.
 *
 * `expected_outcome` is the customer's machine-readable success contract
 * (whitepaper §2.10 spec-traceability). When present, the LLM prompt
 * embeds every assertion verbatim so the draft fix has an explicit target,
 * not just "an absence of the bug."
 */
export interface InventoryAnchor {
  actionNodeId: string;
  actionLabel: string;
  actionDescription?: string;
  pagePath?: string;
  pageId?: string;
  storyId?: string;
  storyTitle?: string;
  expectedOutcome?: Record<string, unknown> | null;
}

/**
 * Walk: report → graph_nodes(node_type='report_group', label=reportId) →
 * graph_edges(edge_type='reports_against') → graph_nodes(node_type='action').
 * Then enrich with parent page (incoming `triggers` then `contains`) and
 * the implements story so the LLM has the full surface context.
 *
 * Returns null on any miss — the fix path MUST run for legacy reports.
 *
 * `overrideActionNodeId` lets the dispatcher skip the graph walk when it
 * already knows the anchor (e.g. an MCP caller picked one explicitly).
 */
export async function loadInventoryAnchor(
  db: Db,
  projectId: string,
  reportId: string,
  overrideActionNodeId: string | null,
): Promise<InventoryAnchor | null> {
  try {
    let actionNodeId = overrideActionNodeId;
    if (!actionNodeId) {
      const { data: reportNode } = await db
        .from('graph_nodes')
        .select('id')
        .eq('project_id', projectId)
        .eq('node_type', 'report_group')
        .eq('label', reportId)
        .maybeSingle();
      if (!reportNode) return null;
      const { data: edge } = await db
        .from('graph_edges')
        .select('target_node_id')
        .eq('project_id', projectId)
        .eq('source_node_id', reportNode.id)
        .eq('edge_type', 'reports_against')
        .limit(1)
        .maybeSingle();
      if (!edge?.target_node_id) return null;
      actionNodeId = edge.target_node_id as string;
    }
    const { data: action } = await db
      .from('graph_nodes')
      .select('id, label, metadata')
      .eq('project_id', projectId)
      .eq('id', actionNodeId)
      .eq('node_type', 'action')
      .maybeSingle();
    if (!action) return null;
    const meta = (action.metadata as Record<string, unknown> | null) ?? {};

    let pagePath: string | undefined;
    let pageId: string | undefined;
    const { data: triggerEdge } = await db
      .from('graph_edges')
      .select('source_node_id')
      .eq('project_id', projectId)
      .eq('target_node_id', action.id)
      .eq('edge_type', 'triggers')
      .limit(1)
      .maybeSingle();
    if (triggerEdge?.source_node_id) {
      const { data: containsEdge } = await db
        .from('graph_edges')
        .select('source_node_id')
        .eq('project_id', projectId)
        .eq('target_node_id', triggerEdge.source_node_id)
        .eq('edge_type', 'contains')
        .limit(1)
        .maybeSingle();
      if (containsEdge?.source_node_id) {
        const { data: pageNode } = await db
          .from('graph_nodes')
          .select('metadata')
          .eq('project_id', projectId)
          .eq('id', containsEdge.source_node_id)
          .eq('node_type', 'page_v2')
          .maybeSingle();
        const pm = (pageNode?.metadata as Record<string, unknown> | null) ?? {};
        pagePath = typeof pm.path === 'string' ? pm.path : undefined;
        pageId = typeof pm.page_id === 'string' ? pm.page_id : undefined;
      }
    }

    let storyId: string | undefined;
    let storyTitle: string | undefined;
    const { data: implementsEdge } = await db
      .from('graph_edges')
      .select('target_node_id')
      .eq('project_id', projectId)
      .eq('source_node_id', action.id)
      .eq('edge_type', 'implements')
      .limit(1)
      .maybeSingle();
    if (implementsEdge?.target_node_id) {
      const { data: storyNode } = await db
        .from('graph_nodes')
        .select('label, metadata')
        .eq('project_id', projectId)
        .eq('id', implementsEdge.target_node_id)
        .eq('node_type', 'user_story')
        .maybeSingle();
      if (storyNode) {
        storyId = (storyNode.label as string | null) ?? undefined;
        const sm = (storyNode.metadata as Record<string, unknown> | null) ?? {};
        storyTitle = typeof sm.title === 'string' ? sm.title : undefined;
      }
    }

    return {
      actionNodeId: action.id as string,
      actionLabel: action.label as string,
      actionDescription: typeof meta.action === 'string' ? meta.action : undefined,
      pagePath,
      pageId,
      storyId,
      storyTitle,
      expectedOutcome: (meta.expected_outcome as Record<string, unknown> | null) ?? null,
    };
  } catch {
    return null;
  }
}
