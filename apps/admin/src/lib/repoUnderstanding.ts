/**
 * FILE: apps/admin/src/lib/repoUnderstanding.ts
 * PURPOSE: Shapes and pure helpers for the repo digest ("Copy digest") and
 *          the architecture diagram on /explore and report detail
 *          (Plan 020 §10.3). Mirrors api/routes/repo-digest.ts and
 *          api/routes/repo-diagram.ts; positions come from the server so the
 *          console and the public page draw the same picture.
 */

import type { Edge, Node } from '@xyflow/react'

/** Budget choices for "Copy digest", in estimated tokens. */
export const DIGEST_BUDGET_OPTIONS = [
  { tokens: 25_000, label: 'Small (~25k tokens, fits any chat)' },
  { tokens: 50_000, label: 'Medium (~50k tokens)' },
  { tokens: 100_000, label: 'Large (~100k tokens)' },
  { tokens: 200_000, label: 'Max (~200k tokens)' },
] as const

export const DEFAULT_DIGEST_BUDGET = 50_000

export interface RepoDigestResponse {
  owner: string
  repo: string
  sha: string
  ref: string
  budget_tokens: number
  total_tokens: number
  eligible_files: number
  files: Array<{ path: string; tokens: number; truncated: boolean }>
  dropped_counts: Record<string, number>
  redacted: Array<{ path: string; label: string }>
  tree_truncated: boolean
  scope: {
    kind: 'repo' | 'path' | 'report'
    label: string
    report_id?: string
    sources?: { stack_frames: number; fix_files: number; related_code: number; dependents: number }
  }
  cached: boolean
  text: string
}

export function digestPath(projectId: string, opts: { budgetTokens: number; reportId?: string | null }): string {
  const qs = new URLSearchParams({ budget: String(opts.budgetTokens) })
  if (opts.reportId) qs.set('report_id', opts.reportId)
  return `/v1/admin/projects/${projectId}/codebase/digest?${qs}`
}

/** One plain-English line for the toast after a copy. */
export function digestCopiedSummary(d: RepoDigestResponse): string {
  const parts = [
    `${d.files.length} of ${d.eligible_files} files`,
    `about ${d.total_tokens.toLocaleString('en-US')} tokens`,
    `commit ${d.sha.slice(0, 7)}`,
  ]
  if (d.redacted.length > 0) {
    const one = d.redacted.length === 1
    parts.push(`${d.redacted.length} file${one ? '' : 's'} left out because ${one ? 'it looks like a secret' : 'they look like secrets'}`)
  }
  let line = parts.join(' · ')
  if (d.scope.kind === 'report') {
    const linked = d.scope.sources
      ? d.scope.sources.stack_frames + d.scope.sources.fix_files + d.scope.sources.related_code + d.scope.sources.dependents
      : 0
    line = linked > 0
      ? `${linked} file${linked === 1 ? ' linked to this bug goes' : 's linked to this bug go'} first. ${line}`
      : `No files are linked to this bug yet, so this is the whole repo by priority. ${line}`
  }
  return line
}

interface DiagramGroup {
  id: string
  label: string
  x: number
  y: number
  w: number
  h: number
}

interface DiagramNode {
  id: string
  label: string
  group: string
  path: string | null
  path_invalid?: boolean
  description: string
  x: number
  y: number
}

interface DiagramEdge {
  from: string
  to: string
  label: string
}

/** Version 2 diagrams (2026-12-02): one box per group, and each group's own picture. */
interface DiagramOverview {
  v: 2
  boxes: Array<{ id: string; x: number; y: number; w: number; h: number; nodes: number }>
  edges: Array<{ from: string; to: string; count: number }>
  detail: Array<{ group: string; w: number; h: number; nodes: Array<{ id: string; x: number; y: number }> }>
}

export interface DiagramGraph {
  groups: DiagramGroup[]
  nodes: DiagramNode[]
  edges: DiagramEdge[]
  /** Absent on diagrams drawn before version 2: those render as one picture. */
  overview?: DiagramOverview
}

