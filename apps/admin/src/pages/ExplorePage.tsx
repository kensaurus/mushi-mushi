/**
 * Codebase Atlas — /explore
 *
 * Tabs: Overview | Graph | Layers | Search | Index
 * Graph/Layers/Search reuse the ReactFlow canvas, Sankey lane, and semantic search.
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { type Edge, type Node } from '@xyflow/react'
import '@xyflow/react/dist/style.css'

import { usePageData } from '../lib/usePageData'
import { usePageCopy } from '../lib/copy'
import { useExploreUx, resolveBeginnerExploreTab, resolveQuickExploreTab } from '../lib/exploreModeUx'
import { useQuickstartLandingTab } from '../lib/useQuickstartTab'
import {
  resolveExploreTab,
  primaryTabOf,
  defaultTabForPrimary,
  EXPLORE_PRIMARY_TABS,
  EXPLORE_UNDERSTAND_VIEWS,
  EXPLORE_MAP_VIEWS,
  isUnderstandView,
  isMapView,
  exploreTabSearchParams,
  type ExplorePrimaryTabId,
  type ExploreUnderstandView,
  type ExploreMapView,
} from '../lib/exploreTabNavigation'
import { usePublishPageContext } from '../lib/pageContext'
import { useRealtimeReload } from '../lib/realtime'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useTheme } from '../lib/useTheme'
import { SnapshotSectionHint,
  SegmentedControl,
  StatCard,
  StatGrid,
  FreshnessPill,
  Badge,
  Btn,
  Card,
  DetailRows,
  DisclosurePanel,
  type DetailRowItem, } from '../components/ui'
import { GraphSkeleton } from '../components/skeletons/GraphSkeleton'
import { exploreGridLayout, EXPLORE_HEADER_H } from '../components/explore/exploreLayout'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { shouldHideGuideWhenBannerActive, COMMON_HEALTHY_PRIORITIES } from '../lib/pagePostureHelpers'
import { ExploreCanvas } from '../components/explore/ExploreCanvas'
import { ExploreLayerLane } from '../components/explore/ExploreLayerLane'
import { ExploreDiagramPanel } from '../components/explore/ExploreDiagramPanel'
import { ExploreHeatPanel } from '../components/explore/ExploreHeatPanel'
import { CopyRepoDigestButton } from '../components/explore/CopyRepoDigestButton'
import { ExploreSymbolPanel } from '../components/explore/ExploreSymbolPanel'
import { ExploreChatPanel } from '../components/explore/ExploreChatPanel'
import { ExploreTourPanel } from '../components/explore/ExploreTourPanel'
import { ExploreDomainsPanel } from '../components/explore/ExploreDomainsPanel'
import { ExploreKnowledgePanel } from '../components/explore/ExploreKnowledgePanel'
import { ExploreIndexScopePanel } from '../components/explore/ExploreIndexScopePanel'
import { ExploreWorkspaceReadout } from '../components/explore/ExploreWorkspaceReadout'
import { ExploreImpactControl } from '../components/explore/ExploreImpactControl'
import { ExploreUnderstandEmpty } from '../components/explore/ExploreUnderstandEmpty'
import { ExploreSearchBar } from '../components/explore/ExploreSearchBar'
import { LAYER_COLORS, LAYER_LABELS, LAYER_ORDER } from '../components/explore/exploreLayers'
import { ExploreStatusBanner } from '../components/explore/ExploreStatusBanner'
import { layerTileText } from '../lib/exploreCounts'
import { ExploreAtlasGuide } from '../components/explore/ExploreAtlasGuide'
import { PageLoadError } from '../components/PageLoadError'
import { apiFetch } from '../lib/supabase'
import { useToast } from '../lib/toast'
import { describeApiFailure } from '../lib/humanizeApiError'
import {
  ActionPill,
  ActionPillRow,
  ContainedBlock,
  InlineProof,
  SignalChip,
} from '../components/report-detail/ReportSurface'
import { EmptySectionMessage } from '../components/report-detail/ReportClassification'
import {
  EMPTY_EXPLORE_STATS,
  type ExploreStats,
  type ExploreTabId,
} from '../components/explore/ExploreStatsTypes'
import { expandFileGraph, type ExploreEdge, type ExploreLayer, type ExploreNode, type ExplorePayload, type ExploreSearchHit } from '../components/explore/exploreTypes'
import { ExploreOpenFolders } from '../components/explore/ExploreOpenFolders'
import { useMediaQuery } from '../lib/useMediaQuery'
import {
  AUTO_OPEN_TARGET,
  AUTO_OPEN_TARGET_NARROW,
  autoOpenFolders,
  closeFolder,
  foldersToReveal,
  layoutFolderView,
  rollUpGraph,
} from '../components/explore/exploreFolderGraph'
import { githubTreeUrl } from '../components/explore/exploreGithub'
import type { AskSeed, CodebaseCitation, TourStop } from '../components/explore/exploreUnderstandTypes'
import {
  backendLayerDetail,
  backendLayerTooltip,
  embeddingsDetail,
  embeddingsTooltip,
  indexedFilesDetail,
  indexedFilesTooltip,
  uiLayerDetail,
  uiLayerTooltip,
} from '../lib/statTooltips/explore'
import { exploreLinks } from '../lib/statCardLinks'

type DensityMode = 'files' | 'symbols'

const EXPLORE_TAB_META: Record<ExploreTabId, { label: string; description: string }> = {
  overview: {
    label: 'Summary',
    description: 'Posture banner, layer breakdown, and how indexing → map → search fit together.',
  },
  ask: { label: 'Ask', description: 'Chat with your repo — grounded answers with file:line citations.' },
  tour: { label: 'Tour', description: 'Guided onboarding walkthrough ordered by architectural dependencies.' },
  domains: { label: 'Domains', description: 'Business domains, user flows, and the files that implement each step.' },
  knowledge: { label: 'Knowledge', description: 'Wiki and docs knowledge graph — entities merged into Ask answers.' },
  graph: { label: 'Graph', description: 'ReactFlow canvas — nodes coloured by architectural layer.' },
  layers: { label: 'Layers', description: 'Horizontal Sankey lane (UI → Library → Backend → …).' },
  diagram: { label: 'Diagram', description: 'AI architecture diagram of the connected repo, every path checked against GitHub.' },
  heat: { label: 'Heat', description: 'Where the bugs are: folders and files sized by lines, coloured by the open bug reports that point at them.' },
  search: { label: 'Search', description: 'Semantic search via embeddings — plain English queries.' },
  index: { label: 'Index', description: 'Indexer debug — repo, webhook, last error, embedding coverage.' },
}

function resolveExploreTabFromParams(value: string | null): ExploreTabId {
  return resolveExploreTab(value)
}

function buildIndexRows(stats: ExploreStats): DetailRowItem[] {
  return [
    {
      label: 'Repo',
      value: stats.repoUrl ?? '—',
      mono: true,
      tone: stats.repoUrl ? 'info' : 'warn',
      copyable: !!stats.repoUrl,
    },
    {
      label: 'Index enabled',
      value: stats.codebaseIndexEnabled ? 'Yes' : 'No',
      tone: stats.codebaseIndexEnabled ? 'ok' : 'warn',
    },
    {
      label: 'Webhook secret',
      value: stats.hasWebhookSecret ? 'Configured' : 'Missing',
      tone: stats.hasWebhookSecret ? 'ok' : 'warn',
    },
    {
      label: 'Indexed files',
      value: stats.indexedFiles.toLocaleString(),
      mono: true,
      tone: stats.indexedFiles > 0 ? 'ok' : 'warn',
    },
    {
      label: 'Symbols',
      value: stats.symbolCount.toLocaleString(),
      mono: true,
      hint: 'Symbol rows when density = Symbols on Graph tab.',
    },
    {
      label: 'Embedded chunks',
      value: stats.withEmbeddings.toLocaleString(),
      mono: true,
      tone: stats.withEmbeddings > 0 ? 'ok' : 'warn',
      hint: 'Search chunks with vectors (whole files and symbols), so it can exceed Files.',
    },
    {
      label: 'Last indexed',
      value: stats.lastIndexedAt ?? '—',
      mono: true,
    },
    {
      label: 'Last attempt',
      value: stats.lastIndexAttemptAt ?? '—',
      mono: true,
    },
    ...(stats.lastIndexError
      ? [
          {
            label: 'Last error',
            value: stats.lastIndexError,
            tone: 'danger' as const,
            wrap: true,
          },
        ]
      : []),
  ]
}

/** The second tab row (Ask, Tour… under Understand) reads as a sub-level: no frame, indented under the first. */
const INNER_TABS = 'w-full sm:w-auto sm:ml-2 border-transparent! bg-transparent!'

