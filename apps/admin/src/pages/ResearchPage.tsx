/**
 * FILE: apps/admin/src/pages/ResearchPage.tsx
 * PURPOSE: Banner + RESEARCH SNAPSHOT + tabs: Search | History, readout at the foot.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { useRealtimeReload } from '../lib/realtime'
import { usePublishPageContext } from '../lib/pageContext'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useSetupStatus } from '../lib/useSetupStatus'
import { usePageCopy } from '../lib/copy'
import { useMarkPageEmpty } from '../lib/pageHelpContext'
import { useResearchUx, resolveQuickResearchTab } from '../lib/researchModeUx'
import { NextStep } from '../components/NextStep'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Btn,
  Input,
  SegmentedControl,
  EmptyState,
  RelativeTime, } from '../components/ui'
import { InlineProof } from '../components/report-detail/ReportSurface'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useToast } from '../lib/toast'
import { ResearchStatusBanner } from '../components/research/ResearchStatusBanner'
import { PageLoadError } from '../components/PageLoadError'
import { describeApiError } from '../lib/humanizeApiError'
import { ResearchSnapshotStrip } from '../components/research/ResearchSnapshotStrip'
import { ResearchReadout } from '../components/research/ResearchReadout'
import {
  EMPTY_RESEARCH_STATS,
  type ResearchStats,
  type ResearchTabId,
} from '../components/research/ResearchStatsTypes'
import { ResearchSnippetCard } from '../components/research/ResearchSnippetCard'
import { reportPickerTitle, type PickableReport } from '../components/reports/ReportPicker'
import { ResearchSessionTable } from '../components/research/ResearchSessionTable'
import type { SearchResponse, SessionRow } from '../components/research/types'

type SessionMode = 'all' | 'search' | 'scrape'
type SessionAge = 'all' | '24h' | '7d'

// No Overview tab: the banner states the Firecrawl posture and the readout sits at the page foot.
const TABS: Array<{ id: ResearchTabId; label: string; description: string }> = [
  {
    id: 'search',
    label: 'Search',
    description: 'Run a Firecrawl web query and attach snippets to a report as triage evidence.',
  },
  {
    id: 'history',
    label: 'History',
    description: 'Reopen past sessions, filter by mode or age, and continue attaching evidence.',
  },
]

const SUGGESTIONS = [
  'react query 5 cache invalidation breaking change',
  'supabase auth getUser 401 with valid session',
  'vite 8 esbuild externalization regression',
  'pgvector cosine distance vs inner product accuracy',
  'cloudflare workers fetch ECONNRESET intermittent',
]

/** The tab named in the URL, or null so the posture picks one. */
function explicitResearchTab(value: string | null): ResearchTabId | null {
  if (value === 'search' || value === 'history') return value
  return null
}