interface DiagramRow {
  id: string
  commit_sha: string
  repo_owner: string
  repo_name: string
  graph: DiagramGraph
  stats: { invalid_paths?: string[]; ref?: string; nodes?: number }
  model: string | null
  updated_at: string
}

export type DiagramPublication =
  | { published: false }
  | {
      published: true
      url: string
      /** The page's Markdown twin, for agents and answer engines. */
      markdown_url?: string
      /** A README badge linking to the page. */
      badge_markdown?: string
      /** False until the crawlable page file exists; the link goes to the interactive view meanwhile. */
      indexable?: boolean
      commit_sha: string
      repo_private: boolean
      published_at: string
      outdated: boolean
    }

interface DiagramPermissions {
  /** Anyone but a viewer can draw or redraw. */
  can_draw: boolean
  /** Only a project owner or admin can publish or unpublish the public page. */
  can_manage_page: boolean
}

export interface DiagramResponse {
  diagram: DiagramRow | null
  publication: DiagramPublication
  /** Absent from older servers: treat as allowed and let the server decide. */
  permissions?: DiagramPermissions
  reused?: boolean
}

export interface DiagramPublishPreview {
  diagram_id: string
  repo_private: boolean
  payload: { owner: string; repo: string; sha: string; nodes: DiagramNode[]; groups: DiagramGroup[]; edges: DiagramEdge[] }
  payload_hash: string
  url: string
  /** Project owner/admin AND write access to the repo on GitHub. */
  can_publish: boolean
  /** Plain-English reason when can_publish is false. */
  publish_blocked_reason: string | null
}

interface DiagramNodeOverlay {
  report_count: number
  finding_count: number
  reports: Array<{ id: string; summary: string | null; severity: string | null; status: string | null }>
  findings: Array<{ id: string; rule_id: string; severity: string | null; message: string; file_path: string; line: number | null }>
}

/** GET …/codebase/diagram/overlay — open reports and code findings per part. */
export interface DiagramOverlayResponse {
  diagram_id: string
  nodes: Record<string, DiagramNodeOverlay>
  unplaced: { reports: number; findings: number }
  /** False when GitHub could not be read, so stack frames were not placed. */
  frames_matched: boolean
  considered: { reports: number; findings: number; findings_days: number }
}

/** Whether the crawlable static page was written (or removed) alongside the publish. */
export type StaticPageStatus = 'written' | 'deleted' | 'not_configured' | 'failed'

/** Toast after a publish: plain English about the search-friendly page. */
export function publishToast(staticPage: StaticPageStatus | undefined): { tone: 'success' | 'warn'; title: string; description: string } {
  if (staticPage === 'failed') {
    return {
      tone: 'warn',
      title: 'Public page is live, but not yet for search engines',
      description: 'The search-friendly version could not be saved. Publish again to retry.',
    }
  }
  if (staticPage === 'not_configured') {
    return {
      tone: 'success',
      title: 'Public page is live',
      description: 'Search engines will see it once the page store is set up (docs/operators/public-diagram-pages.md).',
    }
  }
  return { tone: 'success', title: 'Public page is live', description: 'Search engines can find it, and a Markdown copy is published too.' }
}

/** Must match DIAGRAM_NODE_W / _H in _shared/repo-diagram.ts. */
const DIAGRAM_NODE_W = 220
const DIAGRAM_NODE_H = 64

export interface DiagramFlowData extends Record<string, unknown> {
  kind: 'group' | 'component' | 'overviewGroup'
  label: string
  /** Overview box: parts in the group. */
  parts?: number
  /** Overview box: the group with the most open bug reports (one at most). */
  accent?: boolean
  description?: string
  path?: string | null
  pathInvalid?: boolean
  selected?: boolean
  /** Open bug reports on this part. */
  reportCount?: number
  /** Code findings on this part. */
  findingCount?: number
}

