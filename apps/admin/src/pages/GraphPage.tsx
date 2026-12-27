// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding for the groups, so there is no stack root; the map is a padded page
/**
 * FILE: apps/admin/src/pages/GraphPage.tsx
 * PURPOSE: Similar bugs: which reports read alike, whether something in a group is still open, and the
 *          one step that helps. The map of all groups and the places they name is the second view.
 */

import { useCallback, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ONLY_A_PART, readGroups, type GroupsAnswer } from '../lib/bugGroups'
import { usePageCopy } from '../lib/copy'
import { usePublishPageContext } from '../lib/pageContext'
import { isMapView, PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useRealtimeReload } from '../lib/realtime'
import { usePageData } from '../lib/usePageData'
import { useSetupStatus } from '../lib/useSetupStatus'
import { withParam } from '../lib/usePaneList'
import { BugGroupsView } from '../components/graph/BugGroupsView'
import { BugMap } from '../components/graph/BugMap'
import { GraphBackendPanel } from '../components/graph/GraphBackendPanel'
import { GraphStatusBanner } from '../components/graph/GraphStatusBanner'
import { EMPTY_GRAPH_STATS, type GraphStats } from '../components/graph/GraphStatsTypes'
import { OntologyPanel } from '../components/graph/OntologyPanel'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageLoadError } from '../components/PageLoadError'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { DisclosurePanel, FreshnessPill, SegmentedControl } from '../components/ui'

type View = 'groups' | 'map'

export function GraphPage() {
  const projectId = useActiveProjectId()
  const copy = usePageCopy('/graph')
  const [params, setParams] = useSearchParams()
  const view: View = isMapView(params) ? 'map' : 'groups'
  const groupsQuery = usePageData<GroupsAnswer>('/v1/admin/groups', { deps: [projectId] })
  const statsQuery = usePageData<GraphStats>('/v1/admin/graph/stats', { deps: [projectId] })
  const groups = useMemo(() => readGroups(groupsQuery.data), [groupsQuery.data])

  const apps = useSetupStatus(projectId).data?.projects
  const appName = (id: string) => apps?.find((p) => p.project_id === id)?.project_name ?? 'another app'

  const reload = useCallback(() => {
    groupsQuery.reload()
    statsQuery.reload()
  }, [groupsQuery, statsQuery])
  useRealtimeReload(['reports'], reload, { debounceMs: 1500, enabled: Boolean(projectId), projectId })

  const open = groups.filter((g) => g.open + g.fixing > 0).length
  usePublishPageContext({
    route: '/graph',
    title: copy?.title ?? 'Same bug, many reports',
    summary: !groupsQuery.data ? undefined : `${groups.length} ${groups.length === 1 ? 'problem' : 'problems'}, ${open} still open`,
    filters: { view },
    criticalCount: 0,
    actions: [{ id: 'graph-refresh', label: 'Refresh', hint: 'Read the groups again', run: reload }],
  })

  const setView = (next: View) =>
    setParams((now) => withParam(withParam(withParam(now, 'view', null), 'group', null), 'tab', next === 'map' ? 'map' : null), { replace: true, preventScrollReset: true })

  const banner = <GraphStatusBanner stats={statsQuery.data ?? EMPTY_GRAPH_STATS} />
  const header = (
    <div className={TOP_LINE_CLASS[view === 'map' ? 'page' : 'panes']}>
      <PageHeaderBar
        title={copy?.title ?? 'Same bug, many reports'}
        strip={<SegmentedControl<View> appearance="tabs" size="sm" scrollable ariaLabel="Same bug, many reports" value={view} options={[{ id: 'groups', label: 'Groups', count: groups.length || undefined }, { id: 'map', label: 'Map' }]} onChange={setView} />}
        helpTitle={copy?.help?.title}
        helpWhatIsIt={copy?.help?.whatIsIt}
        helpUseCases={copy?.help?.useCases}
        helpHowToUse={copy?.help?.howToUse}
      >
        <FreshnessPill at={groupsQuery.lastFetchedAt} isValidating={groupsQuery.isValidating} />
      </PageHeaderBar>
    </div>
  )

  if (view === 'map') {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-graph">
        {header}
        <ReadOnlyLine />
        {groupsQuery.data?.truncated ? <p className="text-sm text-fg-secondary" data-testid="groups-only-a-part">{ONLY_A_PART}</p> : null}
        {groupsQuery.error && !groupsQuery.data ? (
          <PageLoadError error={groupsQuery.error} onRetry={groupsQuery.reload} resource="the map" />
        ) : !groupsQuery.data ? (
          <TableSkeleton rows={6} columns={3} showFilters={false} label="Loading the map" />
        ) : groups.length === 0 ? banner : <BugMap groups={groups} appName={appName} />}
        <DisclosurePanel title="Tags and storage" trailing={<span className="font-normal text-fg-muted">for developers</span>}>
          <div className="grid items-start gap-x-8 gap-y-4 pt-2 md:grid-cols-2">
            <OntologyPanel />
            <GraphBackendPanel />
          </div>
        </DisclosurePanel>
      </div>
    )
  }
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-graph">
      {header}
      <BugGroupsView query={groupsQuery} nothingYet={statsQuery.loading && !statsQuery.data ? <TableSkeleton rows={3} columns={3} showFilters={false} label="Loading groups" /> : banner} />
    </div>
  )
}
