import { NoAppState } from '../components/NoAppState'
import { useCallback, useMemo, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { usePageCopy } from '../lib/copy'
import { usePublishPageContext } from '../lib/pageContext'
import { tabbedPageTitle } from '../lib/pageTitle'
import { useRealtimeReload } from '../lib/realtime'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { QueryStatusBanner } from '../components/query/QueryStatusBanner'
import { QuerySnapshotStrip } from '../components/query/QuerySnapshotStrip'
import { QueryReadout } from '../components/query/QueryReadout'
import { QUERY_TABS, collapseRepeats, defaultLibraryTab, resolveQueryTab, type QueryLibraryTab } from '../components/query/queryTabs'
import { QueryCopyButton } from '../components/query/QueryCopyButton'
import { QueryResultsTable } from '../components/query/QueryResultsTable'
import { HistoryItem, TeamItem } from '../components/query/QueryHistoryPanel'
import { PageLoadError } from '../components/PageLoadError'
import { describeApiError } from '../lib/humanizeApiError'
import { questionTooLong } from '../lib/questionLimit'
import { QueryPromptLibrary, PROMPT_CATEGORIES } from '../components/query/QueryPromptLibrary'
import {
  EMPTY_QUERY_STATS,
  type HistoryRow,
  type QueryMode,
  type QueryStats,
  type QueryTabId,
  type TeamRow,
} from '../components/query/types'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { IconChevronDown } from '../components/icons'
import { PageState } from '../components/PageState'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import {
  Card,
  Btn,
  Loading,
  Skeleton,
  SegmentedControl,
  Kbd,
  Tooltip,
  Badge,
  PanelGroup,
  Section,
} from '../components/ui'
import {
  ContainedBlock,
  InlineProof,
  SignalChip,
} from '../components/report-detail/ReportSurface'
import { EmptySectionMessage } from '../components/report-detail/ReportClassification'
import { useToast } from '../lib/toast'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { AI_ATTR, AiPanelNotice } from '../lib/aiTextMark'

interface QueryResult {
  sql: string
  explanation?: string
  results: unknown[]
  summary?: string
  latencyMs?: number
  rowCount?: number
}

interface RunItem {
  id: string
  question: string
  mode: QueryMode
  result?: QueryResult
  error?: string
  latencyMs?: number
}

type SidebarTab = QueryLibraryTab

// Approved tables for raw SQL mode — mirrors the backend APPROVED_TABLES set.
// Shown in the schema reference panel so users know what to query.
const SCHEMA_REFERENCE = [
  {
    table: 'reports',
    columns: 'id, project_id, status, category, severity, summary, component, description, confidence, created_at, judge_score, bug_ontology_tags, fix_pr_url, fixed_at, app_version, sdk_version',
    note: 'severity: critical=P0, high=P1, medium=P2, low=P3',
  },
  {
    table: 'report_groups',
    columns: 'id, project_id, canonical_report_id, status, report_count, created_at',
    note: null,
  },
  {
    table: 'classification_evaluations',
    columns: 'id, project_id, report_id, judge_score, accuracy_score, severity_score, component_score, repro_score, created_at',
    note: null,
  },
  {
    table: 'reporter_reputation',
    columns: 'id, project_id, reporter_token_hash, reputation_score, total_points, confirmed_bugs, dismissed_reports, total_reports',
    note: null,
  },
  {
    table: 'fix_attempts',
    columns: 'id, report_id, project_id, agent, status, pr_url, files_changed, lines_changed, summary, started_at, completed_at',
    note: null,
  },
  {
    table: 'fix_verifications',
    columns: 'id, report_id, verification_status, visual_diff_score, verified_at',
    note: null,
  },
  {
    table: 'graph_nodes',
    columns: 'id, project_id, node_type, label, metadata, created_at',
    note: null,
  },
  {
    table: 'bug_ontology',
    columns: 'id, project_id, tag, parent_tag, description, usage_count',
    note: null,
  },
] as const

const RAW_SQL_TEMPLATE = `SELECT
  severity,
  COUNT(*) AS count
FROM reports
WHERE project_id = $1
  AND created_at >= date_trunc('week', now())
GROUP BY severity
ORDER BY count DESC
LIMIT 100`


export function QueryPage() {
  const copy = usePageCopy('/query')
  const activeProjectId = useActiveProjectId()
  const [searchParams, setSearchParams] = useSearchParams()

  const tabParam = searchParams.get('tab')
  const activeTab = resolveQueryTab(tabParam)
  const activeTabMeta = QUERY_TABS.find((t) => t.id === activeTab) ?? QUERY_TABS[0]

  const statsPath = activeProjectId ? '/v1/admin/query/stats' : null
  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    errorCode: statsErrorCode,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<QueryStats>(statsPath)
  const stats = statsData ?? EMPTY_QUERY_STATS

  const toast = useToast()
  const [queryMode, setQueryMode] = useState<QueryMode>('nl')
  const [question, setQuestion] = useState('')
  const [rawSql, setRawSql] = useState(RAW_SQL_TEMPLATE)
  const [schemaOpen, setSchemaOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [runs, setRuns] = useState<RunItem[]>([])
  const [pendingDeleteHistory, setPendingDeleteHistory] = useState<HistoryRow | null>(null)
  const [deletingHistory, setDeletingHistory] = useState(false)
  // null until the user picks a list; until then the Library opens where the rows are.
  const [sidebarChoice, setSidebarTab] = useState<SidebarTab | null>(null)
  const rawTextareaRef = useRef<HTMLTextAreaElement>(null)

  const {
    data: historyData,
    loading: historyLoading,
    reload: loadHistory,
    error: historyError,
    errorCode: historyErrorCode,
  } = usePageData<{ history: HistoryRow[] }>(
    activeProjectId ? '/v1/admin/query/history?limit=25' : null,
  )
  const history = historyData?.history ?? []

  const {
    data: teamData,
    loading: teamLoading,
    reload: loadTeam,
    error: teamError,
    errorCode: teamErrorCode,
  } = usePageData<{ team: TeamRow[] }>(
    activeProjectId ? '/v1/admin/query/team?limit=25' : null,
  )
  const team = teamData?.team ?? []

  const reloadAll = useCallback(() => {
    reloadStats()
    loadHistory()
    loadTeam()
  }, [reloadStats, loadHistory, loadTeam])

  useRealtimeReload(['nl_query_history'], reloadAll)

  const setActiveTab = useCallback(
    (id: QueryTabId) => {
      const next = new URLSearchParams(searchParams)
      if (id === 'ask') next.delete('tab')
      else next.set('tab', id)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  // The Library sidebar also shows on the History tab, but run results only
  // render on Ask: switch there first so a rerun (an LLM call) is visible.
  function rerunFromLibrary(prompt: string, mode: QueryMode) {
    if (activeTab !== 'ask') setActiveTab('ask')
    setQueryMode(mode)
    if (mode === 'raw') setRawSql(prompt)
    else setQuestion(prompt)
    void handleSubmit(prompt, mode)
  }

  async function handleSubmit(q?: string, overrideMode?: QueryMode) {
    const mode = overrideMode ?? queryMode
    const queryText = mode === 'raw'
      ? (q ?? rawSql).trim()
      : (q ?? question).trim()
    if (!queryText) return
    const tooLong = mode === 'nl' ? questionTooLong(queryText) : null
    if (tooLong) {
      // Not sent, so the text stays in the field.
      toast.error('The question was not sent', tooLong)
      return
    }
    const id = `q${Date.now()}`
    setLoading(true)
    setRuns((prev) => [{ id, question: queryText, mode }, ...prev])
    if (mode === 'nl') setQuestion('')

    let res: Awaited<ReturnType<typeof apiFetch<QueryResult>>>
    if (mode === 'raw') {
      res = await apiFetch<QueryResult>('/v1/admin/query/raw', {
        method: 'POST',
        body: JSON.stringify({ sql: queryText }),
      })
    } else {
      res = await apiFetch<QueryResult>('/v1/admin/query', {
        method: 'POST',
        body: JSON.stringify({ question: queryText }),
      })
    }

    setLoading(false)
    if (res.ok && res.data) {
      setRuns((prev) =>
        prev.map((r) =>
          r.id === id ? { ...r, result: res.data, latencyMs: res.data?.latencyMs } : r,
        ),
      )
    } else {
      const e = describeApiError(res.error, mode === 'raw' ? 'SQL error' : 'Query failed')
      setRuns((prev) => prev.map((r) => (r.id === id ? { ...r, error: e.hint } : r)))
      toast.error(e.title, e.hint)
    }
    loadHistory()
    loadTeam()
    reloadStats()
  }

  async function confirmDeleteHistory() {
    if (!pendingDeleteHistory) return
    setDeletingHistory(true)
    const res = await apiFetch(`/v1/admin/query/history/${pendingDeleteHistory.id}`, {
      method: 'DELETE',
    })
    setDeletingHistory(false)
    setPendingDeleteHistory(null)
    if (res.ok) {
      toast.success('Query removed from history')
      loadHistory()
    } else {
      const e = describeApiError(res.error, 'Could not delete the query')
      toast.error(e.title, e.hint)
    }
  }

  async function toggleSaved(row: HistoryRow) {
    const next = !(row.is_saved ?? false)
    const res = await apiFetch(`/v1/admin/query/history/${row.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_saved: next }),
    })
    if (res.ok) {
      toast.success(next ? 'Pinned to Saved' : 'Unpinned from Saved')
      loadHistory()
      loadTeam()
    } else {
      const e = describeApiError(res.error, 'Could not update the query')
      toast.error(e.title, e.hint)
    }
  }

  // Save the most recent run by re-issuing the prompt's history row PATCH —
  // we need its id, which is in the history list. Match by prompt text on
  // the most recent row (race-safe enough: the user just ran it). If the
  // history list is still loading, fall back to a no-op + toast so the
  // affordance never lies.
  async function saveQuestion(prompt: string) {
    const match = history.find((h) => h.prompt === prompt)
    if (!match) {
      toast.error('Could not save', 'History row not found yet — try again in a moment.')
      return
    }
    if (match.is_saved) return
    await toggleSaved(match)
  }

  const saved = useMemo(() => history.filter((h) => h.is_saved), [history])
  const recent = useMemo(() => collapseRepeats(history.filter((h) => !h.is_saved)), [history])
  const sidebarTab: SidebarTab = sidebarChoice ?? defaultLibraryTab(saved.length, recent.length)

  usePublishPageContext({
    route: '/query',
    title: tabbedPageTitle('SQL query', activeTabMeta.label, activeTabMeta.id === QUERY_TABS[0].id),
    filters: { tab: activeTab, project_id: activeProjectId ?? undefined },
    criticalCount: stats.errors24h,
  })

  const tabOptions = useMemo(
    () => [
      {
        id: 'ask' as const,
        label: 'Ask',
        count: stats.runs24h > 0 ? stats.runs24h : undefined,
      },
      {
        id: 'history' as const,
        label: 'History',
        count: saved.length + recent.length > 0 ? saved.length + recent.length : undefined,
      },
      { id: 'schema' as const, label: 'Schema' },
    ],
    [stats.runs24h, saved.length, recent.length],
  )

  // Map prompt → boolean so a run card can render "Saved" once the row
  // exists in history. Keyed by prompt text because the run-card only
  // owns the question string, not the eventual history-row id.
  const isSavedPrompt = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const h of history) map.set(h.prompt, !!h.is_saved)
    return map
  }, [history])

  if (!activeProjectId) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-query">
        <PageHeaderBar
          title={copy?.title ?? 'SQL query'}

          helpTitle={copy?.help?.title ?? 'About SQL query'}
          helpWhatIsIt={
            copy?.help?.whatIsIt ??
            'Natural-language or raw SQL interface to approved bug tables — every run is sandboxed and logged.'
          }
          helpUseCases={copy?.help?.useCases ?? []}
          helpHowToUse={copy?.help?.howToUse ?? 'Use the Ask tab to run queries. History pins favorites. Schema lists approved tables.'}
        />
        <NoAppState purpose="ask questions about its bugs" />
      </div>
    )
  }

  if (statsLoading && !statsData) {
    return <PageState><TableSkeleton rows={5} columns={4} showFilters label="Loading query stats" /></PageState>
  }
  if (statsError) {
    return <PageState><PageLoadError error={statsError} code={statsErrorCode} onRetry={reloadAll} /></PageState>
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-query">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={
          <SegmentedControl
            appearance="tabs"
            value={activeTab}
            onChange={setActiveTab}
            options={tabOptions}
            ariaLabel="Query sections"
            size="sm"
          />
        }
        title={copy?.title ?? 'SQL query'}
        projectScope={stats.projectName ?? undefined}

        helpTitle={copy?.help?.title ?? 'About SQL query'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'Natural-language or raw SQL interface to approved bug tables — every run is sandboxed and logged.'
        }
        helpUseCases={copy?.help?.useCases ?? []}
        helpHowToUse={copy?.help?.howToUse ?? 'Use the Ask tab to run queries. History pins favorites. Schema lists approved tables.'}
      >
        {stats.errors24h > 0 || stats.runs24h > 0 ? (
          <Badge tone={stats.errors24h > 0 ? 'danger' : 'ok'}>
            {stats.errors24h > 0 ? `${stats.errors24h} failed today` : `${stats.runs24h} asked today`}
          </Badge>
        ) : null}
      </PageHeaderBar>
      </div>

      <PanelGroup>
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            show: stats.schemaDegraded || stats.errors24h > 0,
            children: (
              <QueryStatusBanner
                stats={stats}
                onTab={setActiveTab}
                onViewErrors={() => {
                  setActiveTab('history')
                  setSidebarTab('recent')
                }}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            children: (
              <QuerySnapshotStrip
                stats={stats}
                statsFetchedAt={statsFetchedAt}
                statsValidating={statsValidating}
                statLabels={copy?.statLabels}
              />
            ),
          },
        ]}
      />

      {activeTab === 'schema' && (
        <Card>
          <h2 className="mb-2 text-sm font-semibold text-fg">Approved tables</h2>
          <ContainedBlock tone="muted" className="mb-3">
            <p className="text-xs leading-relaxed text-fg-muted">
              Raw SQL mode accepts SELECT-only statements. Bind your project with <code className="text-brand">$1</code> — max 100 rows returned.
            </p>
          </ContainedBlock>
          <SchemaTableList className="rounded-sm border border-edge-subtle overflow-hidden" />
        </Card>
      )}

      {/* Developer details (endpoints, schema-cache health) used to be the only thing on an
          Overview tab; they belong with the schema they describe (round-2 review, 2026-11-18). */}
      {activeTab === 'schema' && (
        <QueryReadout
          stats={stats}
          fetchedAt={statsFetchedAt}
          isValidating={statsValidating}
        />
      )}

      {(activeTab === 'ask' || activeTab === 'history') && (
        <>
      {activeTab === 'ask' && (
      <>
      {/* ── Composer ─────────────────────────────────────────────────────── */}
      <Card>
        <div className="flex items-center justify-between gap-3 mb-3">
          <SegmentedControl<QueryMode>
            value={queryMode}
            onChange={(next) => {
              setQueryMode(next)
              if (next === 'raw') setTimeout(() => rawTextareaRef.current?.focus(), 0)
            }}
            size="sm"
            ariaLabel="Query composer mode"
            options={[
              { id: 'nl', label: 'Natural language' },
              { id: 'raw', label: 'Raw SQL' },
            ]}
          />
          {queryMode === 'raw' && (
            <Btn kind="open" glyph="down"
              variant="ghost"
              size="sm"
              onClick={() => setSchemaOpen((o) => !o)}
              aria-expanded={schemaOpen}
              className="text-xs inline-flex items-center gap-1 hover:-translate-y-0"
            >
              Schema
            </Btn>
          )}
        </div>

        {/* Schema reference — shown only in raw SQL mode */}
        {queryMode === 'raw' && schemaOpen && (
          <div className="mb-3 rounded-sm border border-edge-subtle bg-surface-raised/50 overflow-hidden">
            <div className="px-3 py-2 border-b border-edge-subtle/50 flex items-center justify-between">
              <span className="text-xs font-medium text-fg-secondary">Approved tables · <code className="text-brand">$1</code> = your project_id</span>
              <span className="text-xs text-fg-secondary">severity: critical=P0 high=P1 medium=P2 low=P3</span>
            </div>
            <SchemaTableList className="max-h-48 overflow-y-auto" />
          </div>
        )}

        <div className="flex flex-col gap-3" data-dav-anchor="query:act">
          {queryMode === 'nl' ? (
            <>
              <label htmlFor="query-composer" className="block text-xs font-medium text-fg-muted">
                Ask a question about your bug data
              </label>
              {/* Phone (2026-11-18): two rows beside the button clipped the placeholder behind
                  an inner scrollbar. Three rows, and the button drops under the field. */}
              <div className="flex flex-col gap-2 items-stretch sm:flex-row">
                <textarea
                  id="query-composer"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSubmit() }
                  }}
                  placeholder="e.g. How many P0/P1 reports landed this week vs last week?"
                  disabled={loading}
                  rows={3}
                  className="flex-1 min-w-0 bg-surface-raised border border-edge-subtle rounded-sm px-3 py-2.5 text-sm text-fg placeholder:text-fg-muted hover:border-edge focus-visible:outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50 disabled:cursor-not-allowed motion-safe:transition-opacity resize-y"
                  aria-label="Question composer"
                />
                <Btn kind="run"
                  onClick={() => handleSubmit()}
                  disabled={loading || !question.trim()}
                  loading={loading}
                  className="px-6 text-sm shrink-0 self-stretch"
                >
                  {loading ? 'Running…' : 'Ask'}
                </Btn>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs text-fg-secondary flex-wrap">
                <span className="inline-flex items-center gap-1.5">
                  <Kbd>↵</Kbd><span>to run</span>
                  <span className="opacity-40">·</span>
                  <span>Read-only · sandboxed · every query is logged</span>
                </span>
                {question.trim() && (
                  <Btn
                    variant="ghost"
                    size="sm"
                    onClick={() => setQuestion('')}
                    className="border-0 shadow-none px-0 py-0 text-xs text-fg-secondary hover:bg-transparent hover:-translate-y-0"
                  >
                    Clear
                  </Btn>
                )}
              </div>
            </>
          ) : (
            <>
              <label htmlFor="raw-sql-composer" className="block text-xs font-medium text-fg-muted">
                Write SQL directly — use <code className="text-brand">$1</code> for your project_id
              </label>
              <div className="flex gap-2 items-stretch">
                <textarea
                  id="raw-sql-composer"
                  ref={rawTextareaRef}
                  value={rawSql}
                  onChange={(e) => setRawSql(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); handleSubmit() }
                  }}
                  disabled={loading}
                  rows={6}
                  spellCheck={false}
                  className="flex-1 min-w-0 bg-surface-raised border border-edge-subtle rounded-sm px-3 py-2.5 text-sm text-fg font-mono placeholder:text-fg-muted hover:border-edge focus-visible:outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50 disabled:cursor-not-allowed motion-safe:transition-opacity resize-y"
                  aria-label="Raw SQL composer"
                />
                <Btn kind="run"
                  onClick={() => handleSubmit()}
                  disabled={loading || !rawSql.trim()}
                  loading={loading}
                  className="px-6 text-sm shrink-0 self-stretch"
                >
                  {loading ? 'Running…' : 'Run'}
                </Btn>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs text-fg-secondary flex-wrap">
                <span className="inline-flex items-center gap-1.5">
                  <Kbd>⌘↵</Kbd><span>to run</span>
                  <span className="opacity-40">·</span>
                  <span>SELECT only · $1 = project_id · max 100 rows · every query is logged</span>
                </span>
                <Btn
                  variant="ghost"
                  size="sm"
                  onClick={() => setRawSql(RAW_SQL_TEMPLATE)}
                  className="border-0 shadow-none px-0 py-0 text-xs text-fg-secondary hover:bg-transparent hover:-translate-y-0"
                >
                  Reset template
                </Btn>
              </div>
            </>
          )}
        </div>

        {/* Quick-fire suggestion chips: NL mode, and only once the prompt
            library below has made way for results. On an empty page both
            listed the same questions (console sweep, 2026-10-28). */}
        {queryMode === 'nl' && runs.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-3 pt-3 border-t border-edge-subtle/50">
            {PROMPT_CATEGORIES.flatMap((c) => c.prompts)
              .slice(0, 5)
              .map((p) => (
                <Btn
                  key={p.prompt}
                  variant="ghost"
                  size="sm"
                  onClick={() => { setQuestion(p.prompt); handleSubmit(p.prompt, 'nl') }}
                  disabled={loading}
                  className="text-xs px-2.5 py-1 hover:-translate-y-0"
                >
                  {p.prompt.length > 48 ? p.prompt.slice(0, 48) + '…' : p.prompt}
                </Btn>
              ))}
          </div>
        )}
      </Card>
      </>
      )}

      {/* The Library lives on History only: on Ask it was a second copy of the History tab beside an
          empty page (round 3). */}
      <div className="grid gap-3">
        {activeTab === 'ask' && (
        <div className="space-y-3 min-w-0">
          {/* Run results — live results push down, prompt library hides when runs exist */}
          {runs.length > 0 ? (
            <div className="space-y-2">
              {runs.map((run) => {
                const alreadySaved = run.mode === 'nl' && (isSavedPrompt.get(run.question) ?? false)
                const rowCount = run.result?.results?.length ?? run.result?.rowCount ?? 0
                return (
                  <Card key={run.id} className="space-y-2">
                    {/* Header row */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 mb-0.5">
                          {run.mode === 'raw' && (
                            <Badge tone="warn">SQL</Badge>
                          )}
                          <p className="text-sm text-fg font-medium break-words line-clamp-3">
                            {run.question}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {run.latencyMs != null && (
                          <Badge title={run.mode === 'raw' ? 'Query latency' : 'LLM + SQL latency'}>
                            {run.latencyMs}ms
                          </Badge>
                        )}
                        {run.result && run.mode === 'nl' && (
                          <Tooltip content={alreadySaved ? 'Already in Saved' : 'Pin to Saved'} side="left">
                            <Btn
                              variant="ghost"
                              size="sm"
                              onClick={() => void saveQuestion(run.question)}
                              disabled={alreadySaved}
                              aria-label={alreadySaved ? 'Saved already' : 'Pin to Saved'}
                            >
                              {alreadySaved ? 'Saved' : 'Pin'}
                            </Btn>
                          </Tooltip>
                        )}
                        {run.result && (
                          <Btn kind="run" variant="ghost" size="sm" onClick={() => handleSubmit(run.question, run.mode)} disabled={loading}>
                            Rerun
                          </Btn>
                        )}
                      </div>
                    </div>

                    {/* Loading */}
                    {!run.result && !run.error && (
                      <Loading text={run.mode === 'raw' ? 'Running SQL…' : 'Generating SQL and running…'} />
                    )}

                    {/* Error */}
                    {run.error && (
                      <ContainedBlock tone="warn">
                        <p className="text-xs text-danger">
                          <strong>Error.</strong> {run.error}
                        </p>
                      </ContainedBlock>
                    )}

                    {/* Success */}
                    {run.result && (
                      <>
                        {/* NL summary — prominent answer. A model wrote it: EU AI Act Art. 50 line + mark. */}
                        {run.mode === 'nl' && (run.result.summary || run.result.explanation) && (
                          <div className="space-y-1" data-testid="query-ai-answer" {...AI_ATTR}>
                            <AiPanelNotice />
                            {run.result.summary && (
                              <p className="text-sm text-fg leading-relaxed font-medium">{run.result.summary}</p>
                            )}
                            {run.result.explanation && (
                              <InlineProof className="italic">{run.result.explanation}</InlineProof>
                            )}
                          </div>
                        )}

                        {/* Results table (shown before SQL so users see data first) */}
                        {rowCount > 0 && (
                          <div className="overflow-hidden border-t border-rule-subtle">
                            <QueryResultsTable rows={run.result.results} />
                            <div className="flex items-center justify-between gap-2 border-t border-rule-subtle py-1.5">
                              <SignalChip tone="neutral">
                                {rowCount} row{rowCount === 1 ? '' : 's'}
                              </SignalChip>
                            </div>
                          </div>
                        )}
                        {rowCount === 0 && !run.error && (
                          <EmptySectionMessage
                            text="Query ran successfully but returned 0 rows."
                            hint="Check your filters or date range."
                          />
                        )}

                        {/* SQL block — collapsible, open by default in raw mode */}
                        <div className="relative">
                          <details className="group/sql" open={run.mode === 'raw'}>
                            <summary className="flex min-h-8 items-center py-1.5 cursor-pointer select-none">
                              <span className="inline-flex items-center gap-1 text-xs text-fg-secondary">
                                <IconChevronDown size={12} className="-rotate-90 group-open/sql:rotate-0" />
                                SQL
                              </span>
                            </summary>
                            <pre className="mushi-code-block mushi-code-body px-3 py-2.5 text-xs font-mono overflow-x-auto whitespace-pre-wrap border-t border-code-surface-border max-h-56 leading-relaxed">
                              {run.result.sql}
                            </pre>
                          </details>
                          {/* Beside the fold's heading, not in it: a button inside a <summary> is a control in a control. */}
                          <div className="absolute right-0 top-0 flex h-8 items-center">
                            <QueryCopyButton value={run.result.sql} label="Copy SQL" />
                          </div>
                        </div>
                      </>
                    )}
                  </Card>
                )
              })}
            </div>
          ) : (
            queryMode === 'nl' ? (
              <QueryPromptLibrary
                onInsert={(p) => setQuestion(p)}
                onRun={(p) => { setQuestion(p); handleSubmit(p, 'nl') }}
              />
            ) : (
              <ContainedBlock tone="muted" className="py-4 text-center">
                <p className="text-xs italic text-fg-muted">
                  Write a SQL query above and press <Kbd>⌘↵</Kbd> or click Run.
                </p>
              </ContainedBlock>
            )
          )}
        </div>
        )}

        {activeTab === 'history' && (
        <div className="space-y-3">
          <Section title="Library">
            {/* Only the lists that hold something, and the one open; packed left, not spread across 1440 (round 3). */}
            <SegmentedControl<SidebarTab>
              value={sidebarTab}
              onChange={setSidebarTab}
              ariaLabel="Switch between saved, recent, and team queries"
              size="sm"
              options={(
                [
                  { id: 'saved', label: 'Saved', count: saved.length },
                  { id: 'recent', label: 'Recent', count: recent.length },
                  { id: 'team', label: 'Team', count: team.length },
                ] as Array<{ id: SidebarTab; label: string; count: number }>
              ).filter((o) => o.count > 0 || o.id === sidebarTab)}
            />

            <div className="mt-2">
              {sidebarTab === 'saved' && (
                <>
                  {historyLoading ? (
                    <ul className="space-y-1.5" aria-busy="true" aria-label="Loading saved">
                      {Array.from({ length: 3 }).map((_, i) => (
                        <li key={i} className="space-y-1">
                          <Skeleton className="h-3 w-full" /><Skeleton className="h-2 w-1/3" />
                        </li>
                      ))}
                    </ul>
                  ) : saved.length === 0 ? (
                    <LibraryEmpty
                      text="No saved queries yet"
                      hint="Pin a query and it shows up here to run again."
                    />
                  ) : (
                    <ul className="divide-y divide-rule-subtle" data-dav-anchor="query:decide">
                      {saved.map((h) => (
                        <HistoryItem key={h.id} row={h} onRerun={() => rerunFromLibrary(h.prompt, h.mode ?? 'nl')} onToggleSave={() => toggleSaved(h)} onDelete={() => setPendingDeleteHistory(h)} />
                      ))}
                    </ul>
                  )}
                </>
              )}

              {sidebarTab === 'recent' && (
                <>
                  {historyLoading ? (
                    <ul className="space-y-1.5" aria-busy="true" aria-label="Loading recent">
                      {Array.from({ length: 4 }).map((_, i) => (
                        <li key={i} className="space-y-1">
                          <Skeleton className="h-3 w-full" /><Skeleton className="h-2 w-1/3" />
                        </li>
                      ))}
                    </ul>
                  ) : historyError ? (
                    <PageLoadError error={historyError} code={historyErrorCode} resource="query history" onRetry={loadHistory} />
                  ) : recent.length === 0 ? (
                    <LibraryEmpty
                      text="No recent queries"
                      hint="Ask a question — the prompt + row count land here."
                    />
                  ) : (
                    // The page scrolls, not a box (round 3).
                    <ul className="divide-y divide-rule-subtle" data-dav-anchor="query:verify">
                      {recent.map((h) => (
                        <HistoryItem key={h.id} row={h} onRerun={() => rerunFromLibrary(h.prompt, h.mode ?? 'nl')} onToggleSave={() => toggleSaved(h)} onDelete={() => setPendingDeleteHistory(h)} />
                      ))}
                    </ul>
                  )}
                </>
              )}

              {sidebarTab === 'team' && (
                <>
                  {teamLoading ? (
                    <ul className="space-y-1.5" aria-busy="true" aria-label="Loading team queries">
                      {Array.from({ length: 3 }).map((_, i) => (
                        <li key={i} className="space-y-1">
                          <Skeleton className="h-3 w-full" /><Skeleton className="h-2 w-1/3" />
                        </li>
                      ))}
                    </ul>
                  ) : teamError ? (
                    <PageLoadError error={teamError} code={teamErrorCode} resource="team queries" onRetry={loadTeam} />
                  ) : team.length === 0 ? (
                    <LibraryEmpty
                      text="No team queries shared"
                      hint="When a teammate pins a query in their console it shows up here."
                    />
                  ) : (
                    <ul className="divide-y divide-rule-subtle">
                      {team.map((row) => (
                        <TeamItem key={row.id} row={row} onRerun={() => rerunFromLibrary(row.prompt, row.mode ?? 'nl')} />
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          </Section>
        </div>
        )}
      </div>
      </>
      )}

      </PanelGroup>

      {pendingDeleteHistory && (
        <ConfirmDialog confirmKind="destructive"
          title="Remove this query from history?"
          body={
            pendingDeleteHistory.is_saved
              ? 'This query is in your saved list. Removing it deletes both the saved bookmark and the run history. The original results are not stored — re-run to fetch them again.'
              : 'The history entry and its results will be deleted. Saved queries are not affected. You can always paste the prompt back in to re-run it.'
          }
          confirmLabel="Remove"
          cancelLabel="Keep"
          tone="danger"
          loading={deletingHistory}
          onConfirm={() => void confirmDeleteHistory()}
          onCancel={() => {
            if (!deletingHistory) setPendingDeleteHistory(null)
          }}
        />
      )}
    </div>
  )
}

/**
 * The approved tables. A fixed 7rem name column let "classification_evaluations" print over
 * its own column list (round-2 review, 2026-11-18): the name now gets its own line on a phone
 * and a column sized to the longest name from `sm` up, and long names wrap instead of
 * overflowing.
 */
function SchemaTableList({ className = '' }: { className?: string }) {
  return (
    <ul className={`divide-y divide-edge-subtle/30 ${className}`} data-testid="query-schema-tables">
      {SCHEMA_REFERENCE.map((t) => (
        // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
        <li key={t.table} className="grid grid-cols-1 gap-x-4 gap-y-0.5 px-3 py-2 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] items-start">
          <code className="min-w-0 break-all text-xs font-mono font-medium text-brand">{t.table}</code>
          <span className="min-w-0 break-words text-xs text-fg-secondary leading-relaxed">
            {t.columns}
            {t.note ? <span className="block font-sans text-info-foreground mt-0.5">{t.note}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** The Library's empty line: plain text, not a dashed card inside the Library card (2026-11-18). */
function LibraryEmpty({ text, hint }: { text: string; hint: string }) {
  return (
    <p className="py-1 text-xs text-fg-muted" data-testid="query-library-empty">
      {text}. <span className="text-fg-secondary">{hint}</span>
    </p>
  )
}