/** React Flow nodes and edges from the server's laid-out graph. Groups render behind their components. */
export function diagramToFlow(
  graph: DiagramGraph,
  selectedId: string | null,
  overlay: DiagramOverlayResponse | null = null,
): { nodes: Node<DiagramFlowData>[]; edges: Edge[] } {
  const groupNodes: Node<DiagramFlowData>[] = graph.groups.map((g) => ({
    id: `group:${g.id}`,
    type: 'diagramGroup',
    position: { x: g.x, y: g.y },
    data: { kind: 'group', label: g.label },
    style: { width: g.w, height: g.h },
    draggable: false,
    selectable: false,
    zIndex: 0,
  }))
  const componentNodes: Node<DiagramFlowData>[] = graph.nodes.map((n) => ({
    id: n.id,
    type: 'diagramComponent',
    position: { x: n.x, y: n.y },
    data: {
      kind: 'component',
      label: n.label,
      description: n.description,
      path: n.path,
      pathInvalid: n.path_invalid === true,
      selected: n.id === selectedId,
      reportCount: overlay?.nodes[n.id]?.report_count ?? 0,
      findingCount: overlay?.nodes[n.id]?.finding_count ?? 0,
    },
    style: { width: DIAGRAM_NODE_W, height: DIAGRAM_NODE_H },
    draggable: false,
    zIndex: 1,
  }))
  const edges: Edge[] = graph.edges.map((e) => ({
    id: `${e.from}->${e.to}`,
    source: e.from,
    target: e.to,
    label: e.label || undefined,
    animated: selectedId !== null && (e.from === selectedId || e.to === selectedId),
  }))
  return { nodes: [...groupNodes, ...componentNodes], edges }
}

/** Open reports and findings per group, summed over its parts. */
function groupTotals(graph: DiagramGraph, overlay: DiagramOverlayResponse | null): Map<string, { reports: number; findings: number }> {
  const totals = new Map<string, { reports: number; findings: number }>()
  for (const n of graph.nodes) {
    const o = overlay?.nodes[n.id]
    const t = totals.get(n.group) ?? { reports: 0, findings: 0 }
    t.reports += o?.report_count ?? 0
    t.findings += o?.finding_count ?? 0
    totals.set(n.group, t)
  }
  return totals
}

/**
 * The group with the most open reports, or null when none has any. Ties go to the first group.
 * @internal Exported for tests.
 */
export function hottestGroup(graph: DiagramGraph, overlay: DiagramOverlayResponse | null): string | null {
  let best: string | null = null
  let bestCount = 0
  const totals = groupTotals(graph, overlay)
  for (const g of graph.groups) {
    const n = totals.get(g.id)?.reports ?? 0
    if (n > bestCount) {
      best = g.id
      bestCount = n
    }
  }
  return best
}

/**
 * Version 2 overview: one box per group (at most nine), the calls between
 * groups as orthogonal edges with their count. Report counts come from the
 * overlay, so they stay in the console and never reach the public page.
 */
export function overviewToFlow(
  graph: DiagramGraph,
  overlay: DiagramOverlayResponse | null = null,
): { nodes: Node<DiagramFlowData>[]; edges: Edge[] } {
  const o = graph.overview
  if (!o) return { nodes: [], edges: [] }
  const label = new Map(graph.groups.map((g) => [g.id, g.label]))
  const totals = groupTotals(graph, overlay)
  const hot = hottestGroup(graph, overlay)
  const nodes: Node<DiagramFlowData>[] = o.boxes.map((b) => ({
    id: `group:${b.id}`,
    type: 'diagramOverviewGroup',
    position: { x: b.x, y: b.y },
    data: {
      kind: 'overviewGroup',
      label: label.get(b.id) ?? b.id,
      parts: b.nodes,
      reportCount: totals.get(b.id)?.reports ?? 0,
      findingCount: totals.get(b.id)?.findings ?? 0,
      accent: b.id === hot,
    },
    style: { width: b.w, height: b.h },
    draggable: false,
  }))
  const edges: Edge[] = o.edges.map((e) => ({
    id: `group:${e.from}->group:${e.to}`,
    source: `group:${e.from}`,
    target: `group:${e.to}`,
    type: 'step',
    label: e.count > 1 ? String(e.count) : undefined,
    ariaLabel: `${label.get(e.from) ?? e.from} to ${label.get(e.to) ?? e.to}: ${e.count} connection${e.count === 1 ? '' : 's'}`,
  }))
  return { nodes, edges }
}

