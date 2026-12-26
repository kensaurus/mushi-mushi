/**
 * Grouped navigation for /explore — reduces 8 flat tabs to 5 primary groups
 * with optional secondary segments (Understand: Ask/Tour/Domains, Map: Graph/Layers/Diagram/Heat).
 * URL params stay backward-compatible (`?tab=ask` still works).
 */

import type { ExploreStats, ExploreTabId } from '../components/explore/ExploreStatsTypes'
import { codeIndexUseOf } from './codebaseCoverage'

export type ExplorePrimaryTabId = 'overview' | 'understand' | 'map' | 'search' | 'index'

export type ExploreUnderstandView = 'ask' | 'tour' | 'domains' | 'knowledge'
export type ExploreMapView = 'graph' | 'layers' | 'diagram' | 'heat'

const UNDERSTAND_VIEWS: ExploreUnderstandView[] = ['ask', 'tour', 'domains', 'knowledge']
const MAP_VIEWS: ExploreMapView[] = ['heat', 'layers', 'graph', 'diagram']

export function resolveExploreTab(value: string | null): ExploreTabId {
  if (
    value === 'overview' ||
    value === 'graph' ||
    value === 'diagram' ||
    value === 'heat' ||
    value === 'search' ||
    value === 'index' ||
    value === 'ask' ||
    value === 'tour' ||
    value === 'domains' ||
    value === 'knowledge'
  ) {
    return value
  }
  // Layers is the default map: hundreds of files drawn as a graph and fit to
  // the canvas render as a thin strip with an empty minimap.
  return 'layers'
}

/**
 * The URL for switching to `tab`. Always writes `tab` explicitly, Graph
 * included: a bare `/explore` lets Beginner and Quickstart modes pick a
 * starting tab, so deleting the param for Graph made every "show in graph"
 * action (Map tab, citations, tour stops, domain files) bounce straight back.
 */
export function exploreTabSearchParams(prev: URLSearchParams, tab: ExploreTabId): URLSearchParams {
  const next = new URLSearchParams(prev)
  next.set('tab', tab)
  return next
}

const TAB_ACTION_LABELS: Partial<Record<ExploreTabId, string>> = {
  index: 'Open Index',
  ask: 'Open Ask',
  graph: 'Open Graph',
  layers: 'Open Layers',
  overview: 'Open Summary',
  search: 'Open Search',
}

/**
 * Button text for a banner link, named after where it goes. The stale and
 * ready banners said "Open Graph" while linking to the Index or Ask tab.
 */
export function exploreActionLabelFor(to: string | null | undefined): string {
  if (!to) return 'Open Graph'
  if (to.startsWith('/connect')) return 'Open Connect'
  if (!to.startsWith('/explore')) return 'Open'
  const query = to.includes('?') ? to.slice(to.indexOf('?') + 1) : ''
  const tab = resolveExploreTab(new URLSearchParams(query).get('tab'))
  return TAB_ACTION_LABELS[tab] ?? 'Open'
}

export function primaryTabOf(tab: ExploreTabId): ExplorePrimaryTabId {
  if (tab === 'overview') return 'overview'
  if (UNDERSTAND_VIEWS.includes(tab as ExploreUnderstandView)) return 'understand'
  if (MAP_VIEWS.includes(tab as ExploreMapView)) return 'map'
  if (tab === 'search') return 'search'
  return 'index'
}

/** Only who may change the app can ask, so for a viewer Understand opens on the tour. */
export function defaultTabForPrimary(primary: ExplorePrimaryTabId, mayAsk = true): ExploreTabId {
  switch (primary) {
    case 'overview':
      return 'overview'
    case 'understand':
      return mayAsk ? 'ask' : 'tour'
    case 'map':
      return 'heat'
    case 'search':
      return 'search'
    case 'index':
      return 'index'
  }
}

export function isUnderstandView(tab: ExploreTabId): tab is ExploreUnderstandView {
  return UNDERSTAND_VIEWS.includes(tab as ExploreUnderstandView)
}

export function isMapView(tab: ExploreTabId): tab is ExploreMapView {
  return MAP_VIEWS.includes(tab as ExploreMapView)
}

export const EXPLORE_PRIMARY_TABS: Array<{
  id: ExplorePrimaryTabId
  label: string
  description: string
}> = [
  {
    id: 'overview',
    label: 'Summary',
    description: 'Index posture, layer breakdown, and quick links into Ask or Tour.',
  },
  {
    id: 'understand',
    label: 'Understand',
    description: 'Ask questions, follow a guided tour, or explore business domains.',
  },
  {
    id: 'map',
    label: 'Map',
    description: 'Interactive graph, layer lane, an AI architecture diagram, or a heat map of where the open bugs are.',
  },
  {
    id: 'search',
    label: 'Search',
    description: 'Semantic search over embedded files — plain-English queries.',
  },
  {
    id: 'index',
    label: 'Index',
    description: 'Indexer debug — repo URL, webhook, last error, embedding coverage.',
  },
]

export const EXPLORE_UNDERSTAND_VIEWS: Array<{ id: ExploreUnderstandView; label: string }> = [
  { id: 'ask', label: 'Ask' },
  { id: 'tour', label: 'Tour' },
  { id: 'domains', label: 'Domains' },
  { id: 'knowledge', label: 'Knowledge' },
]

export const EXPLORE_MAP_VIEWS: Array<{ id: ExploreMapView; label: string }> = [
  { id: 'heat', label: 'Bugs' },
  { id: 'layers', label: 'Layers' },
  { id: 'graph', label: 'Graph' },
  { id: 'diagram', label: 'Diagram' },
]

/**
 * True when Ask, Tour, Domains and file explanations cannot answer although files are stored: a person
 * switched the indexing of the app's repo off. Files sent with `mushi index` are enough for all of them.
 */
export function exploreAnswersOff(stats: ExploreStats): boolean {
  if (stats.indexedFiles === 0) return false
  const use = codeIndexUseOf(stats.codeIndexUse, stats.codebaseIndexEnabled)
  // Not checked is not off: the panels ask, and show what the server says.
  return use === 'off' || use === 'none'
}

/** A visit with no `?tab=`: where the bugs are, once a file is stored, else Summary. */
export function resolveExploreLandingTab(stats: ExploreStats): ExploreTabId {
  return stats.indexedFiles > 0 ? defaultTabForPrimary('map') : 'overview'
}
