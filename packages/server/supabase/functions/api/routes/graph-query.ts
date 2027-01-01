import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { jwtAuth, adminOrApiKey } from '../../_shared/auth.ts';
import { getBlastRadius } from '../../_shared/knowledge-graph.ts';
import { getAvailableTags } from '../../_shared/ontology.ts';
import { executeNaturalLanguageQuery, sanitizeSql } from '../../_shared/nl-query.ts';
import { callerProjectIds, callerReachableProjectIds, dbError, requestedProjectId, resolveOwnedProject } from '../shared.ts';
import { asRead } from '../../_shared/request-write-scope.ts';
import { questionTooLong } from '../../_shared/question-limit.ts';
import { readAllPages } from '../../_shared/paged-read.ts';

/** Canvas fetch caps. The console says "showing N of total" when a cap bites. */
export const GRAPH_CANVAS_NODE_LIMIT = 200;
export const GRAPH_CANVAS_EDGE_LIMIT = 500;

/**
 * Reports read to size component and page nodes. The counts only rank nodes
 * against each other, so the newest reports are a fair sample; reading every
 * report of every project grew with the tenant and PostgREST cut it at
 * max_rows (1,000) in no particular order anyway.
 */
export const GRAPH_OCCURRENCE_REPORT_LIMIT = 1000;

/** Exact count from a `{ count: 'exact' }` select, never below what was returned. */
export function graphTotal(count: number | null | undefined, returned: number): number {
  return typeof count === 'number' ? Math.max(count, returned) : returned;
}

const UUID_LABEL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A bug group's name on the map (report 4659acc8): its title, else its first
 * report's title or the start of its summary, with how many reports it holds.
 * The node's stored `label` stays the id knowledge-graph.ts dedupes on.
 * @internal Exported for tests.
 */
export function reportGroupDisplayLabel(input: {
  groupTitle?: string | null;
  report?: { title?: string | null; summary?: string | null; description?: string | null } | null;
  reportCount?: number | null;
}): string | null {
  const raw = input.groupTitle?.trim() || input.report?.title?.trim() || input.report?.summary?.trim() || input.report?.description?.trim() || '';
  const text = raw.replace(/\s+/g, ' ');
  if (!text) return null;
  const short = text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text;
  const n = input.reportCount ?? 0;
  return n > 1 ? `${short} (${n} reports)` : short;
}

type ReportGroupRow = { id: string; title: string | null; canonical_report_id: string | null };
type ReportNameRow = { id: string; title: string | null; summary: string | null; description: string | null; report_group_id: string | null };

/**
 * Report id carried on a graph node. `buildReportGraph` writes `reportId`;
 * `linkReportToAction` writes `report_id` and uses the report id as `label`.
 */
function metaReportId(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const meta = metadata as { reportId?: unknown; report_id?: unknown };
  if (typeof meta.reportId === 'string' && meta.reportId) return meta.reportId;
  if (typeof meta.report_id === 'string' && meta.report_id) return meta.report_id;
  return null;
}

/**
 * How many reports each group holds, counted from the reports: the stored `report_count` is the size
 * of one match, not of the group. A count that failed or was cut off leaves the number out of the name, never a wrong one.
 */
async function reportGroupSizes(db: ReturnType<typeof getServiceClient>, groupIds: string[]): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  if (groupIds.length === 0) return sizes;
  try {
    const { rows, truncated } = await readAllPages<{ report_group_id: string }>(
      (from, to, count) => db.from('reports').select('report_group_id', { count }).in('report_group_id', groupIds).order('id').range(from, to),
      { what: 'grouped reports', maxRows: 20_000 },
    );
    if (truncated) return sizes;
    for (const r of rows) sizes.set(r.report_group_id, (sizes.get(r.report_group_id) ?? 0) + 1);
  } catch (err) {
    log.warn('report group sizes read failed', { err: errorForLog(err) });
  }
  return sizes;
}