/** Version 2 drill-down: one group's parts, laid out along the calls between them. */
export function groupDetailToFlow(
  graph: DiagramGraph,
  groupId: string,
  selectedId: string | null,
  overlay: DiagramOverlayResponse | null = null,
): { nodes: Node<DiagramFlowData>[]; edges: Edge[]; external: Array<{ group: string; label: string; count: number }> } {
  const detail = graph.overview?.detail.find((d) => d.group === groupId)
  if (!detail) return { nodes: [], edges: [], external: [] }
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const inGroup = new Set(detail.nodes.map((n) => n.id))
  const nodes: Node<DiagramFlowData>[] = detail.nodes.flatMap((p) => {
    const n = byId.get(p.id)
    if (!n) return []
    return [{
      id: n.id,
      type: 'diagramComponent',
      position: { x: p.x, y: p.y },
      data: {
        kind: 'component',
        label: n.label,
        description: n.description,
        path: n.path,
        pathInvalid: n.path_invalid === true,
        selected: n.id === selectedId,
        reportCount: overlay?.nodes[n.id]?.report_count ?? 0,
        findingCount: overlay?.nodes[n.id]?.finding_count ?? 0,
      },
      style: { width: DIAGRAM_NODE_W, height: DIAGRAM_NODE_H },
      draggable: false,
    }]
  })
  const edges: Edge[] = graph.edges
    .filter((e) => inGroup.has(e.from) && inGroup.has(e.to))
    .map((e) => ({
      id: `${e.from}->${e.to}`,
      source: e.from,
      target: e.to,
      type: 'step',
      label: e.label || undefined,
      animated: selectedId !== null && (e.from === selectedId || e.to === selectedId),
    }))
  // Calls that leave the group, summed per other group: shown as text beside the picture.
  const label = new Map(graph.groups.map((g) => [g.id, g.label]))
  const external = new Map<string, number>()
  for (const e of graph.edges) {
    const a = inGroup.has(e.from)
    const b = inGroup.has(e.to)
    if (a === b) continue
    const other = byId.get(a ? e.to : e.from)?.group
    if (other) external.set(other, (external.get(other) ?? 0) + 1)
  }
  return {
    nodes,
    edges,
    external: [...external.entries()].map(([group, count]) => ({ group, label: label.get(group) ?? group, count })),
  }
}

/** A link to the file or folder on GitHub at the diagram's commit. */
export function githubPathUrl(owner: string, repo: string, sha: string, path: string): string {
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  return `https://github.com/${owner}/${repo}/tree/${sha}/${encoded}`
}

/** Copy text from an async source without losing the click's user activation. */
export async function copyTextFrom(load: () => Promise<string>): Promise<void> {
  const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
  if (!clip) throw new Error('Clipboard is not available in this browser')
  // ClipboardItem with a promise keeps the click's permission while the
  // digest is built (that can take a few seconds); writeText after an await
  // is refused by some browsers.
  if (typeof ClipboardItem !== 'undefined' && typeof clip.write === 'function') {
    const blob = load().then((text) => new Blob([text], { type: 'text/plain' }))
    try {
      await clip.write([new ClipboardItem({ 'text/plain': blob })])
      return
    } catch (err) {
      // A browser without promise support in ClipboardItem: fall through once
      // the text is ready. A failed load re-throws here.
      const text = await blob.then((b) => b.text())
      if (!text) throw err
      await clip.writeText(text)
      return
    }
  }
  await clip.writeText(await load())
}