export function ExplorePage() {
  const copy = usePageCopy('/explore')
  const ux = useExploreUx()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const urlProjectId = searchParams.get('project')
  const activeProjectId = useActiveProjectId()
  const projectId = urlProjectId ?? activeProjectId ?? ''

  const tabParam = searchParams.get('tab')
  const activeTab = resolveExploreTabFromParams(tabParam)
  const primaryTab = primaryTabOf(activeTab)
  const activeTabMeta = EXPLORE_TAB_META[activeTab]

  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<ExploreStats>('/v1/admin/explore/stats')
  const stats = { ...EMPTY_EXPLORE_STATS, ...statsData }

  const { resolved: theme } = useTheme()

  const [density, setDensity] = useState<DensityMode>('files')
  const [selectedNode, setSelectedNode] = useState<ExploreNode | null>(null)
  const [highlightIds, setHighlightIds] = useState<Set<string>>(new Set())
  const [activeLayerFilter, setActiveLayerFilter] = useState<ExploreLayer | null>(null)
  const [filenameFilter, setFilenameFilter] = useState('')
  const [searchSeedQuery, setSearchSeedQuery] = useState('')
  const [askSeed, setAskSeed] = useState<AskSeed | null>(null)
  const [tourStopOrder, setTourStopOrder] = useState<number | null>(null)
  const [impactActive, setImpactActive] = useState(false)
  // Saved index scope, reported by the scope panel so the readout above it
  // shows the same thing (null until loaded).
  const [indexScope, setIndexScope] = useState<string[] | null>(null)
  const densityRef = useRef(density)
  densityRef.current = density

  const exploreUrl =
    projectId && stats.hasAnyProject
      ? `/v1/admin/projects/${projectId}/codebase/explore${density === 'symbols' ? '?symbols=1' : ''}`
      : null

  const exploreQuery = usePageData<ExplorePayload>(exploreUrl)
  const payload = exploreQuery.data
  const loading = exploreQuery.loading
  const error = exploreQuery.error

  const reloadAll = useCallback(() => {
    void reloadStats()
    void exploreQuery.reload()
  }, [reloadStats, exploreQuery])

  // A failed sweep otherwise waits for the daily retry.
  const toast = useToast()
  const [retryingIndex, setRetryingIndex] = useState(false)
  const retryIndexing = useCallback(async () => {
    if (!projectId) return
    setRetryingIndex(true)
    const res = await apiFetch(`/v1/admin/projects/${projectId}/codebase/sweep`, { method: 'POST' })
    setRetryingIndex(false)
    if (!res.ok) {
      const t = describeApiFailure(res.error, 'Could not start indexing')
      toast.error(t.title, t.description)
      return
    }
    toast.success('Indexing started', 'Files and errors update here as the sweep runs.')
    void reloadStats()
  }, [projectId, toast, reloadStats])

  useRealtimeReload(
    ['project_codebase_files', 'project_repos', 'project_settings'],
    reloadAll,
    { enabled: !!projectId },
  )

  const setActiveTab = useCallback(
    (tab: ExploreTabId) => {
      setSearchParams((prev) => exploreTabSearchParams(prev, tab))
    },
    [setSearchParams],
  )

  const setPrimaryTab = useCallback(
    (primary: ExplorePrimaryTabId) => {
      setActiveTab(defaultTabForPrimary(primary))
    },
    [setActiveTab],
  )

  // Quick and Beginner modes open a posture tab once. The default tab (graph)
  // has no `?tab`, so re-checking on every render bounced every "show in
  // graph" action straight back to Ask/Summary/Search.
  useQuickstartLandingTab({
    enabled: ux.isQuickstart || ux.isBeginner,
    ready: !statsLoading,
    tabParam,
    activeTab,
    quickTab: ux.isQuickstart ? resolveQuickExploreTab(stats) : resolveBeginnerExploreTab(stats),
    setActiveTab,
  })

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
  const narrow = useMediaQuery('(max-width: 640px)')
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
  const folderView = useMemo(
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
            githubUrl: githubTreeUrl(stats.repoUrl, b.path),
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
  }, [folderView, folderPositions, nodes, positions, selectedNode, highlightIds, theme, stats.repoUrl])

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

  const handleNodeClick = useCallback(
    (_: unknown, node: Node) => {
      if (node.id.startsWith('__hdr_')) return
      if (node.type === 'folder') {
        const next = new Set(openFolders)
        next.add((node.data as { path: string }).path)
        setOpenFolders(next)
        return
      }
      const match = allNodes.find((n) => n.id === node.id) ?? null
      setSelectedNode(match)
      setHighlightIds(new Set())
    },
    [allNodes, openFolders, setOpenFolders],
  )

  const handlePaneClick = useCallback(() => {
    setSelectedNode(null)
  }, [])

  const handleSearchHighlight = useCallback((ids: Set<string>) => {
    setHighlightIds(ids)
    setSelectedNode(null)
  }, [])

  const handleSelectHit = useCallback(
    (hit: ExploreSearchHit) => {
      // A hit is a chunk row; file nodes are keyed by path.
      const match =
        allNodes.find((n) => n.id === hit.id) ??
        allNodes.find((n) => n.metadata.file_path === hit.file_path && n.metadata.symbol_name === hit.symbol_name) ??
        allNodes.find((n) => n.metadata.file_path === hit.file_path) ??
        null
      setSelectedNode(match)
      setHighlightIds(new Set())
      if (match) revealPaths([match.metadata.file_path])
    },
    [allNodes, revealPaths],
  )

  const handleViewInGraph = useCallback(() => {
    setActiveTab('graph')
  }, [setActiveTab])

  const handleFindSimilar = useCallback(
    (query: string) => {
      setSearchSeedQuery(query)
      setActiveTab('search')
      setSelectedNode(null)
    },
    [setActiveTab],
  )

  const handleAskAboutFile = useCallback(
    (filePath: string, symbolName: string | null) => {
      const focus = symbolName ? `symbol ${symbolName} in ` : ''
      setAskSeed({
        question: `What does ${focus}${filePath} do and what depends on it?`,
        fileFocus: { file_path: filePath, symbol_name: symbolName },
      })
      setActiveTab('ask')
    },
    [setActiveTab],
  )

  const handleCitationClick = useCallback(
    (citation: CodebaseCitation) => {
      const match =
        allNodes.find(
          (n) =>
            n.metadata.file_path === citation.file_path &&
            (citation.symbol_name == null || n.metadata.symbol_name === citation.symbol_name),
        ) ??
        allNodes.find((n) => n.metadata.file_path === citation.file_path) ??
        null
      setSelectedNode(match)
      setHighlightIds(match ? new Set([match.id]) : new Set())
      if (match) revealPaths([match.metadata.file_path])
      setActiveTab('graph')
    },
    [allNodes, setActiveTab, revealPaths],
  )

  const handleTourStop = useCallback(
    (stop: TourStop) => {
      setTourStopOrder(stop.order)
      // Stops cached before file nodes were keyed by path still name row ids.
      const paths = new Set(stop.file_paths)
      const ids = new Set(stop.node_ids)
      for (const n of allNodes) if (paths.has(n.metadata.file_path)) ids.add(n.id)
      setHighlightIds(ids)
      setSelectedNode(null)
      revealPaths([...paths])
      setActiveTab('graph')
    },
    [allNodes, setActiveTab, revealPaths],
  )

  const handleDomainFileClick = useCallback(
    (filePath: string) => {
      const match = allNodes.find((n) => n.metadata.file_path === filePath) ?? null
      setSelectedNode(match)
      setHighlightIds(match ? new Set([match.id]) : new Set())
      if (match) revealPaths([filePath])
      setActiveTab('graph')
    },
    [allNodes, setActiveTab, revealPaths],
  )

  const handleImpact = useCallback((nodeIds: Set<string>) => {
    setHighlightIds(nodeIds)
    setImpactActive(nodeIds.size > 0)
    setSelectedNode(null)
  }, [])

  const clearImpact = useCallback(() => {
    setHighlightIds(new Set())
    setImpactActive(false)
  }, [])

  const toggleLayerFilter = useCallback((layer: ExploreLayer) => {
    setActiveLayerFilter((prev) => (prev === layer ? null : layer))
    setSelectedNode(null)
    setHighlightIds(new Set())
  }, [])

  const primaryTabOptions = useMemo(
    () =>
      // Index stays out of the switcher until it is the open section ("Open Index tab",
      // ?tab=index); hiding it then left the panel with no section selected (live e2e 2026-12-05).
      EXPLORE_PRIMARY_TABS.filter((t) => !(ux.hideIndexTab && t.id === 'index' && primaryTab !== 'index')).map((t) => ({
        id: t.id,
        label: copy?.tabLabels?.[t.id] ?? t.label,
        // No count badges: the file and chunk counts were on the banner, the tabs and the
        // tiles at once (fresh-eyes 2026-11-18). The tiles and the banner carry them.
      })),
    [copy?.tabLabels, ux.hideIndexTab, primaryTab],
  )

  const understandViewOptions = useMemo(
    () =>
      EXPLORE_UNDERSTAND_VIEWS.map((v) => ({
        id: v.id,
        label: copy?.tabLabels?.[v.id] ?? v.label,
      })),
    [copy?.tabLabels],
  )

  const mapViewOptions = useMemo(
    () =>
      EXPLORE_MAP_VIEWS.map((v) => ({
        id: v.id,
        label: copy?.tabLabels?.[v.id] ?? v.label,
      })),
    [copy?.tabLabels],
  )

  const isWorkbenchTab =
    activeTab === 'ask' ||
    activeTab === 'tour' ||
    activeTab === 'domains' ||
    activeTab === 'knowledge' ||
    activeTab === 'graph' ||
    activeTab === 'layers' ||
    activeTab === 'diagram' ||
    activeTab === 'heat' ||
    activeTab === 'search'

  const uiTile = layerTileText(stats.layers?.ui, stats.indexedFiles, uiLayerDetail())
  const backendTile = layerTileText(stats.layers?.backend, stats.indexedFiles, backendLayerDetail())

  usePublishPageContext({
    route: '/explore',
    title: 'Code map',
    summary: `${activeTabMeta.label} · ${stats.indexedFiles} files · ${stats.withEmbeddings} embedded`,
    filters: { tab: activeTab, density },
    criticalCount: stats.topPriority === 'error' ? 1 : 0,
    questions: [
      'How does auth work in this repo?',
      'Which files would break if I changed the API layer?',
      'Walk me through the main user flows.',
    ],
    actions: [
      { id: 'explore-refresh', label: 'Refresh atlas', hint: 'Re-fetch stats + graph', run: reloadAll },
      { id: 'explore-ask', label: 'Ask about codebase', hint: 'Open Ask tab', run: () => setActiveTab('ask') },
      { id: 'explore-tour', label: 'Start codebase tour', hint: 'Guided walkthrough', run: () => setActiveTab('tour') },
      { id: 'explore-connect', label: 'Install / update SDK', hint: 'Connect & Update hub', run: () => navigate('/connect') },
    ],
  })

  if (statsLoading && !statsData) {
    return (
      <div className="space-y-4 animate-pulse" aria-hidden role="status" aria-label="Loading explore">
        <div className="h-8 w-48 rounded bg-surface-raised" />
        <div className="h-16 rounded bg-surface-raised/60" />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 rounded bg-surface-raised" />
          ))}
        </div>
      </div>
    )
  }

  if (statsError) {
    return (
      <PageLoadError
        error={statsError}
        onRetry={reloadStats}
        resource="the codebase atlas"
        endpoint="/v1/admin/explore/stats"
      />
    )
  }

  if (!projectId) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-explore">
        <PageHeaderBar title={copy?.title ?? 'Code map'} />
        <PagePosture
          slots={[
            {
              priority: POSTURE_PRIORITY.status,
              children: <ExploreStatusBanner stats={stats} onTab={setActiveTab} />,
            },
            {
              priority: POSTURE_PRIORITY.guide,
              show: !shouldHideGuideWhenBannerActive(
                true,
                COMMON_HEALTHY_PRIORITIES,
                stats.topPriority,
              ),
              children: <ExploreAtlasGuide topPriority={stats.topPriority} stats={stats} />,
            },
          ]}
        />
        <EmptySectionMessage
          text="No project selected"
          hint="Select a project from the top bar to explore its codebase."
        />
      </div>
    )
  }

  const accessDenied =
    (error && error.includes('FORBIDDEN')) ||
    (statsError && statsError.includes('FORBIDDEN'))

  if (accessDenied) {
    return (
      <div className="space-y-4">
        <PageHeaderBar
          title={copy?.title ?? 'Code map'}
          projectScope={stats.projectName ?? undefined}
        />
        <ExploreUnderstandEmpty
          error={{
            code: 'FORBIDDEN',
            message: 'You do not have access to this project’s codebase index.',
          }}
        />
      </div>
    )
  }

  const indexOffOrEmpty = stats.topPriority === 'empty' || stats.topPriority === 'not_enabled'
  const notIndexed =
    indexOffOrEmpty ||
    (!loading && !error && allNodes.length === 0 && stats.indexedFiles === 0)

  const layerEntries = payload
    ? LAYER_ORDER.filter((l) => (payload.layers[l] ?? 0) > 0).map(
        (l) => [l, payload.layers[l]] as [ExploreLayer, number],
      )
    : LAYER_ORDER.filter((l) => (stats.layers?.[l] ?? 0) > 0).map(
        (l) => [l, stats.layers?.[l] ?? 0] as [ExploreLayer, number],
      )

  /** Something on the map is narrowed: a layer, a filename or diff impact. */
  const mapFiltering = Boolean(activeLayerFilter || filenameFilter || impactActive)
  const layerFilterRow =
    layerEntries.length > 0 && !loading && (
      <div className="flex items-center gap-2 flex-wrap">
        <SignalChip tone="neutral" className="uppercase tracking-wider shrink-0">
          Filter
        </SignalChip>
        {layerEntries.map(([layer, count]) => {
          const active = activeLayerFilter === layer
          return (
            <Btn
              key={layer}
              variant="ghost"
              size="sm"
              onClick={() => toggleLayerFilter(layer)}
              className={[
                'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs transition-[transform,opacity]',
                active ? 'font-semibold shadow-sm' : 'hover:border-current',
              ].join(' ')}
              style={{
                backgroundColor: active ? `${LAYER_COLORS[layer]}22` : `${LAYER_COLORS[layer]}0d`,
                borderColor: active ? LAYER_COLORS[layer] : `${LAYER_COLORS[layer]}35`,
                color: LAYER_COLORS[layer],
              }}
              aria-pressed={active}
            >
              <span className="font-mono">{count}</span>
              <span>{LAYER_LABELS[layer]}</span>
            </Btn>
          )
        })}
        {activeLayerFilter && (
          <ActionPill tone="neutral" onClick={() => setActiveLayerFilter(null)} className="rounded-full">
            Clear filter
          </ActionPill>
        )}
        <div className="relative ml-auto">
          <input
            type="text"
            value={filenameFilter}
            onChange={(e) => setFilenameFilter(e.target.value)}
            placeholder="Filter by filename…"
            className="text-2xs pl-3 pr-6 py-1 rounded-full border border-edge-subtle bg-surface-raised text-fg placeholder:text-fg-faint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40 focus-visible:border-brand/40 w-44"
            aria-label="Filter files by name"
          />
          {filenameFilter && (
            <Btn
              variant="ghost"
              size="sm"
              onClick={() => setFilenameFilter('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 border-0 bg-transparent shadow-none hover:bg-transparent px-0 py-0 min-h-0 text-fg-faint hover:text-fg"
              aria-label="Clear filename filter"
            >
              ×
            </Btn>
          )}
        </div>
      </div>
    )

  // Files / Symbols sits in the Map views row above (round 3: three stacked tab bars); with
  // the tabs hidden it stays here.
  const mapViewToggles =
    ux.hideTabs || loading || exploreQuery.isValidating ? (
      <div className="flex items-center gap-2">
        {ux.hideTabs && (
          <SegmentedControl
            size="sm"
            ariaLabel="Show files or symbols"
            value={density}
            onChange={(v) => setDensity(v as DensityMode)}
            options={[
              { id: 'files', label: 'Files' },
              { id: 'symbols', label: 'Symbols' },
            ]}
          />
        )}
        {(loading || exploreQuery.isValidating) && (
          <SignalChip tone="info" className="animate-pulse font-normal">
            Loading…
          </SignalChip>
        )}
      </div>
    ) : null
  const mapReadout = (
    <InlineProof className="min-w-0 !shrink truncate tabular-nums border-0 bg-transparent px-0 py-0">
      {nodes.length}/{allNodes.length} nodes · {edges.length}/{allEdges.length} edges
      {activeTab === 'graph' && folderView ? ` · ${folderView.boxes.length} boxes` : ''}
    </InlineProof>
  )
  const openFoldersRow = activeTab === 'graph' && folderView && (
    <ExploreOpenFolders
      open={folderView.open}
      onClose={(dir) => setOpenFolders(closeFolder(openFolders, dir))}
      onReset={() => setOpenOverride(null)}
    />
  )
  const impactControl = projectId && stats.codebaseIndexEnabled && (
    <ExploreImpactControl
      projectId={projectId}
      active={impactActive}
      onImpact={(ids) => handleImpact(ids)}
      onClear={clearImpact}
    />
  )

  const mapControls =
    activeTab === 'graph' || activeTab === 'layers' ? (
      narrow ? (
        // Phones: one row. The readout, open folders, two rows of layer chips, the filename box and
        // Diff impact pushed the canvas below the fold at 390 px (before-shots 2026-12-02). The row
        // opens by itself while something narrows the map, so a filter is never hidden.
        <div className="space-y-2" data-testid="explore-map-controls-compact">
          {mapViewToggles}
          <DisclosurePanel
            title="Filters"
            defaultOpen={mapFiltering}
            trailing={
              <>
                {mapReadout}
                {mapFiltering && <SignalChip tone="brand">on</SignalChip>}
              </>
            }
          >
            <div className="space-y-2">
              {openFoldersRow}
              {layerFilterRow}
              {impactControl}
            </div>
          </DisclosurePanel>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            {mapViewToggles ?? <span />}
            {mapReadout}
          </div>
          {openFoldersRow}
          {layerFilterRow}
          {impactControl && (
            <DisclosurePanel
              title="Diff impact"
              defaultOpen={impactActive}
              trailing={impactActive ? <SignalChip tone="brand">on</SignalChip> : undefined}
            >
              {impactControl}
            </DisclosurePanel>
          )}
        </div>
      )
    ) : null

  // The diagram reads GitHub directly, so it works before (or without) codebase indexing.
  const mapContent = activeTab === 'diagram' ? (
    projectId ? (
      <ExploreDiagramPanel projectId={projectId} />
    ) : (
      <EmptySectionMessage text="Pick a project first" hint="The diagram is drawn from the project's connected GitHub repo." />
    )
  ) : activeTab === 'heat' ? (
    projectId ? (
      <ExploreHeatPanel projectId={projectId} repoUrl={stats.repoUrl} />
    ) : (
      <EmptySectionMessage text="Pick a project first" hint="The heat map covers the project's indexed files." />
    )
  ) : loading ? (
    <GraphSkeleton />
  ) : error ? (
    <PageLoadError error={error} onRetry={reloadAll} resource="the code map" endpoint={exploreUrl} />
  ) : notIndexed ? (
    <div className="space-y-3">
      <EmptySectionMessage
        text="Codebase not indexed yet"
        hint="Enable codebase indexing in Settings → Codebase Indexing or run mushi index in your project directory."
      />
      <ActionPillRow className="justify-center">
        <ActionPill tone="brand" onClick={() => setActiveTab('index')}>
          Open Index tab
        </ActionPill>
        <ActionPill to="/connect">Connect &amp; index</ActionPill>
        <ActionPill to="/settings">Settings</ActionPill>
      </ActionPillRow>
    </div>
  ) : activeTab === 'graph' ? (
    <div className="space-y-3">
      <ExploreCanvas
        flowNodes={[...layerHeaderNodes, ...flowNodes]}
        flowEdges={flowEdges}
        nodeCount={nodes.length}
        edgeCount={edges.length}
        onNodeClick={handleNodeClick}
        onPaneClick={handlePaneClick}
        layerCounts={payload?.layers}
        boxCount={folderView?.boxes.length}
        layoutKey={folderView ? `${folderView.boxes.length}:${folderView.open.join('|')}` : undefined}
      />
      {selectedNode && (
        <ExploreSymbolPanel
          node={selectedNode}
          projectId={projectId}
          onClear={() => setSelectedNode(null)}
          onViewInGraph={handleViewInGraph}
          onFindSimilar={handleFindSimilar}
          onAskAboutFile={handleAskAboutFile}
          repoUrl={stats.repoUrl}
        />
      )}
    </div>
  ) : activeTab === 'layers' ? (
    <div className="space-y-3">
      <ExploreLayerLane
        nodes={nodes}
        edges={edges}
        selectedId={selectedNode?.id ?? null}
        highlightIds={highlightIds}
        onSelect={(n) => {
          setSelectedNode(n)
          setHighlightIds(new Set())
        }}
        onClear={() => setSelectedNode(null)}
      />
      {selectedNode && (
        <ExploreSymbolPanel
          node={selectedNode}
          projectId={projectId}
          onClear={() => setSelectedNode(null)}
          onViewInGraph={handleViewInGraph}
          onFindSimilar={handleFindSimilar}
          onAskAboutFile={handleAskAboutFile}
          repoUrl={stats.repoUrl}
        />
      )}
    </div>
  ) : null

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0" data-testid="mushi-page-explore">
      <PageHeaderBar
        title={copy?.title ?? 'Code map'}
        projectScope={stats.projectName ?? undefined}

        helpTitle={copy?.help?.title ?? 'About Code map'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'Visual map of indexed source files grouped by architectural layer.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'See which layer a bug report file lives in',
            'Trace import dependencies between files',
            'Search "where is login?" and jump to the right symbol',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'Overview for posture. Graph/Layers for the map. Search for plain-English lookup. Index tab when debugging sweeper errors.'
        }
      >
        {!ux.hideOverviewChrome && (
          <FreshnessPill
            at={statsFetchedAt ?? exploreQuery.lastFetchedAt}
            isValidating={statsValidating || exploreQuery.isValidating}
          />
        )}
        {projectId && <CopyRepoDigestButton projectId={projectId} fill />}
      </PageHeaderBar>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            children: (
              <ExploreStatusBanner
                stats={stats}
                onTab={setActiveTab}
                onRefresh={reloadAll}
                refreshing={statsValidating || loading}
                plainBanner={ux.plainBanner}
                hideCounts={activeTab === 'overview' && !ux.hideExploreSnapshot}
                // Phones on a map view: one line, so the canvas starts higher.
                compact={narrow && isMapView(activeTab)}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.guide,
            show: !shouldHideGuideWhenBannerActive(
              true,
              COMMON_HEALTHY_PRIORITIES,
              stats.topPriority,
            ),
            children: <ExploreAtlasGuide topPriority={stats.topPriority} stats={stats} />,
          },
        ]}
      />

      {!ux.hideTabs && (
        <div className="space-y-2 min-w-0">
          <SegmentedControl<ExplorePrimaryTabId> appearance="tabs"
            size="sm"
            scrollable
            ariaLabel="Explore sections"
            value={primaryTab}
            options={primaryTabOptions}
            onChange={setPrimaryTab}
            className="w-full sm:w-auto"
          />
          {primaryTab === 'understand' && isUnderstandView(activeTab) && (
            <SegmentedControl<ExploreUnderstandView>
              size="sm"
              scrollable
              ariaLabel="Understand views"
              value={activeTab}
              options={understandViewOptions}
              onChange={setActiveTab}
              className={INNER_TABS}
            />
          )}
          {primaryTab === 'map' && isMapView(activeTab) && (
            // Views and Files / Symbols on one row: two levels of control, not three bars (round 3).
            <div className="flex flex-wrap items-center gap-2" data-testid="explore-map-controls">
              <SegmentedControl<ExploreMapView>
                size="sm"
                scrollable
                ariaLabel="Map views"
                value={activeTab}
                options={mapViewOptions}
                onChange={setActiveTab}
                className={INNER_TABS}
              />
              {(activeTab === 'graph' || activeTab === 'layers') && (
                <SegmentedControl
                  size="sm"
                  ariaLabel="Show files or symbols"
                  value={density}
                  onChange={(v) => setDensity(v as DensityMode)}
                  options={[
                    { id: 'files', label: 'Files' },
                    { id: 'symbols', label: 'Symbols' },
                  ]}
                />
              )}
            </div>
          )}
        </div>
      )}

      {/* Indexing off or empty: the banner above names the one next step. Four tiles of
          "0 / Not checked / Not checked / 0" under it said nothing more (audit 2026-11-21). */}
      {!ux.hideExploreSnapshot && activeTab === 'overview' && !indexOffOrEmpty && (
      // One level of box: the four tiles under a plain heading, not tiles in a card; no second time
      // beside the status's "indexed 14 hours ago" (round 3).
      <section aria-label="Code map at a glance" data-testid="explore-snapshot">
        <h2 className="mb-1.5 text-xs font-semibold text-fg">{copy?.sections?.snapshot ?? 'At a glance'}</h2>
        {!isWorkbenchTab && <SnapshotSectionHint text={activeTabMeta.description} />}
        <StatGrid minCol={isWorkbenchTab ? '8.5rem' : '10.5rem'}>
          <StatCard
            label={copy?.statLabels?.files ?? 'Files'}
            value={stats.indexedFiles}
            accent={stats.indexedFiles > 0 ? 'text-fg' : undefined}
            tooltip={indexedFilesTooltip(stats)}
            detail={indexedFilesDetail(stats)}
            to={exploreLinks.files}
          />
          {/* A layer of 0 says whether the index was read (none found) or not built (not checked). */}
          <StatCard
            label={copy?.statLabels?.uiLayer ?? 'UI layer'}
            value={uiTile.value}
            accent={uiTile.hasCount ? 'text-fg' : 'text-fg-muted'}
            tooltip={uiLayerTooltip(stats)}
            detail={uiTile.detail}
            to={exploreLinks.uiLayer}
          />
          <StatCard
            label={copy?.statLabels?.backend ?? 'Backend'}
            value={backendTile.value}
            accent={backendTile.hasCount ? 'text-fg' : 'text-fg-muted'}
            tooltip={backendLayerTooltip(stats)}
            detail={backendTile.detail}
            to={exploreLinks.backend}
          />
          <StatCard
            label={copy?.statLabels?.embedded ?? 'Embedded'}
            value={stats.withEmbeddings}
            accent={stats.withEmbeddings > 0 ? 'text-ok' : 'text-warn'}
            tooltip={embeddingsTooltip(stats)}
            detail={embeddingsDetail()}
            to={exploreLinks.embedded}
          />
        </StatGrid>
      </section>
      )}

      {activeTab === 'overview' && (
        <>
          {!ux.hideOverviewChrome && (
          <>
          {stats.topPriority === 'ready' && stats.indexedFiles > 0 && (
            <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-fg">New teammate?</p>
                <p className="text-xs text-fg-muted mt-0.5">
                  Start the guided tour or ask plain-English questions about the repo.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Btn size="sm" variant="primary" onClick={() => setActiveTab('tour')}>
                  Start tour
                </Btn>
                <Btn size="sm" variant="ghost" onClick={() => setActiveTab('ask')}>
                  Ask a question
                </Btn>
              </div>
            </Card>
          )}

          {stats.topLanguages?.length > 0 && (
            <Card className="p-4">
              <p className="text-2xs font-semibold text-fg-secondary mb-2">Top languages</p>
              <div className="flex flex-wrap gap-2">
                {stats.topLanguages.map((lang) => (
                  <Badge key={lang}>
                    {lang}
                  </Badge>
                ))}
              </div>
            </Card>
          )}
          </>
          )}
        </>
      )}

      {/* Every Map view: Diagram sat outside this gate from 2026-10-03 and drew nothing. */}
      {isMapView(activeTab) && (
        <>
          {mapControls}
          {mapContent}
        </>
      )}

      {activeTab === 'ask' && (
        <ExploreChatPanel
          projectId={projectId}
          seed={askSeed}
          onSeedConsumed={() => setAskSeed(null)}
          onCitationClick={handleCitationClick}
        />
      )}

      {activeTab === 'tour' && (
        <ExploreTourPanel
          projectId={projectId}
          activeStopOrder={tourStopOrder}
          onSelectStop={handleTourStop}
          onStartTour={() => setActiveTab('graph')}
        />
      )}

      {activeTab === 'domains' && (
        <ExploreDomainsPanel projectId={projectId} onFileClick={handleDomainFileClick} />
      )}

      {activeTab === 'knowledge' && <ExploreKnowledgePanel projectId={projectId} />}

      {activeTab === 'search' && (
        // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
        <div className={selectedNode ? 'grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(16rem,22rem)] 2xl:grid-cols-[minmax(0,1fr)_24rem] items-start' : 'min-w-0'}>
          {stats.withEmbeddings === 0 && !loading && (
            <ContainedBlock tone="warn" className="mb-2">
              <p className="text-2xs text-warn">
                No embeddings yet — semantic search needs indexed files with vectors. Check Index tab.
              </p>
            </ContainedBlock>
          )}
          <ExploreSearchBar
            projectId={projectId}
            onHighlight={handleSearchHighlight}
            onSelectHit={handleSelectHit}
            seedQuery={searchSeedQuery}
            onSeedConsumed={() => setSearchSeedQuery('')}
          />
          {selectedNode && (
            <div className="sticky top-4">
              <ExploreSymbolPanel
                node={selectedNode}
                projectId={projectId}
                onClear={() => setSelectedNode(null)}
                onViewInGraph={handleViewInGraph}
                onFindSimilar={handleFindSimilar}
                onAskAboutFile={handleAskAboutFile}
                repoUrl={stats.repoUrl}
              />
            </div>
          )}
        </div>
      )}

      {activeTab === 'index' && (
        <div className="space-y-4">
          <ExploreWorkspaceReadout projectId={projectId} scopePaths={indexScope} />
          <ExploreIndexScopePanel projectId={projectId} onScopeChange={setIndexScope} />
          <Card className="p-4 space-y-3">
            <p className="text-sm font-medium text-fg">Indexer debug</p>
            <ContainedBlock tone="muted">
              <p className="text-2xs text-fg-muted">
                Live state from <code className="font-mono">project_repos</code> and{' '}
                <code className="font-mono">project_codebase_files</code>. Use this when the banner
                shows ERROR or INDEXING.
              </p>
            </ContainedBlock>
            <DetailRows items={buildIndexRows(stats)} />
          </Card>
          <div className="flex flex-wrap gap-2">
            {stats.lastIndexError && (
              <Btn size="sm" onClick={() => void retryIndexing()} loading={retryingIndex}>
                Retry indexing now
              </Btn>
            )}
            <Btn to="/settings" size="sm" variant={stats.lastIndexError ? 'ghost' : undefined}>
              Open indexing settings
            </Btn>
            <Btn size="sm" variant="ghost" onClick={reloadAll} loading={statsValidating}>
              Re-fetch stats
            </Btn>
            {stats.indexedFiles > 0 && (
              <Btn size="sm" variant="ghost" onClick={() => setActiveTab('graph')}>
                Open Graph
              </Btn>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
