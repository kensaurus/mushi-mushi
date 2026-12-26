/**
 * Codebase Atlas — /explore
 *
 * Tabs: Overview | Graph | Layers | Search | Index
 * Graph/Layers/Search reuse the ReactFlow canvas, Sankey lane, and semantic search.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useMemo, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { Node } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { usePageData } from '../lib/usePageData'
import { usePageCopy } from '../lib/copy'
import { useLandingTab } from '../lib/useLandingTab'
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
  resolveExploreLandingTab,
  type ExplorePrimaryTabId,
  type ExploreUnderstandView,
  type ExploreMapView,
  exploreAnswersOff,
} from '../lib/exploreTabNavigation'
import { usePublishPageContext } from '../lib/pageContext'
import { useRealtimeReload } from '../lib/realtime'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useTheme } from '../lib/useTheme'
import { useEntitlements } from '../lib/useEntitlements'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { SegmentedControl, PanelGroup } from '../components/ui'
import { GraphSkeleton } from '../components/skeletons/GraphSkeleton'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PhoneLead } from '../components/phone/PhoneBar'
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
import { ExploreAnswersNeed } from '../components/explore/ExploreAnswersNeed'
import { ExploreUnderstandEmpty } from '../components/explore/ExploreUnderstandEmpty'
import { ExploreSearchBar } from '../components/explore/ExploreSearchBar'
import { LAYER_ORDER } from '../components/explore/exploreLayers'
import { ExploreStatusBanner, partialCoverageLine } from '../components/explore/ExploreStatusBanner'
import { codeFilesCount } from '../lib/exploreCounts'
import { ExploreAtlasGuide } from '../components/explore/ExploreAtlasGuide'
import { PageLoadError } from '../components/PageLoadError'
import { apiFetch } from '../lib/supabase'
import { useToast } from '../lib/toast'
import { describeApiFailure } from '../lib/humanizeApiError'
import { ActionPill, ActionPillRow, ContainedBlock } from '../components/report-detail/ReportSurface'
import { EmptySectionMessage } from '../components/report-detail/ReportClassification'
import { EMPTY_EXPLORE_STATS, type ExploreStats, type ExploreTabId } from '../components/explore/ExploreStatsTypes'
import type { ExploreLayer, ExploreNode, ExplorePayload, ExploreSearchHit } from '../components/explore/exploreTypes'
import { Btn, PageEmpty } from '../components/ui'
import { useMediaQuery } from '../lib/useMediaQuery'
import { closeFolder } from '../components/explore/exploreFolderGraph'
import type { AskSeed, CodebaseCitation, TourStop } from '../components/explore/exploreUnderstandTypes'
import { useExploreGraph, type DensityMode } from '../components/explore/useExploreGraph'
import { ExploreMapControls } from '../components/explore/ExploreMapControls'
import { ExploreGlance } from '../components/explore/ExploreGlance'
import { ExploreIndexTab } from '../components/explore/ExploreIndexTab'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'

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
  heat: { label: 'Bugs', description: 'Where the bugs are: folders and files sized by lines, coloured by the open bug reports that point at them.' },
  search: { label: 'Search', description: 'Semantic search via embeddings — plain English queries.' },
  index: { label: 'Index', description: 'Indexer debug — repo, webhook, last error, embedding coverage.' },
}

function resolveExploreTabFromParams(value: string | null): ExploreTabId {
  return resolveExploreTab(value)
}

/** The second tab row (Ask, Tour… under Understand) reads as a sub-level: no frame, indented under the first. */
/** The views that answer from the index of a connected repo, as the start of the sentence that says so. */
const ANSWER_TABS: Partial<Record<ExploreTabId, string>> = { ask: 'Ask needs', tour: 'The tour needs', domains: 'Domains need' }
const INNER_TABS = 'w-full sm:w-auto sm:ml-2 border-transparent! bg-transparent!'

