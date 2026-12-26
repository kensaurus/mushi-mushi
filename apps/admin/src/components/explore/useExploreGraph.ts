/**
 * What the Code map draws: the files (or symbols) and links left by the filters, the folders that
 * are open, and where each box stands on the canvas.
 */

import { useCallback, useMemo, useState } from 'react'
import type { Edge, Node } from '@xyflow/react'
import type { useTheme } from '../../lib/useTheme'
import { exploreGridLayout, EXPLORE_HEADER_H } from './exploreLayout'
import { LAYER_COLORS, LAYER_LABELS, LAYER_ORDER } from './exploreLayers'
import { expandFileGraph, type ExploreEdge, type ExploreLayer, type ExploreNode, type ExplorePayload } from './exploreTypes'
import { AUTO_OPEN_TARGET, AUTO_OPEN_TARGET_NARROW, autoOpenFolders, foldersToReveal, layoutFolderView, rollUpGraph, type FolderView } from './exploreFolderGraph'
import { githubTreeUrl } from './exploreGithub'

export type DensityMode = 'files' | 'symbols'

export function useExploreGraph({
  payload,
  density,
  narrow,
  theme,
  repoUrl,
  selectedNode,
  highlightIds,
  activeLayerFilter,
  filenameFilter,
}: {
  payload: ExplorePayload | null
  density: DensityMode
  narrow: boolean
  theme: ReturnType<typeof useTheme>['resolved']
  repoUrl: string | null
  selectedNode: ExploreNode | null
  highlightIds: Set<string>
  activeLayerFilter: ExploreLayer | null
  filenameFilter: string
}) {
  // Files mode sends the stored graph's compact file layer: every file and
  // its resolved imports, keyed by path.
  const expanded = useMemo(
    () => (payload?.file_graph ? expandFileGraph(payload.file_graph) : null),
    [payload?.file_graph],
  )
  const allNodes: ExploreNode[] = useMemo(() => expanded?.nodes ?? payload?.nodes ?? [], [expanded, payload?.nodes])
  const allEdges: ExploreEdge[] = useMemo(() => expanded?.edges ?? payload?.edges ?? [], [expanded, payload?.edges])

  const nodes = useMemo(() => {
    let result = allNodes
    if (activeLayerFilter) result = result.filter((n) => n.metadata.layer === activeLayerFilter)
    if (filenameFilter.trim()) {
      const q = filenameFilter.trim().toLowerCase()
      result = result.filter(
        (n) =>
          n.label.toLowerCase().includes(q) || n.metadata.file_path.toLowerCase().includes(q),
      )
    }
    return result
  }, [allNodes, activeLayerFilter, filenameFilter])

  const filteredNodeIds = useMemo(() => new Set(nodes.map((n) => n.id)), [nodes])

  const edges = useMemo(() => {
    if (!activeLayerFilter && !filenameFilter.trim()) return allEdges
    return allEdges.filter(
      (e) => filteredNodeIds.has(e.source_node_id) && filteredNodeIds.has(e.target_node_id),
    )
  }, [allEdges, activeLayerFilter, filenameFilter, filteredNodeIds])

  const positions = useMemo(() => exploreGridLayout(nodes), [nodes])

  // Files mode draws folders that open (exploreFolderGraph.ts): about 40
  // boxes first, laid out along the imports. Symbols keep the layer columns.
  const folderMode = density === 'files'
  // A phone fits about a dozen readable boxes, a desktop about forty.
  const autoOpen = useMemo(
    () => (folderMode ? autoOpenFolders(nodes, narrow ? AUTO_OPEN_TARGET_NARROW : AUTO_OPEN_TARGET) : new Set<string>()),
    [folderMode, nodes, narrow],
  )
  const [openOverride, setOpenOverride] = useState<{ base: Set<string>; open: Set<string> } | null>(null)
  // A new node set (filter, project, density) starts from its own automatic opening.
  const openFolders = openOverride && openOverride.base === autoOpen ? openOverride.open : autoOpen
  const setOpenFolders = useCallback(
    (next: Set<string>) => setOpenOverride({ base: autoOpen, open: next }),
    [autoOpen],
  )
  const folderView: FolderView | null = useMemo(
    () => (folderMode ? rollUpGraph(nodes, edges, openFolders) : null),
    [folderMode, nodes, edges, openFolders],
  )
  const folderPositions = useMemo(() => (folderView ? layoutFolderView(folderView) : null), [folderView])

  // Show a highlighted or selected file as itself: open the folders above it.
  const revealPaths = useCallback(
    (paths: string[]) => {
      if (!folderMode || paths.length === 0 || paths.length > 12) return
      const next = new Set(openFolders)
      let changed = false
      for (const p of paths) {
        for (const d of foldersToReveal(p)) {
          if (!next.has(d)) {
            next.add(d)
            changed = true
          }
        }
      }
      if (changed) setOpenFolders(next)
    },
    [folderMode, openFolders, setOpenFolders],
  )

  const flowNodes: Node[] = useMemo(() => {
    if (folderView && folderPositions) {
      const highlightedPaths = highlightIds.size > 0
        ? nodes.filter((n) => highlightIds.has(n.id)).map((n) => n.metadata.file_path)
        : []
      return folderView.boxes.map((b) => {
        const pos = folderPositions.get(b.id) ?? { x: 0, y: 0 }
        if (b.kind === 'file' && b.node) {
          const isSelected = selectedNode?.id === b.node.id
          const isDimmed = highlightIds.size > 0 && !highlightIds.has(b.node.id)
          return {
            id: b.id,
            position: pos,
            data: { node: b.node, isSelected, isDimmed, theme },
            type: 'default',
            style: { background: 'transparent', border: 'none', padding: 0, width: 'auto' },
          } as unknown as Node
        }
        const isHighlighted = highlightedPaths.some((p) => p.startsWith(`${b.path}/`))
        return {
          id: b.id,
          position: pos,
          data: {
            path: b.path,
            label: b.label,
            fileCount: b.fileCount,
            layer: b.layer,
            isDimmed: highlightIds.size > 0 && !isHighlighted,
            isHighlighted,
            theme,
            githubUrl: githubTreeUrl(repoUrl, b.path),
          },
          type: 'folder',
          style: { background: 'transparent', border: 'none', padding: 0, width: 'auto' },
        } as unknown as Node
      })
    }
    return nodes.map((n) => {
      const pos = positions.get(n.id) ?? { x: 0, y: 0 }
      const isSelected = selectedNode?.id === n.id
      const isDimmed = highlightIds.size > 0 && !highlightIds.has(n.id)
      return {
        id: n.id,
        position: pos,
        data: { node: n, isSelected, isDimmed, theme },
        type: 'default',
        label: n.label,
        style: { background: 'transparent', border: 'none', padding: 0, width: 'auto' },
      } as unknown as Node
    })
  }, [folderView, folderPositions, nodes, positions, selectedNode, highlightIds, theme, repoUrl])

  const layerHeaderNodes: Node[] = useMemo(() => {
    const headers: Node[] = []
    if (folderMode) return headers
    for (const layer of LAYER_ORDER) {
      const layerNodes = nodes.filter((n) => (n.metadata.layer as string) === layer)
      if (!layerNodes.length) continue
      const layerPositions = layerNodes
        .map((n) => positions.get(n.id))
        .filter((p): p is { x: number; y: number } => !!p)
      if (!layerPositions.length) continue
      const minX = Math.min(...layerPositions.map((p) => p.x))
      const maxX = Math.max(...layerPositions.map((p) => p.x))
      const minY = Math.min(...layerPositions.map((p) => p.y))
      const centerX = (minX + maxX) / 2
      headers.push({
        id: `__hdr_${layer}`,
        position: { x: centerX - 55, y: minY - EXPLORE_HEADER_H },
        data: {
          label: LAYER_LABELS[layer],
          count: layerNodes.length,
          color: LAYER_COLORS[layer],
          layer,
        },
        type: 'layerHeader',
        selectable: false,
        draggable: false,
        style: { background: 'transparent', border: 'none', padding: 0 },
      } as unknown as Node)
    }
    return headers
  }, [folderMode, nodes, positions])

  const nodeLayerMap = useMemo(() => {
    const m = new Map<string, ExploreLayer>()
    for (const n of nodes) m.set(n.id, (n.metadata.layer as ExploreLayer) ?? 'other')
    return m
  }, [nodes])

  const flowEdges: Edge[] = useMemo(() => {
    if (folderView) {
      const layerOf = new Map(folderView.boxes.map((b) => [b.id, b.layer]))
      const maxCount = Math.max(1, ...folderView.edges.map((e) => e.count))
      return folderView.edges.map((e) => {
        const color = LAYER_COLORS[layerOf.get(e.source) ?? 'other'] ?? LAYER_COLORS.other
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          markerEnd: { type: 'arrowclosed', width: 7, height: 7, color },
          // More imports, a thicker line (1 to 4 px); the count is the hover text.
          style: { stroke: color, strokeWidth: 1 + 3 * Math.sqrt(e.count / maxCount), opacity: highlightIds.size > 0 ? 0.15 : 0.45 },
          label: e.count > 1 && folderView.edges.length <= 60 ? String(e.count) : undefined,
          labelStyle: { fontSize: 11, fill: color },
          labelBgStyle: { fillOpacity: 0 },
          ariaLabel: `${e.count} import${e.count === 1 ? '' : 's'}`,
        } as Edge
      })
    }
    return edges.map((e) => {
      const srcLayer = nodeLayerMap.get(e.source_node_id) ?? 'other'
      const color = LAYER_COLORS[srcLayer] ?? LAYER_COLORS.other
      const isHighlighted =
        highlightIds.size > 0 &&
        (highlightIds.has(e.source_node_id) || highlightIds.has(e.target_node_id))
      const opacity = highlightIds.size > 0 ? (isHighlighted ? 0.85 : 0.05) : 0.35
      return {
        id: e.id,
        source: e.source_node_id,
        target: e.target_node_id,
        markerEnd: { type: 'arrowclosed', width: 7, height: 7, color },
        style: {
          stroke: color,
          strokeWidth: isHighlighted ? 1.8 : 1,
          opacity,
        },
      } as Edge
    })
  }, [folderView, edges, highlightIds, nodeLayerMap])

  return {
    allNodes,
    allEdges,
    nodes,
    edges,
    folderView,
    openFolders,
    setOpenFolders,
    resetFolders: () => setOpenOverride(null),
    revealPaths,
    canvasNodes: [...layerHeaderNodes, ...flowNodes],
    flowEdges,
  }
}