/** Names for the report_group nodes among `nodes`, keyed by node id. The stored label is not changed. @internal Exported for tests. */
export async function reportGroupNames(
  db: ReturnType<typeof getServiceClient>,
  nodes: Array<{ id: string; node_type: string; label: string; metadata: unknown }>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const groups = nodes.filter((n) => n.node_type === 'report_group' && UUID_LABEL.test(n.label));
  if (groups.length === 0) return out;
  const { data: groupRows, error } = await db
    .from('report_groups')
    .select('id, title, canonical_report_id')
    .in('id', groups.map((g) => g.label));
  if (error) {
    log.warn('report group names read failed', { err: errorForLog(error) });
    return out;
  }
  const byId = new Map(((groupRows ?? []) as ReportGroupRow[]).map((g) => [g.id, g]));
  // A label that is not a group id is the report id (`linkReportToAction`).
  const reportIdOf = (n: (typeof groups)[number]) => {
    const group = byId.get(n.label);
    return group?.canonical_report_id ?? metaReportId(n.metadata) ?? (group ? null : n.label);
  };
  const reportIds = [...new Set(groups.map(reportIdOf).filter((id): id is string => !!id))];
  const reports = new Map<string, ReportNameRow>();
  if (reportIds.length > 0) {
    const { data } = await db.from('reports').select('id, title, summary, description, report_group_id').in('id', reportIds);
    for (const r of (data ?? []) as ReportNameRow[]) reports.set(r.id, r);
  }
  const missingGroupIds = [...new Set(
    [...reports.values()].map((r) => r.report_group_id).filter((id): id is string => !!id && !byId.has(id)),
  )];
  if (missingGroupIds.length > 0) {
    const { data: more, error: moreErr } = await db
      .from('report_groups')
      .select('id, title, canonical_report_id')
      .in('id', missingGroupIds);
    if (moreErr) log.warn('report group names read failed', { err: errorForLog(moreErr) });
    else for (const g of (more ?? []) as ReportGroupRow[]) byId.set(g.id, g);
  }
  const sizes = await reportGroupSizes(db, [...byId.keys()]);
  for (const n of groups) {
    const direct = byId.get(n.label);
    const rid = reportIdOf(n);
    const report = rid ? reports.get(rid) : null;
    const g = direct ?? (report?.report_group_id ? byId.get(report.report_group_id) : undefined);
    const name = reportGroupDisplayLabel({ groupTitle: g?.title, report, reportCount: g && sizes.get(g.id) });
    if (name) out.set(n.id, name);
  }
  return out;
}

/**
 * Viewers run no AI questions (lead decision, security review r5: read only, and no team AI
 * budget). A query is a POST, so a viewer's apps leave the caller's list; one they can still read
 * means they are a viewer, refused in words instead of an empty answer.
 */
async function viewerAiRefusal(c: Context, db: ReturnType<typeof getServiceClient>, userId: string, writable: string[]): Promise<Response | null> {
  if (writable.length || !(await asRead(() => callerProjectIds(c, db, userId))).length) return null;
  return c.json({ ok: false, error: { code: 'FORBIDDEN', message: "Viewers can't run AI questions or searches." } }, 403);
}