export function ExplorePage() {
  const copy = usePageCopy('/explore')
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
    isValidating: statsValidating,
  } = usePageData<ExploreStats>('/v1/admin/explore/stats')
  const stats = { ...EMPTY_EXPLORE_STATS, ...statsData }
  const answersOff = exploreAnswersOff(stats)

  const { resolved: theme } = useTheme()
  const narrow = useMediaQuery('(max-width: 640px)')
  // A viewer reads what is stored. While the role is unknown, the page stays as for a member.
  const { canEditProject: mayChange, loading: roleLoading } = useEntitlements()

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
      setActiveTab(defaultTabForPrimary(primary, mayChange))
    },
    [setActiveTab, mayChange],
  )

  // A visit with no `?tab` opens the posture tab once. The default tab (graph)
  // has no `?tab`, so re-checking on every render bounced every "show in
  // graph" action straight back to Ask/Summary/Search.
  useLandingTab({
    ready: !statsLoading && !roleLoading,
    tabParam,
    activeTab,
    landingTab: resolveExploreLandingTab(stats),
    setActiveTab,
  })

  const {
    allNodes, allEdges, nodes, edges, folderView, openFolders, setOpenFolders, resetFolders, revealPaths, canvasNodes, flowEdges,
  } = useExploreGraph({
    payload, density, narrow, theme, repoUrl: stats.repoUrl, selectedNode, highlightIds, activeLayerFilter, filenameFilter,
  })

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
      EXPLORE_PRIMARY_TABS.filter((t) => !(t.id === 'index' && primaryTab !== 'index')).map((t) => ({
        id: t.id,
        label: copy?.tabLabels?.[t.id] ?? t.label,
        // No count badges: the file and chunk counts were on the banner, the tabs and the
        // tiles at once (fresh-eyes 2026-11-18). The tiles and the banner carry them.
      })),
    [copy?.tabLabels, primaryTab],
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

  usePublishPageContext({
    route: '/explore',
    title: 'Code map',
    summary: `${activeTabMeta.label} · ${codeFilesCount(stats).value} files · ${stats.withEmbeddings} embedded`,
    filters: { tab: activeTab, density },
    criticalCount: stats.topPriority === 'error' ? 1 : 0,
    questions: [
      'How does auth work in this repo?',
      'Which files would break if I changed the API layer?',
      'Walk me through the main user flows.',
    ],
    actions: [
      { id: 'explore-refresh', label: 'Refresh atlas', hint: 'Re-fetch stats + graph', run: reloadAll },
      ...(mayChange && !answersOff ? [{ id: 'explore-ask', label: 'Ask about codebase', hint: 'Open Ask tab', run: () => setActiveTab('ask') }] : []),
      ...(answersOff ? [] : [{ id: 'explore-tour', label: 'Start codebase tour', hint: 'Guided walkthrough', run: () => setActiveTab('tour') }]),
      ...(mayChange ? [{ id: 'explore-connect', label: 'Install / update SDK', hint: 'Connect page', run: () => navigate('/connect') }] : []),
    ],
  })

  if (statsLoading && !statsData) {
    return <PanelSkeleton label="Loading the code map" inCard={false} />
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
        <NoAppState purpose="map its code" />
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
  // Nothing stored: the views that read the index have one step in common. Diagram and Knowledge read GitHub.
  const buildFirst = indexOffOrEmpty && !['index', 'diagram', 'knowledge'].includes(activeTab)
  const quiet = stats.topPriority === 'ready' && !stats.indexNote && !partialCoverageLine(stats.topPriorityLabel) && activeTab !== 'overview'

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

  const symbolPanel = selectedNode && (
    <ExploreSymbolPanel
      node={selectedNode}
      mayChange={mayChange}
      answersOff={answersOff}
      projectId={projectId}
      onClear={() => setSelectedNode(null)}
      onViewInGraph={handleViewInGraph}
      onFindSimilar={handleFindSimilar}
      onAskAboutFile={handleAskAboutFile}
      repoUrl={stats.repoUrl}
    />
  )

  // The diagram reads GitHub directly, so it works before (or without) codebase indexing.
  const mapContent = activeTab === 'diagram' ? (
    projectId ? (
      <ExploreDiagramPanel projectId={projectId} />
    ) : (
      <NoAppState purpose="draw its diagram from its GitHub repo" />
    )
  ) : activeTab === 'heat' ? (
    projectId ? (
      <ExploreHeatPanel projectId={projectId} repoUrl={stats.repoUrl} />
    ) : (
      <NoAppState purpose="see the heat map of its code" />
    )
  ) : loading ? (
    <GraphSkeleton />
  ) : error ? (
    <PageLoadError error={error} onRetry={reloadAll} resource="the code map" endpoint={exploreUrl} />
  ) : notIndexed ? (
    <div className="space-y-3">
      <EmptySectionMessage
        text="Codebase not indexed yet"
        hint={mayChange ? 'Turn on Codebase indexing on Integrations, or run mushi index in your project directory.' : undefined}
      />
      <ActionPillRow className="justify-center">
        <ActionPill tone="brand" onClick={() => setActiveTab('index')}>
          Open Index tab
        </ActionPill>
        {mayChange && <ActionPill to="/connect">Connect &amp; index</ActionPill>}
        {mayChange && <ActionPill to="/settings">Settings</ActionPill>}
      </ActionPillRow>
    </div>
  ) : activeTab === 'graph' ? (
    <div className="space-y-3">
      <ExploreCanvas
        flowNodes={canvasNodes}
        flowEdges={flowEdges}
        nodeCount={nodes.length}
        edgeCount={edges.length}
        onNodeClick={handleNodeClick}
        onPaneClick={handlePaneClick}
        layerCounts={payload?.layers}
        boxCount={folderView?.boxes.length}
        layoutKey={folderView ? `${folderView.boxes.length}:${folderView.open.join('|')}` : undefined}
      />
      {symbolPanel}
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
      {symbolPanel}
    </div>
  ) : null

  return (
    <div className="min-w-0 max-sm:flex max-sm:flex-col max-sm:gap-2 sm:space-y-4" data-testid="mushi-page-explore">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={
          <SegmentedControl<ExplorePrimaryTabId> appearance="tabs" size="sm" scrollable ariaLabel="Explore sections" value={primaryTab} options={primaryTabOptions} onChange={setPrimaryTab} />
        }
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

        <PhoneLead>
        {projectId && <CopyRepoDigestButton projectId={projectId} fill />}
        </PhoneLead>
      </PageHeaderBar>
      </div>

      <ReadOnlyLine />
      <PanelGroup>
      {/* A map that is up to date says nothing over the content; Summary has when it was read. */}
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            show: !quiet && !buildFirst,
            children: (
              <ExploreStatusBanner
                stats={stats}
                mayChange={mayChange}
                onTab={setActiveTab}
                onRefresh={reloadAll}
                refreshing={statsValidating || loading}
                plainBanner={true}
                hideCounts={activeTab === 'overview'}
                // Phones on a map view: one line, so the canvas starts higher.
                compact={narrow && isMapView(activeTab)}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.guide,
            show: !quiet && !buildFirst && !shouldHideGuideWhenBannerActive(
              true,
              COMMON_HEALTHY_PRIORITIES,
              stats.topPriority,
            ),
            children: <ExploreAtlasGuide topPriority={stats.topPriority} stats={stats} mayChange={mayChange} />,
          },
        ]}
      />

      {(primaryTab === 'understand' && isUnderstandView(activeTab)) || (primaryTab === 'map' && isMapView(activeTab)) ? (
      <div className="space-y-2 min-w-0">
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
      ) : null}

      {/* Indexing off or empty: the banner above names the one next step. Four tiles of
          "0 / Not checked / Not checked / 0" under it said nothing more (audit 2026-11-21). */}
      {activeTab === 'overview' && !indexOffOrEmpty && (
        <ExploreGlance stats={stats} hint={activeTabMeta.description} />
      )}

      {buildFirst && (
        <PageEmpty
          title="Your code has not been read yet"
          sentence={mayChange ? 'Turn on the code index once, and this page shows which folders have the most open bugs.' : 'The folders with the most open bugs show here once it has.'}
          action={mayChange ? <Btn kind="open" variant="primary" onClick={() => setActiveTab('index')}>Set up the code index</Btn> : undefined}
          data-testid="explore-build-first"
        />
      )}

      {/* Every Map view: Diagram sat outside this gate from 2026-10-03 and drew nothing. */}
      {!buildFirst && isMapView(activeTab) && (
        <>
          {(activeTab === 'graph' || activeTab === 'layers') && (
            <ExploreMapControls
              view={activeTab}
              narrow={narrow}
              projectId={projectId}
              hasCode={stats.codebaseIndexEnabled || stats.indexedFiles > 0}
              connected={Boolean(stats.repoUrl)}
              loading={loading}
              isValidating={exploreQuery.isValidating}
              density={density}
              shown={{ nodes: nodes.length, allNodes: allNodes.length, edges: edges.length, allEdges: allEdges.length }}
              layerEntries={layerEntries}
              activeLayerFilter={activeLayerFilter}
              onToggleLayer={toggleLayerFilter}
              onClearLayer={() => setActiveLayerFilter(null)}
              filenameFilter={filenameFilter}
              onFilename={setFilenameFilter}
              folderView={folderView}
              onCloseFolder={(dir) => setOpenFolders(closeFolder(openFolders, dir))}
              onResetFolders={resetFolders}
              impactActive={impactActive}
              onImpact={handleImpact}
              onClearImpact={clearImpact}
            />
          )}
          {mapContent}
        </>
      )}

      {answersOff && ANSWER_TABS[activeTab] && (
        <ExploreAnswersNeed what={ANSWER_TABS[activeTab]} mayChange={mayChange} />
      )}

      {activeTab === 'ask' && !buildFirst && !answersOff && (
        <ExploreChatPanel
          projectId={projectId}
          mayChange={mayChange}
          seed={askSeed}
          onSeedConsumed={() => setAskSeed(null)}
          onCitationClick={handleCitationClick}
        />
      )}

      {activeTab === 'tour' && !buildFirst && !answersOff && (
        <ExploreTourPanel
          projectId={projectId}
          mayChange={mayChange}
          activeStopOrder={tourStopOrder}
          onSelectStop={handleTourStop}
          onStartTour={() => setActiveTab('graph')}
        />
      )}

      {activeTab === 'domains' && !buildFirst && !answersOff && (
        <ExploreDomainsPanel projectId={projectId} mayChange={mayChange} onFileClick={handleDomainFileClick} />
      )}

      {activeTab === 'knowledge' && <ExploreKnowledgePanel projectId={projectId} mayChange={mayChange} />}

      {activeTab === 'search' && !buildFirst && (
        // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
        <div className={selectedNode ? 'grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(16rem,22rem)] 2xl:grid-cols-[minmax(0,1fr)_24rem] items-start' : 'min-w-0'}>
          {mayChange && stats.withEmbeddings === 0 && !loading && (
            <ContainedBlock tone="warn" className="mb-2">
              <p className="text-xs text-warn">
                No embeddings yet — semantic search needs indexed files with vectors. Check Index tab.
              </p>
            </ContainedBlock>
          )}
          <ExploreSearchBar
            projectId={projectId}
            mayChange={mayChange}
            onHighlight={handleSearchHighlight}
            onSelectHit={handleSelectHit}
            seedQuery={searchSeedQuery}
            onSeedConsumed={() => setSearchSeedQuery('')}
          />
          {selectedNode && (
            <div className="sticky top-[var(--under-views,1rem)]">
              {symbolPanel}
            </div>
          )}
        </div>
      )}

      {activeTab === 'index' && (
        <ExploreIndexTab
          projectId={projectId}
          stats={stats}
          mayChange={mayChange}
          scope={indexScope}
          onScopeChange={setIndexScope}
          onRetry={() => void retryIndexing()}
          retrying={retryingIndex}
          onRefresh={reloadAll}
          refreshing={statsValidating}
          onOpenGraph={() => setActiveTab('graph')}
        />
      )}
      </PanelGroup>
    </div>
  )
}
