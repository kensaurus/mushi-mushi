/**
 * FILE: apps/admin/src/pages/ResearchPage.tsx
 * PURPOSE: Find an answer on the web and keep it with a bug: the search box, its findings, the earlier searches.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useState } from 'react'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { useEntitlements } from '../lib/useEntitlements'
import { usePageData } from '../lib/usePageData'
import { useRealtimeReload } from '../lib/realtime'
import { usePublishPageContext } from '../lib/pageContext'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useSetupStatus } from '../lib/useSetupStatus'
import { usePageCopy } from '../lib/copy'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { PageState } from '../components/PageState'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Btn,
  Input,
  RelativeTime,
  PanelGroup,
  Section,
} from '../components/ui'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useToast } from '../lib/toast'
import { PageLoadError } from '../components/PageLoadError'
import { describeApiError } from '../lib/humanizeApiError'
import { ResearchSnapshotStrip, researchFault } from '../components/research/ResearchSnapshotStrip'
import { ResearchReadout } from '../components/research/ResearchReadout'
import { withoutAddresses } from '../lib/format'
import {
  EMPTY_RESEARCH_STATS,
  type ResearchStats,
} from '../components/research/ResearchStatsTypes'
import { ResearchSnippetCard } from '../components/research/ResearchSnippetCard'
import { reportPickerTitle, type PickableReport } from '../components/reports/ReportPicker'
import { ResearchSessionTable } from '../components/research/ResearchSessionTable'
import type { SearchResponse, SessionRow } from '../components/research/types'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'

const SUGGESTIONS = [
  'react query 5 cache invalidation breaking change',
  'supabase auth getUser 401 with valid session',
  'vite 8 esbuild externalization regression',
  'pgvector cosine distance vs inner product accuracy',
  'cloudflare workers fetch ECONNRESET intermittent',
]

export function ResearchPage() {
  const copy = usePageCopy('/research')
  const [searchParams, setSearchParams] = useSearchParams()

  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null
  const toast = useToast()
  // A search spends credits and an attachment changes a bug: the server refuses both to a viewer (research.ts).
  const { canEditProject } = useEntitlements()

  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [active, setActive] = useState<SearchResponse | null>(null)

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
  const fault = researchFault(stats)

  const sessionsPath = activeProjectId && stats.sessions > 0 ? '/v1/admin/research/sessions?limit=50' : null

  const {
    data: historyData,
    loading: historyLoading,
    error: historyError,
    errorCode: historyErrorCode,
    reload: loadHistory,
  } = usePageData<{ sessions: SessionRow[] }>(sessionsPath, { deps: [activeProjectId] })

  const sessions = historyData?.sessions ?? []

  const reloadAll = useCallback(() => {
    reloadStats()
    loadHistory()
  }, [reloadStats, loadHistory])

  useRealtimeReload(['research_sessions', 'research_snippets'], reloadAll, { projectId: activeProjectId })

  usePublishPageContext({
    route: '/research',
    title: projectName ? `Fresh docs for a fix · ${projectName}` : 'Fresh docs for a fix',
    summary: !statsData
      // Not read (yet): nothing is known, and "none" would be a claim.
      ? statsLoading ? 'Loading research…' : undefined
      : !stats.firecrawlReady
        ? 'It needs a Firecrawl key before it can look anything up'
        : `${stats.sessions} look-up${stats.sessions === 1 ? '' : 's'}, ${stats.attached} added to a bug`,
    criticalCount: stats.unattachedSnippets,
  })

  const runSearch = useCallback(async (q: string) => {
    if (!activeProjectId) {
      toast.error('Pick an app at the top first')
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
  }, [activeProjectId, reloadAll, toast])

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
    } else {
      const e = describeApiError(res.error, 'Could not open that search')
      toast.error(e.title, e.hint)
    }
  }, [toast])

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
    return <PageState><PanelSkeleton label="Loading the research" inCard={false} /></PageState>
  }

  if (statsError) {
    return <PageState><PageLoadError error={statsError} code={statsErrorCode} onRetry={reloadStats} /></PageState>
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-research">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        title={copy?.title ?? 'Fresh docs for a fix'}
        projectScope={stats.projectName ?? projectName ?? undefined}
        helpTitle={copy?.help?.title ?? 'About web research'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'Search the web while reviewing a bug — look up release notes, Stack Overflow threads, or vendor changelogs and pin the result to a specific report.'}
        helpUseCases={copy?.help?.useCases ?? [
          'Cross-reference an error signature against current upstream docs',
          'Find a Stack Overflow thread to attach as review evidence',
          'Check if a third-party library shipped a fix in the last 24 hours',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'Press Enter to search. Pick a recent report (or paste its id) on any snippet and click Attach evidence.'}
      />
      </div>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            show: activeProjectId != null && fault != null,
            children: <ResearchSnapshotStrip stats={stats} mayOpenKeys={canEditProject} />,
          },
        ]}
      />

      {!activeProjectId ? (
        <NoAppState purpose="look things up on the web for its bugs" />
      ) : (
        <div data-first-section="">
          <PanelGroup>
            <Section title="Look something up on the web">
              {canEditProject ? (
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
                      label="An error message, a library or a question"
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="error signature, library name, doc topic…"
                      containerClassName="min-w-0 flex-1"
                      disabled={searching || fault != null}
                    />
                  </div>
                  {/* While the key is the first step, its button is the filled one. */}
                  <Btn kind="run" type="submit" variant={fault ? 'ghost' : 'primary'} disabled={searching || fault != null} loading={searching} className="shrink-0 sm:self-end">
                    Search
                  </Btn>
                </form>
              ) : <ReadOnlyLine />}

              {/* Before the first search only; after it the earlier searches are the examples. */}
              {canEditProject && !fault && !active && stats.sessions === 0 ? (
                <div className="mt-4" data-testid="research-examples">
                  <p className="text-sm font-medium text-fg">Try one of these</p>
                  {/* One left-aligned line per example (2026-11-18): centred pills wrapped to two
                      lines inside a grey box at 390px. */}
                  <ul className="mt-1 divide-y divide-edge-subtle border-y border-edge-subtle">
                    {SUGGESTIONS.map((s) => (
                      <li key={s} className="min-w-0">
                        <button
                          type="button"
                          title={s}
                          disabled={searching}
                          onClick={() => {
                            setQuery(s)
                            void runSearch(s)
                          }}
                          className="block w-full truncate py-1.5 text-left text-sm text-fg-secondary hover:text-fg disabled:opacity-50"
                        >
                          {s}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </Section>

            {active ? (
              <Section
                title={`Found for “${withoutAddresses(active.query)}”`}
                action={
                  <span className="flex flex-wrap items-center gap-3 text-sm text-fg-secondary">
                    <RelativeTime value={active.createdAt} />
                    <Btn kind="open" glyph="none" size="sm" variant="ghost" onClick={() => setActive(null)}>Close</Btn>
                  </span>
                }
              >
                {active.results.length === 0 ? (
                  <p className="text-sm text-fg-secondary">Nothing came back. Try fewer words, or allow more sites under Settings, Web tools.</p>
                ) : (
                  <ul className="divide-y divide-edge-subtle border-t border-edge-subtle" aria-label="Findings">
                    {active.results.map((r) => (
                      <ResearchSnippetCard key={r.id} snippet={r} mayAttach={canEditProject} onAttach={(report) => attach(r.id, report)} />
                    ))}
                  </ul>
                )}
              </Section>
            ) : null}

            {stats.sessions > 0 ? (
              <Section
                title="Earlier searches"
                action={
                  stats.unattachedSnippets > 0 && stats.latestUnattachedSessionId && stats.latestUnattachedSessionId !== active?.sessionId ? (
                    <Btn kind="open" size="sm" variant="ghost" onClick={() => void loadSession(stats.latestUnattachedSessionId!)}>
                      Newest findings on no bug yet
                    </Btn>
                  ) : undefined
                }
              >
                {historyError ? (
                  <PageLoadError error={historyError} code={historyErrorCode} resource="earlier searches" onRetry={loadHistory} />
                ) : historyLoading ? (
                  <TableSkeleton rows={4} columns={3} showFilters={false} label="Loading earlier searches" />
                ) : (
                  <>
                    <ResearchSessionTable sessions={sessions} onOpenSession={(id) => void loadSession(id)} activeSessionId={active?.sessionId ?? null} />
                    {stats.sessions > sessions.length && sessions.length > 0 ? (
                      <p className="mt-2 text-sm text-fg-secondary">The newest {sessions.length} of {stats.sessions.toLocaleString()} searches.</p>
                    ) : null}
                  </>
                )}
              </Section>
            ) : null}

            <ResearchReadout stats={stats} fetchedAt={statsFetchedAt} isValidating={statsValidating} />
          </PanelGroup>
        </div>
      )}
    </div>
  )
}
