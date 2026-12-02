/**
 * React Flow drawing of the AI architecture diagram. Positions come from the
 * server's deterministic layout (_shared/repo-diagram.ts), so nothing moves
 * between renders and the public page matches this picture.
 *
 * Version 2 diagrams open on an overview of at most nine groups; clicking a
 * group shows its parts. Version 1 diagrams (no overview) stay one picture.
 */

import { useMemo, useState } from 'react'
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  type NodeMouseHandler,
  type NodeProps,
  type Node,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {
  diagramToFlow,
  groupDetailToFlow,
  overviewToFlow,
  type DiagramFlowData,
  type DiagramGraph,
  type DiagramOverlayResponse,
} from '../../lib/repoUnderstanding'
import { Badge } from '../ui'

function DiagramGroupNode({ data }: NodeProps<Node<DiagramFlowData>>) {
  return (
    <div className="h-full w-full rounded-md border border-edge-subtle bg-surface-raised/40">
      <div className="px-3 pt-2 text-2xs font-semibold text-fg-secondary">{data.label}</div>
    </div>
  )
}

function CountBadges({ data }: { data: DiagramFlowData }) {
  return (
    <>
      {(data.reportCount ?? 0) > 0 && (
        <Badge
          tone="danger"
          className="shrink-0 text-3xs"
          title={`${data.reportCount} open bug report${data.reportCount === 1 ? '' : 's'}`}
          data-testid="diagram-node-reports"
        >
          {data.reportCount} bug{data.reportCount === 1 ? '' : 's'}
        </Badge>
      )}
      {(data.findingCount ?? 0) > 0 && (
        <Badge
          tone="warn"
          className="shrink-0 text-3xs"
          title={`${data.findingCount} code finding${data.findingCount === 1 ? '' : 's'}`}
          data-testid="diagram-node-findings"
        >
          {data.findingCount} finding{data.findingCount === 1 ? '' : 's'}
        </Badge>
      )}
    </>
  )
}

function DiagramComponentNode({ data }: NodeProps<Node<DiagramFlowData>>) {
  const tone = data.selected
    ? 'border-brand bg-brand/10'
    : data.pathInvalid
      ? 'border-dashed border-warn/60 bg-surface-raised'
      : 'border-edge bg-surface-raised'
  return (
    <div
      className={`h-full w-full rounded-sm border px-2.5 py-1.5 text-left shadow-card ${tone}`}
      title={data.description || data.label}
    >
      <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-transparent" />
      <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-transparent" />
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1 truncate text-xs font-medium text-fg">{data.label}</div>
        <CountBadges data={data} />
      </div>
      <div className="truncate font-mono text-3xs text-fg-faint">
        {data.path ?? (data.pathInvalid ? 'path not found in the repo' : 'no single path')}
      </div>
    </div>
  )
}

/** An overview box: the group's name and how many parts it holds. Click to open. */
function DiagramOverviewGroupNode({ data }: NodeProps<Node<DiagramFlowData>>) {
  // One accent only: the group with the most open bug reports.
  const tone = data.accent ? 'border-danger/70 border-l-4' : 'border-edge'
  return (
    <div
      className={`flex h-full w-full cursor-pointer flex-col justify-center rounded-sm border bg-surface-raised px-2.5 py-1.5 text-left shadow-card hover:border-brand ${tone}`}
      title={`Open ${data.label}`}
      data-testid="diagram-overview-group"
    >
      <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-transparent" />
      <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-transparent" />
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1 truncate text-xs font-semibold text-fg">{data.label}</div>
        <CountBadges data={data} />
      </div>
      <div className="text-3xs tabular-nums text-fg-faint">
        {data.parts ?? 0} part{data.parts === 1 ? '' : 's'}
      </div>
    </div>
  )
}

const NODE_TYPES = {
  diagramGroup: DiagramGroupNode,
  diagramComponent: DiagramComponentNode,
  diagramOverviewGroup: DiagramOverviewGroupNode,
}

interface Props {
  graph: DiagramGraph
  selectedId: string | null
  onSelect: (id: string | null) => void
  overlay?: DiagramOverlayResponse | null
}

export function ExploreDiagramCanvas({ graph, selectedId, onSelect, overlay = null }: Props) {
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const hasOverview = Boolean(graph.overview)
  // A redraw can drop the group that was open.
  const group = openGroup && graph.groups.some((g) => g.id === openGroup) ? openGroup : null
  const detail = useMemo(
    () => (hasOverview && group ? groupDetailToFlow(graph, group, selectedId, overlay) : null),
    [hasOverview, graph, group, selectedId, overlay],
  )
  const { nodes, edges } = useMemo(() => {
    if (!hasOverview) return diagramToFlow(graph, selectedId, overlay)
    return detail ?? overviewToFlow(graph, overlay)
  }, [hasOverview, graph, selectedId, overlay, detail])

  const onNodeClick: NodeMouseHandler = (_e, node) => {
    if (node.type === 'diagramOverviewGroup') {
      setOpenGroup(node.id.replace(/^group:/, ''))
      onSelect(null)
      return
    }
    if (node.type === 'diagramComponent') onSelect(node.id)
  }
  const groupLabel = graph.groups.find((g) => g.id === group)?.label ?? group

  return (
    <div className="space-y-1.5">
      {hasOverview && (
        <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-fg-secondary" data-testid="explore-diagram-crumbs">
          {group ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setOpenGroup(null)
                  onSelect(null)
                }}
                className="text-fg-muted underline hover:text-fg"
              >
                All groups
              </button>
              <span className="text-fg-faint" aria-hidden="true">›</span>
              <span className="font-semibold text-fg">{groupLabel}</span>
              {detail && detail.external.length > 0 && (
                <span className="text-fg-faint">
                  · talks to {detail.external.map((x) => `${x.label} (${x.count})`).join(', ')}
                </span>
              )}
            </>
          ) : (
            <span className="text-fg-faint">
              {graph.groups.length} group{graph.groups.length === 1 ? '' : 's'} · click one to see its parts
            </span>
          )}
        </div>
      )}
      <div className="h-[420px] w-full overflow-hidden rounded-md border border-edge-subtle sm:h-[560px]" data-testid="explore-diagram-canvas">
        <ReactFlowProvider>
          <ReactFlow
            // Remount per view so fitView frames the overview or the open group.
            key={group ?? 'overview'}
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodeClick={onNodeClick}
            onPaneClick={() => onSelect(null)}
            nodesConnectable={false}
            fitView
            minZoom={0.2}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={24} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </ReactFlowProvider>
      </div>
    </div>
  )
}