export function registerGraphQueryRoutes(app: Hono<{ Variables: Variables }>): void {
  // ============================================================
  // PHASE 2: KNOWLEDGE GRAPH
  // ============================================================

  app.get('/v1/admin/graph/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      hasIngest: false,
      nodeCount: 0,
      edgeCount: 0,
      reportNodes: 0,
      inventoryNodes: 0,
      fragileComponents: 0,
      regressionEdges: 0,
      duplicateEdges: 0,
      fixVerifiedEdges: 0,
      lastNodeAt: null as string | null,
      graphBackend: 'sql_only' as string,
      ageAvailable: false,
      unsyncedNodes: 0,
      unsyncedEdges: 0,
      topPriority: 'waiting_ingest' as
        | 'waiting_ingest'
        | 'empty'
        | 'fragile'
        | 'regressions'
        | 'clear',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    };

    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: empty });
    }

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({
          ok: true,
          data: { ...empty, hasAnyProject: true, projectCount: projectIds.length },
        }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const activeProject = resolvedProject.project;
    const pid = activeProject.id;

    const INVENTORY_NODE_TYPES = [
      'app',
      'page_v2',
      'element',
      'action',
      'api_dep',
      'db_dep',
      'test',
      'user_story',
    ];

    const [
      reportCountRes,
      nodesRes,
      edgesRes,
      settingsRes,
      ageAvailRes,
      unsyncedNodesRes,
      unsyncedEdgesRes,
      latestNodeRes,
    ] = await Promise.all([
      db.from('reports').select('id', { count: 'exact', head: true }).eq('project_id', pid),
      db
        .from('graph_nodes')
        .select('id, node_type, created_at', { count: 'exact' })
        .eq('project_id', pid)
        .limit(500),
      db
        .from('graph_edges')
        .select('id, edge_type, source_node_id, target_node_id', { count: 'exact' })
        .eq('project_id', pid)
        .limit(1000),
      db.from('project_settings').select('graph_backend').eq('project_id', pid).maybeSingle(),
      db.rpc('mushi_age_available'),
      db
        .from('graph_nodes')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid)
        .is('age_synced_at', null),
      db
        .from('graph_edges')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid)
        .is('age_synced_at', null),
      db
        .from('graph_nodes')
        .select('created_at')
        .eq('project_id', pid)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const nodes = nodesRes.data ?? [];
    const edges = edgesRes.data ?? [];
    // The selects above are capped samples (they feed the breakdowns below);
    // the headline counts are the exact totals, so a 2,000-node project
    // reads 2,000, not a saturated 500.
    const nodeCount = graphTotal(nodesRes.count, nodes.length);
    const edgeCount = graphTotal(edgesRes.count, edges.length);
    const hasIngest = (reportCountRes.count ?? 0) > 0;
    const reportNodes = nodes.filter((n) => n.node_type === 'report_group').length;
    const inventoryNodes = nodes.filter((n) => INVENTORY_NODE_TYPES.includes(String(n.node_type))).length;

    const componentIds = new Set(
      nodes.filter((n) => n.node_type === 'component').map((n) => n.id),
    );
    const incomingAffects = new Map<string, number>();
    let regressionEdges = 0;
    let duplicateEdges = 0;
    let fixVerifiedEdges = 0;
    for (const e of edges) {
      const et = String(e.edge_type ?? '');
      if (et === 'regression_of') regressionEdges += 1;
      else if (et === 'duplicate_of') duplicateEdges += 1;
      else if (et === 'fix_verified') fixVerifiedEdges += 1;
      else if (et === 'affects' && componentIds.has(String(e.target_node_id))) {
        incomingAffects.set(
          String(e.target_node_id),
          (incomingAffects.get(String(e.target_node_id)) ?? 0) + 1,
        );
      }
    }
    let fragileComponents = 0;
    for (const count of incomingAffects.values()) {
      if (count >= 3) fragileComponents += 1;
    }

    let topPriority: typeof empty.topPriority = 'waiting_ingest';
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = null;

    if (!hasIngest) {
      topPriority = 'waiting_ingest';
      topPriorityLabel = 'No reports ingested — graph seeds from classified bug reports';
      topPriorityTo = '/onboarding?tab=verify';
    } else if (nodeCount === 0) {
      topPriority = 'empty';
      topPriorityLabel = 'Reports ingested but graph empty — classifier may still be indexing';
      topPriorityTo = '/reports?tab=queue';
    } else if (fragileComponents > 0) {
      topPriority = 'fragile';
      topPriorityLabel = `${fragileComponents} fragile component${fragileComponents === 1 ? '' : 's'} (≥3 incoming affects edges)`;
      topPriorityTo = '/graph?view=fragile';
    } else if (regressionEdges > 0) {
      topPriority = 'regressions';
      topPriorityLabel = `${regressionEdges} regression edge${regressionEdges === 1 ? '' : 's'} — bugs that came back after a fix`;
      topPriorityTo = '/graph?view=regressions';
    } else {
      topPriority = 'clear';
      topPriorityLabel = `${nodeCount} nodes · ${edgeCount} edges — map is current`;
      topPriorityTo = '/graph';
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName: activeProject.name,
        projectCount: projectIds.length,
        hasIngest,
        nodeCount,
        edgeCount,
        reportNodes,
        inventoryNodes,
        fragileComponents,
        regressionEdges,
        duplicateEdges,
        fixVerifiedEdges,
        lastNodeAt: latestNodeRes.data?.created_at ?? null,
        graphBackend: settingsRes.data?.graph_backend ?? 'sql_only',
        ageAvailable: ageAvailRes.data === true,
        unsyncedNodes: unsyncedNodesRes.count ?? 0,
        unsyncedEdges: unsyncedEdgesRes.count ?? 0,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  app.get('/v1/admin/graph/nodes', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { nodes: [] } });

    const nodeType = c.req.query('type');
    let query = db
      .from('graph_nodes')
      .select('id, project_id, node_type, label, metadata, last_traversed_at, created_at', { count: 'exact' })
      .in('project_id', projectIds)
      .limit(GRAPH_CANVAS_NODE_LIMIT);
    if (nodeType) query = query.eq('node_type', nodeType);

    const { data: nodes, count: nodeTotal } = await query.order('created_at', { ascending: false });
    if (!nodes || nodes.length === 0) return c.json({ ok: true, data: { nodes: [], total: nodeTotal ?? 0 } });

    // Compute occurrence_count for component / page nodes by joining against
    // reports. Done in JS to avoid an N+1 — single SELECT, in-memory bucketing.
    // The graph page uses this to size and rank nodes.
    const componentLabels = nodes.filter((n) => n.node_type === 'component').map((n) => n.label);
    const pageLabels = nodes.filter((n) => n.node_type === 'page').map((n) => n.label);

    const counts = new Map<string, number>();
    if (componentLabels.length > 0 || pageLabels.length > 0) {
      const { data: reportRows } = await db
        .from('reports')
        // reports has no url column; the page URL lives in environment.url.
        .select('component, url:environment->>url, project_id')
        .in('project_id', projectIds)
        .order('created_at', { ascending: false })
        .limit(GRAPH_OCCURRENCE_REPORT_LIMIT);
      for (const r of reportRows ?? []) {
        if (r.component)
          counts.set(`component:${r.component}`, (counts.get(`component:${r.component}`) ?? 0) + 1);
        if (r.url) {
          try {
            const path = new URL(r.url).pathname;
            counts.set(`page:${path}`, (counts.get(`page:${path}`) ?? 0) + 1);
          } catch {
            // url may be relative; just use it as-is
            counts.set(`page:${r.url}`, (counts.get(`page:${r.url}`) ?? 0) + 1);
          }
        }
      }
    }

    const groupNames = await reportGroupNames(db, nodes);
    const enriched = nodes.map((n) => {
      const occ = counts.get(`${n.node_type}:${n.label}`) ?? 0;
      const meta =
        n.metadata && typeof n.metadata === 'object' && !Array.isArray(n.metadata)
          ? { ...(n.metadata as Record<string, unknown>), occurrence_count: occ }
          : { occurrence_count: occ };
      // Bug groups are labelled with their id; display_label is what a person reads (4659acc8).
      return { ...n, metadata: meta, display_label: groupNames.get(n.id) ?? null };
    });

    return c.json({ ok: true, data: { nodes: enriched, total: graphTotal(nodeTotal, enriched.length) } });
  });

  app.get('/v1/admin/graph/edges', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);

    const edgeType = c.req.query('type');
    let query = db
      .from('graph_edges')
      .select('id, project_id, source_node_id, target_node_id, edge_type, weight, created_at', { count: 'exact' })
      .in('project_id', projectIds)
      .limit(GRAPH_CANVAS_EDGE_LIMIT);
    if (edgeType) query = query.eq('edge_type', edgeType);

    // Newest first, like the nodes, so the capped sets overlap.
    const { data, count } = await query.order('created_at', { ascending: false });
    return c.json({ ok: true, data: { edges: data ?? [], total: graphTotal(count, (data ?? []).length) } });
  });

  /**
   * Wave G2 — graph traversal for the MCP `get_knowledge_graph` tool and any
   * caller that wants more than blast-radius. Returns nodes + edges within a
   * BFS depth budget, starting from a node id OR a label match. Capped at
   * depth=4 and 500 nodes so an LLM can't blow up the response budget.
   */
  app.get('/v1/admin/graph/traverse', adminOrApiKey(), async (c) => {
    const userId = c.get('userId') as string;
    const seed = (c.req.query('seed') ?? '').trim();
    const depth = Math.max(1, Math.min(Number(c.req.query('depth') ?? 2), 4));
    if (!seed)
      return c.json(
        { ok: false, error: { code: 'MISSING_SEED', message: 'seed is required' } },
        400,
      );

    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (!projectIds.length) return c.json({ ok: true, data: { nodes: [], edges: [] } });

    const { data: seedNode } = await db
      .from('graph_nodes')
      .select('id, node_type, label, project_id')
      .in('project_id', projectIds)
      .or(`id.eq.${seed.replace(/[^a-f0-9-]/gi, '')},label.ilike.${seed.replace(/[%,]/g, '')}`)
      .limit(1)
      .maybeSingle();
    if (!seedNode) return c.json({ ok: false, error: { code: 'SEED_NOT_FOUND', message: 'The node to start from was not found.' } }, 404);

    const visitedNodes = new Map<string, { id: string; node_type: string; label: string }>();
    visitedNodes.set(seedNode.id, {
      id: seedNode.id,
      node_type: seedNode.node_type,
      label: seedNode.label,
    });
    const edges: Array<{ source_node_id: string; target_node_id: string; edge_type: string }> = [];
    let frontier = [seedNode.id];

    for (let d = 0; d < depth && frontier.length && visitedNodes.size < 500; d++) {
      const { data: nextEdges } = await db
        .from('graph_edges')
        .select('source_node_id, target_node_id, edge_type')
        .in('project_id', projectIds)
        .or(`source_node_id.in.(${frontier.join(',')}),target_node_id.in.(${frontier.join(',')})`)
        .limit(500);

      const nextIds = new Set<string>();
      for (const e of nextEdges ?? []) {
        edges.push(e);
        if (!visitedNodes.has(e.source_node_id)) nextIds.add(e.source_node_id);
        if (!visitedNodes.has(e.target_node_id)) nextIds.add(e.target_node_id);
      }
      if (nextIds.size === 0) break;

      const { data: newNodes } = await db
        .from('graph_nodes')
        .select('id, node_type, label')
        .in('project_id', projectIds)
        .in('id', Array.from(nextIds).slice(0, 500 - visitedNodes.size));
      for (const n of newNodes ?? []) visitedNodes.set(n.id, n);
      frontier = newNodes?.map((n) => n.id) ?? [];
    }

    return c.json({ ok: true, data: { nodes: Array.from(visitedNodes.values()), edges } });
  });

  /**
   * Single graph node (metadata includes v2 inventory `status` on Action nodes).
   * Used by MCP `get_graph_node` and agents that need one row without listing 200.
   */
  app.get('/v1/admin/graph/node/:nodeId', adminOrApiKey(), async (c) => {
    const nodeId = c.req.param('nodeId')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerReachableProjectIds(c, db, userId);
    const { data: node, error } = await db
      .from('graph_nodes')
      .select('id, project_id, node_type, label, metadata, last_traversed_at, created_at')
      .eq('id', nodeId)
      .in('project_id', projectIds)
      .maybeSingle();
    if (error)
      return dbError(c, error);
    if (!node)
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Node not found' } }, 404);
    return c.json({ ok: true, data: { node } });
  });

  app.get('/v1/admin/graph/blast-radius/:nodeId', adminOrApiKey(), async (c) => {
    const nodeId = c.req.param('nodeId')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerReachableProjectIds(c, db, userId);
    const { data: node } = await db
      .from('graph_nodes')
      .select('id')
      .eq('id', nodeId)
      .in('project_id', projectIds)
      .single();
    if (!node)
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Node not found' } }, 404);
    const affected = await getBlastRadius(db, nodeId);
    return c.json({ ok: true, data: { affected } });
  });

  // ============================================================
  // PHASE 2: BUG ONTOLOGY
  // ============================================================

  app.get('/v1/admin/ontology', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    // Teams v1: any accessible project anchors the ontology read.
    const accessibleIds = await callerProjectIds(c, db, userId);
    if (accessibleIds.length === 0) return c.json({ ok: true, data: { tags: [] } });
    const project = { id: accessibleIds[0] };

    const tags = await getAvailableTags(db, project.id);
    return c.json({ ok: true, data: { tags } });
  });

  app.post('/v1/admin/ontology', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const body = await c.req.json();
    const db = getServiceClient();
    // Teams v1: any accessible project anchors the ontology write.
    const accessibleIds = await callerProjectIds(c, db, userId);
    const project = accessibleIds.length ? { id: accessibleIds[0] } : null;
    if (!project)
      return c.json({ ok: false, error: { code: 'NO_PROJECT', message: 'No project found' } }, 404);

    const { error } = await db.from('bug_ontology').insert({
      project_id: project.id,
      tag: body.tag,
      parent_tag: body.parentTag ?? null,
      description: body.description ?? null,
    });

    if (error) {
      // Never hand Postgres text to the console (it named constraints).
      if (error.code === '23505') {
        return c.json({ ok: false, error: { code: 'DUPLICATE_TAG', message: 'That tag is already in the ontology.' } }, 409);
      }
      return dbError(c, error);
    }
    return c.json({ ok: true });
  });

  // ============================================================
  // PHASE 2: NATURAL LANGUAGE QUERY
  // ============================================================

  app.post('/v1/admin/query', adminOrApiKey(), async (c) => {
    const userId = c.get('userId') as string;
    const { question } = await c.req.json();
    if (typeof question !== 'string' || !question)
      return c.json(
        { ok: false, error: { code: 'MISSING_QUESTION', message: 'question is required' } },
        400,
      );
    const tooLong = questionTooLong(question);
    if (tooLong) return c.json({ ok: false, error: tooLong }, 400);

    const db = getServiceClient();
    // The chosen team's apps: they are asked, and the first one's AI key pays.
    const projectIds = await callerProjectIds(c, db, userId);
    const refused = await viewerAiRefusal(c, db, userId, projectIds);
    if (refused) return refused;

    // SEC (Wave S1 / S-3): per-user hourly rate limit. The NL endpoint fans
    // out to an LLM, a SECURITY DEFINER SQL RPC, and a summariser LLM —
    // easily the most expensive path in the API. An atomic UPSERT inside
    // nl_query_rate_limit_claim either increments the counter or raises
    // `rate_limit_exceeded` (P0001). We surface a 429 so SDKs back off.
    const { error: rateErr } = await db.rpc('nl_query_rate_limit_claim', {
      p_user_id: userId,
      p_max_per_hour: 60,
    });
    if (rateErr) {
      const msg = rateErr.message ?? '';
      if (msg.includes('rate_limit_exceeded')) {
        c.header('Retry-After', '3600');
        return c.json(
          {
            ok: false,
            error: {
              code: 'RATE_LIMITED',
              message:
                'NL-query rate limit reached (60 queries/hour). Try again next hour or contact support for a higher cap.',
            },
          },
          429,
        );
      }
      // Every question spends AI money, so it stops when the counter can't be read (as Ask Mushi does).
      log.error('rate limit RPC failed; refusing the call', { scope: 'nl-query', err: msg });
      c.header('Retry-After', '30');
      return c.json({ ok: false, error: { code: 'RATE_LIMIT_UNAVAILABLE', message: 'Questions are paused for a moment. Try again shortly.' } }, 503);
    }

    if (!projectIds.length)
      return c.json({ ok: true, data: { results: [], summary: requestedProjectId(c) ? 'No projects found.' : 'This workspace has no app yet, so there is no data to ask about.' } });

    const startedAt = Date.now();
    try {
      const result = await executeNaturalLanguageQuery(db, projectIds, question);
      const latencyMs = Date.now() - startedAt;
      // Persist on success — best-effort; if the insert fails we still return
      // the answer so the user isn't blocked on telemetry.
      db.from('nl_query_history')
        .insert({
          project_id: projectIds[0] ?? null,
          user_id: userId,
          prompt: question,
          sql: result.sql,
          summary: result.summary,
          explanation: result.explanation,
          row_count: Array.isArray(result.results) ? result.results.length : 0,
          latency_ms: latencyMs,
        })
        .then(({ error }) => {
          if (error) log.warn('nl_query_history insert failed', { err: errorForLog(error) });
        });

      return c.json({ ok: true, data: { ...result, latencyMs } });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const latencyMs = Date.now() - startedAt;
      db.from('nl_query_history')
        .insert({
          project_id: projectIds[0] ?? null,
          user_id: userId,
          prompt: question,
          error: message,
          latency_ms: latencyMs,
        })
        .then(({ error }) => {
          if (error) log.warn('nl_query_history insert failed', { err: errorForLog(error) });
        });
      return c.json({ ok: false, error: { code: 'QUERY_ERROR', message } }, 400);
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Raw SQL query — authenticated admin sends explicit SQL instead of a
  // natural-language question. Skips the LLM plan + summary steps (no AI
  // cost); everything else is identical to the NL path: same rate limit,
  // same sanitization pipeline (DANGEROUS_PATTERNS + FORBIDDEN_SCHEMAS +
  // SELECT/WITH gate + $1 scoping + comment stripping), same Postgres RPC,
  // same audit trail. Extra guards specific to raw SQL mode:
  //   - Table allowlist: only approved analytics tables (no nl_query_history,
  //     audit_logs, byok_audit_log, etc.)
  //   - LIMIT auto-append: if the user forgets LIMIT, append LIMIT 100
  //   - Input length cap: max 4 000 chars
  // ─────────────────────────────────────────────────────────────────────────
  app.post('/v1/admin/query/raw', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const body = (await c.req.json().catch(() => ({}))) as { sql?: string };
    const rawSql = body.sql?.trim() ?? '';
    if (!rawSql) {
      return c.json(
        { ok: false, error: { code: 'MISSING_SQL', message: 'sql is required' } },
        400,
      );
    }

    const db = getServiceClient();

    // Reuse the same per-user hourly rate limit as the NL endpoint. Raw SQL
    // is cheaper (no LLM) but still hits the Postgres RPC and could be abused
    // for data exfiltration if unlimited.
    const { error: rateErr } = await db.rpc('nl_query_rate_limit_claim', {
      p_user_id: userId,
      p_max_per_hour: 60,
    });
    if (rateErr) {
      const msg = rateErr.message ?? '';
      if (msg.includes('rate_limit_exceeded')) {
        c.header('Retry-After', '3600');
        return c.json(
          {
            ok: false,
            error: {
              code: 'RATE_LIMITED',
              message: 'Query rate limit reached (60 queries/hour). Try again next hour.',
            },
          },
          429,
        );
      }
      log.error('rate limit RPC failed; refusing the call', { scope: 'raw-query', err: msg });
      c.header('Retry-After', '30');
      return c.json({ ok: false, error: { code: 'RATE_LIMIT_UNAVAILABLE', message: 'Queries are paused for a moment. Try again shortly.' } }, 503);
    }

    const projectIds = await callerProjectIds(c, db, userId);
    const refused = await viewerAiRefusal(c, db, userId, projectIds);
    if (refused) return refused;
    if (!projectIds.length) {
      return c.json({ ok: true, data: { sql: rawSql, results: [], rowCount: 0 } });
    }

    let cleanedSql: string;
    try {
      cleanedSql = sanitizeSql(rawSql, { tableAllowlist: true, requireProjectIdParam: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'INVALID_SQL', message } }, 400);
    }

    const startedAt = Date.now();
    const results: unknown[] = [];
    for (const projectId of projectIds) {
      const { data, error } = await db.rpc('execute_readonly_query', {
        query_text: cleanedSql,
        project_id_param: projectId,
      });
      if (error) {
        const message = `Query execution failed: ${error.message}`;
        const latencyMs = Date.now() - startedAt;
        db.from('nl_query_history')
          .insert({
            project_id: projectIds[0] ?? null,
            user_id: userId,
            prompt: rawSql,
            sql: cleanedSql,
            error: message,
            latency_ms: latencyMs,
            mode: 'raw',
          })
          .then(({ error: e }) => {
            if (e) log.warn('raw_query_history insert failed', { err: errorForLog(e) });
          });
        return c.json({ ok: false, error: { code: 'QUERY_ERROR', message } }, 400);
      }
      if (data) results.push(...(Array.isArray(data) ? data : [data]));
      if (results.length >= 100) break;
    }

    const latencyMs = Date.now() - startedAt;
    db.from('nl_query_history')
      .insert({
        project_id: projectIds[0] ?? null,
        user_id: userId,
        prompt: rawSql,
        sql: cleanedSql,
        row_count: results.length,
        latency_ms: latencyMs,
        mode: 'raw',
      })
      .then(({ error: e }) => {
        if (e) log.warn('raw_query_history insert failed', { err: errorForLog(e) });
      });

    return c.json({
      ok: true,
      data: { sql: cleanedSql, results: results.slice(0, 100), rowCount: results.length, latencyMs },
    });
  });
}