export function ResearchPage() {
  const copy = usePageCopy('/research')
  const ux = useResearchUx()
  const [searchParams, setSearchParams] = useSearchParams()

  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null
  const toast = useToast()

  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [active, setActive] = useState<SearchResponse | null>(null)
  const [modeFilter, setModeFilter] = useState<SessionMode>('all')
  const [ageFilter, setAgeFilter] = useState<SessionAge>('all')

  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    errorCode: statsErrorCode,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<ResearchStats>('/v1/admin/research/stats')
  const stats = { ...EMPTY_RESEARCH_STATS, ...statsData }
  // Every mode lands on the work tab that matches the posture; the URL wins.
  const postureTab = resolveQuickResearchTab(stats)
  const activeTab: ResearchTabId = explicitResearchTab(searchParams.get('tab')) ?? (postureTab === 'overview' ? 'search' : postureTab)

  // No searches yet and the Search form is open: the form is the first step, so the
  // "Run first search" card above it (the same action as the Search button) steps aside.
  const searchIsFirstStep = stats.topPriority === 'ready_no_sessions' && activeTab === 'search'
  useMarkPageEmpty(searchIsFirstStep)
  // The snapshot turns into its "No searches yet" first-step card when Firecrawl
  // is ready and every number is 0; the History list then stays quiet.
  const researchFirstStepShown =
    !ux.hideResearchSnapshot && !searchIsFirstStep && stats.firecrawlReady && stats.sessions === 0 && stats.attached === 0 && stats.unattachedSnippets === 0

  const sessionsPath = activeProjectId && activeTab === 'history' ? '/v1/admin/research/sessions?limit=50' : null

  const {
    data: historyData,
    loading: historyLoading,
    error: historyError,
    errorCode: historyErrorCode,
    reload: loadHistory,
    isValidating: historyValidating,
  } = usePageData<{ sessions: SessionRow[] }>(sessionsPath, { deps: [activeProjectId, activeTab] })

  const sessions = historyData?.sessions ?? []


  const reloadAll = useCallback(() => {
    reloadStats()
    loadHistory()
  }, [reloadStats, loadHistory])

  useRealtimeReload(['research_sessions', 'research_snippets'], reloadAll, { projectId: activeProjectId })

  const setActiveTab = useCallback(
    (tab: ResearchTabId) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        next.set('tab', tab)
        return next
      })
    },
    [setSearchParams],
  )

  usePublishPageContext({
    route: '/research',
    title: projectName ? `Research · ${projectName}` : 'Research',
    summary: statsLoading
      ? 'Loading research…'
      : !stats.firecrawlReady
        ? 'Firecrawl setup required'
        : `${stats.sessions} session${stats.sessions === 1 ? '' : 's'} · ${stats.attached} attached`,
    criticalCount: stats.unattachedSnippets,
  })

  const tabOptions = useMemo(
    () =>
      TABS.map((t) => ({
        id: t.id,
        label: copy?.tabLabels?.[t.id] ?? t.label,
        count:
          t.id === 'history' && stats.sessions > 0
            ? stats.sessions
            : t.id === 'search' && stats.unattachedSnippets > 0
              ? stats.unattachedSnippets
              : undefined,
      })),
    [copy?.tabLabels, stats.sessions, stats.unattachedSnippets],
  )

  const runSearch = useCallback(async (q: string) => {
    if (!activeProjectId) {
      toast.error('Select a project first')
      return
    }
    const trimmed = q.trim()
    if (trimmed.length < 2) {
      toast.error('Type a search query first (at least 2 characters).')
      return
    }
    setSearching(true)
    const res = await apiFetch<SearchResponse>('/v1/admin/research/search', {
      method: 'POST',
      body: JSON.stringify({ query: trimmed, limit: 5 }),
    })
    setSearching(false)
    if (res.ok && res.data) {
      setActive(res.data)
      setActiveTab('search')
      reloadAll()
      toast.success(`Found ${res.data.results.length} result${res.data.results.length === 1 ? '' : 's'}`)
    } else {
      const code = res.error?.code
      if (code === 'FIRECRAWL_NOT_CONFIGURED') {
        toast.error('Add a Firecrawl API key in Settings → AI keys first.')
      } else if (code === 'FIRECRAWL_AUTH_FAILED') {
        toast.error('Firecrawl rejected the key. Re-check it in Settings → AI keys.')
      } else if (code === 'RATE_LIMITED') {
        toast.error('Firecrawl rate-limited — try again shortly.')
      } else {
        const e = describeApiError(res.error, 'The search failed')
        toast.error(e.title, e.hint)
      }
    }
  }, [activeProjectId, reloadAll, setActiveTab, toast])

  const loadSession = useCallback(async (id: string) => {
    const res = await apiFetch<{ session: SessionRow; snippets: SearchResponse['results'] }>(
      `/v1/admin/research/sessions/${id}`,
    )
    if (res.ok && res.data) {
      setActive({
        sessionId: res.data.session.id,
        createdAt: res.data.session.created_at,
        query: res.data.session.query,
        results: res.data.snippets,
      })
      setActiveTab('search')
    } else {
      const e = describeApiError(res.error, 'Could not open that search')
      toast.error(e.title, e.hint)
    }
  }, [setActiveTab, toast])

  // Deep links (and the status banner) carry ?session=<id>: open that
  // search with its snippets so they can be attached straight away.
  const sessionParam = searchParams.get('session')
  useEffect(() => {
    if (!sessionParam || !activeProjectId || active?.sessionId === sessionParam) return
    void loadSession(sessionParam)
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('session')
      return next
    }, { replace: true })
  }, [sessionParam, activeProjectId, active?.sessionId, loadSession, setSearchParams])

  const openUnattached = useCallback(() => {
    if (stats.latestUnattachedSessionId) void loadSession(stats.latestUnattachedSessionId)
    else setActiveTab('history')
  }, [stats.latestUnattachedSessionId, loadSession, setActiveTab])

  const attach = useCallback(async (snippetId: string, report: PickableReport): Promise<boolean> => {
    const reportId = report.id
    const res = await apiFetch(`/v1/admin/research/snippets/${snippetId}/attach`, {
      method: 'POST',
      body: JSON.stringify({ reportId }),
    })
    if (res.ok) {
      toast.success('Finding saved on the bug', reportPickerTitle(report))
      if (active) {
        setActive({
          ...active,
          results: active.results.map((r) =>
            r.id === snippetId ? { ...r, attached_to_report_id: reportId } : r,
          ),
        })
      }
      reloadStats()
      return true
    }
    if (res.error?.code === 'REPORT_NOT_FOUND') {
      toast.error('That bug is not in this app any more.')
    } else {
      const e = describeApiError(res.error, 'Could not attach the finding')
      toast.error(e.title, e.hint)
    }
    return false
  }, [active, reloadStats, toast])

  if (statsLoading && !statsData) {
    return (
      <div className="space-y-4 animate-pulse" aria-hidden role="status" aria-label="Loading research">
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
    return <PageLoadError error={statsError} code={statsErrorCode} onRetry={reloadStats} />
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-research">
      <PageHeaderBar
        title={copy?.title ?? 'Research'}
        projectScope={stats.projectName ?? projectName ?? undefined}

        helpTitle={copy?.help?.title ?? 'About web research'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'Search the web while reviewing a bug — look up release notes, Stack Overflow threads, or vendor changelogs and pin the result to a specific report.'}
        helpUseCases={copy?.help?.useCases ?? [
          'Cross-reference an error signature against current upstream docs',
          'Find a Stack Overflow thread to attach as review evidence',
          'Check if a third-party library shipped a fix in the last 24 hours',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'Press Enter to search. Pick a recent report (or paste its id) on any snippet and click Attach evidence.'}
      >
        {!ux.hideOverviewChrome && (
          <>
        <Btn size="sm" variant="ghost" onClick={reloadAll} loading={statsValidating || historyValidating}>
          Refresh
        </Btn>
        {activeTab === 'search' && (
          <Btn
            size="sm"
            variant="primary"
            disabled={!activeProjectId || searching || !stats.firecrawlReady}
            loading={searching}
            onClick={() => void runSearch(query)}
            title={
              !activeProjectId
                ? 'Select a project first'
                : !stats.firecrawlReady
                  ? 'Configure and test Firecrawl first'
                  : undefined
            }
          >
            Search web
          </Btn>
        )}
          </>
        )}
      </PageHeaderBar>

      {/* Tabs sit under the heading on every tab, above the status: an empty state above them
          moved the strip down on History/Experiments (2026-11-19). */}
      {!ux.hideTabs && (
      <SegmentedControl<ResearchTabId> appearance="tabs"
        size="sm"
        scrollable
        ariaLabel="Research sections"
        value={activeTab}
        options={tabOptions}
        onChange={setActiveTab}
      />
      )}

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            // Empty page: the snapshot below is its one first step (P3).
            show: stats.topPriority !== 'ready_no_sessions',
            children: (
              <ResearchStatusBanner
                stats={stats}
                onTab={setActiveTab}
                onAttach={openUnattached}
                onRefresh={reloadAll}
                refreshing={statsValidating}
                plainBanner={ux.plainBanner}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            show: !ux.hideResearchSnapshot && !searchIsFirstStep,
            children: (
              <ResearchSnapshotStrip
                stats={stats}
                statsFetchedAt={statsFetchedAt}
                statsValidating={statsValidating}
                statLabels={copy?.statLabels}
                onSearch={() => setActiveTab('search')}
              />
            ),
          },
        ]}
      />

      {!activeProjectId ? (
        <NextStep
          variant="inline"
          requires={['project']}
          emptyTitle="Select a project"
          emptyDescription="Research sessions and Firecrawl settings are scoped to the active project in the header."
        />
      ) : (
        <>
          {activeTab === 'search' && (
            <div className="space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void runSearch(query)
                }}
                className="flex flex-col gap-2 sm:flex-row sm:items-end"
              >
                {/* className lands on the <input>, which never widened this row
                    and clipped the placeholder at a 1440px console. The wrapper
                    is the form's flex item. containerClassName puts the same
                    min-w-0 flex-1 on the label, the element a flex row sizes
                    when Input itself is the item. */}
                <div className="min-w-0 flex-1">
                  <Input
                    label="Web query"
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="error signature, library name, doc topic…"
                    containerClassName="min-w-0 flex-1"
                    disabled={searching || !stats.firecrawlReady}
                  />
                </div>
                <Btn
                  type="submit"
                  variant="primary"
                  disabled={searching || !stats.firecrawlReady}
                  loading={searching}
                  className="shrink-0 sm:self-end"
                >
                  Search
                </Btn>
              </form>

              {/* One left-aligned line per example (2026-11-18): centred pills wrapped to two
                  lines inside a grey box at 390px. */}
              <div data-testid="research-examples">
                <p className="text-xs font-medium text-fg-muted">Example queries</p>
                <ul className="mt-1 divide-y divide-edge-subtle">
                  {SUGGESTIONS.map((s) => (
                    <li key={s} className="min-w-0">
                      <button
                        type="button"
                        title={s}
                        disabled={searching || !stats.firecrawlReady}
                        onClick={() => {
                          setQuery(s)
                          void runSearch(s)
                        }}
                        className="block w-full truncate py-1.5 text-left font-mono text-xs text-fg-secondary hover:text-fg disabled:opacity-50"
                      >
                        {s}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>

              {!stats.firecrawlReady && (
                <EmptyState
                  title="Firecrawl not ready"
                  description="Add and test your Firecrawl API key before searching. The fix-worker also uses this key when local RAG is sparse."
                  action={
                    <Btn to="/settings?tab=byok#key-firecrawl" size="sm" variant="primary">Open Firecrawl key</Btn>
                  }
                  hints={[
                    'Set an allow-list of domains to keep results on-topic',
                    'Duplicate queries within 24h hit the Firecrawl cache',
                  ]}
                />
              )}

              {active && (
                <div className="space-y-3 border-t border-edge-subtle pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-medium text-fg">
                        Results — &ldquo;{active.query}&rdquo;
                      </h3>
                      <InlineProof className="mt-1">
                        Session {active.sessionId.slice(0, 8)}… ·{' '}
                        <RelativeTime value={active.createdAt} />
                      </InlineProof>
                    </div>
                    <Btn size="sm" variant="ghost" onClick={() => setActive(null)}>
                      Clear results
                    </Btn>
                  </div>

                  {active.results.length === 0 ? (
                    <EmptyState
                      title="No results returned"
                      description="Try a broader query or relax the domain allow-list in Settings → Web tools."
                      hints={[
                        'Check allowed domains include the site you expect',
                        `Page cap is ${stats.maxPagesPerCall} results per call`,
                      ]}
                    />
                  ) : (
                    <div className="space-y-3">
                      {active.results.map((r) => (
                        <ResearchSnippetCard key={r.id} snippet={r} onAttach={(report) => attach(r.id, report)} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'history' && (
            <div className="space-y-3">
              {historyLoading && (
                <TableSkeleton rows={4} columns={5} showFilters={false} label="Loading research history" />
              )}
              {historyError && (
                <PageLoadError error={historyError} code={historyErrorCode} resource="research history" onRetry={loadHistory} />
              )}
              {!historyLoading && !historyError && (
                <ResearchSessionTable
                  sessions={sessions}
                  projectName={projectName}
                  modeFilter={modeFilter}
                  ageFilter={ageFilter}
                  onModeFilterChange={setModeFilter}
                  onAgeFilterChange={setAgeFilter}
                  onOpenSession={(id) => void loadSession(id)}
                  activeSessionId={active?.sessionId ?? null}
                  firstStepShown={researchFirstStepShown}
                  onSearch={() => setActiveTab('search')}
                />
              )}
            </div>
          )}
        </>
      )}

      {activeProjectId && <ResearchReadout stats={stats} fetchedAt={statsFetchedAt} isValidating={statsValidating} />}
    </div>
  )
}
