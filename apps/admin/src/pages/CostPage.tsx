/**
 * FILE: apps/admin/src/pages/CostPage.tsx
 * PURPOSE: LLM cost discipline console — spend health banner, KPI strip,
 *          URL-driven tabs (Overview / Breakdown / Raw log).
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useMemo } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { usePageCopy } from '../lib/copy'
import { usePageData } from '../lib/usePageData'
import { usePublishPageContext } from '../lib/pageContext'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PageLoadError } from '../components/PageLoadError'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageState } from '../components/PageState'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Section, SegmentedControl, Btn } from '../components/ui'
import { NumbersUnread } from '../components/ui/numbers-unread'
import { PanelGroup } from '../components/ui/page-layout'
import { EmptySectionMessage } from '../components/report-detail/ReportClassification'
import { buildDailySpendSeries } from '../components/cost/dailySpendSeries'
import { DailySpendChart, UnpricedLine } from '../components/cost/DailySpendChart'
import { spendByTask } from '../components/cost/spendByTask'
import { BudgetForecastCard } from '../components/cost/BudgetForecastCard'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useReadTimedOut } from '../lib/ciReadTimeout'
import { CiNotChecked } from '../components/ci/CiNotChecked'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { CostRawLogTable } from '../components/cost/CostRawLogTable'
import { CostStatusBanner } from '../components/cost/CostStatusBanner'
import { CostStageGuide } from '../components/cost/CostStageGuide'
import { CostSnapshotStrip } from '../components/cost/CostSnapshotStrip'
import { CostReadout } from '../components/cost/CostReadout'
import { CostUnpricedPanel } from '../components/cost/CostUnpricedPanel'
import { CostVendorCheck } from '../components/cost/CostVendorCheck'
import { AiStagesPanel } from '../components/cost/AiStagesPanel'
import {
  EMPTY_COST_STATS,
  type CostStats,
  type CostTabId,
  type SummaryRow,
} from '../components/cost/types'
import { SpendList, TaskName } from '../components/cost/SpendList'
import { formatSpendUsd, usesPlatformKeysOnly } from '../lib/costView'

const TABS: Array<{ id: CostTabId; label: string; description: string }> = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Daily trend, month-to-date spend, and quick health signals.',
  },
  {
    id: 'breakdown',
    label: 'Breakdown',
    description: 'Roll up spend by edge function (operation) and provider model.',
  },
  {
    id: 'stages',
    label: 'AI stages',
    description: 'Which model runs each AI task, where, and at what cost and speed.',
  },
  {
    id: 'log',
    label: 'Raw log',
    description: 'Every AI call, one per row: search, sort and check each one.',
  },
]

function isTabId(value: string | null): value is CostTabId {
  return TABS.some((t) => t.id === value)
}

function listRows<T>(payload: T[] | null | undefined): T[] {
  return Array.isArray(payload) ? payload : []
}

/** One money format on the page: 4 decimals (review 2026-11-18). */
const fmtSpend = formatSpendUsd

export function CostPage() {
  const copy = usePageCopy('/cost')
  const activeProjectId = useActiveProjectId()
  const [searchParams, setSearchParams] = useSearchParams()

  const param = searchParams.get('tab')
  const active: CostTabId = isTabId(param) ? param : 'overview'
  const activeMeta = TABS.find((t) => t.id === active) ?? TABS[0]

  const statsPath = activeProjectId
    ? `/v1/admin/costs/stats?project_id=${activeProjectId}`
    : null
  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    errorCode: statsErrorCode,
    reload: reloadStats,
    lastFetchedAt,
    isValidating,
  } = usePageData<CostStats>(statsPath)
  const stats = statsData ?? EMPTY_COST_STATS
  // Never an endless skeleton (2026-11-19: Team → AI spend sat on it at 1440): after 20 s the
  // read says "not checked" with one Retry.
  const statsWait = useReadTimedOut(statsLoading && !statsData)

  const summaryPath = activeProjectId
    ? `/v1/admin/costs/summary?project_id=${activeProjectId}`
    : null
  const { data: summaryData, loading: summaryLoading, error: summaryError, reload: reloadSummary } =
    usePageData<SummaryRow[]>(summaryPath, { deps: [activeProjectId] })

  const summary = listRows(summaryData)

  const reloadAll = useCallback(() => {
    reloadStats()
    reloadSummary()
  }, [reloadStats, reloadSummary])

  // Every model call wrote a realtime event to every open Spend page (P1.10, prod on Small
  // compute). Spend is read, not watched: it refreshes when you come back to the tab.
  useEffect(() => {
    window.addEventListener('focus', reloadAll)
    return () => window.removeEventListener('focus', reloadAll)
  }, [reloadAll])

  const setActive = useCallback(
    (id: CostTabId) => {
      const next = new URLSearchParams(searchParams)
      if (id === 'overview') next.delete('tab')
      else next.set('tab', id)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  /** One task's calls in the raw log, the most expensive first. */
  const openTask = useCallback((operation: string) => {
    const next = new URLSearchParams(searchParams)
    for (const key of ['log_status', 'log_since', 'log_page', 'log_order']) next.delete(key)
    next.set('tab', 'log')
    next.set('log_q', operation)
    next.set('log_sort', 'cost_usd')
    setSearchParams(next, { preventScrollReset: true })
  }, [searchParams, setSearchParams])

  // "N failed calls in 24h → View failures" lands on exactly those rows.
  const viewFailures = useCallback(() => {
    const next = new URLSearchParams(searchParams)
    next.set('tab', 'log')
    next.set('log_status', 'failed')
    next.set('log_since', '24h')
    next.delete('log_page')
    setSearchParams(next, { replace: true, preventScrollReset: true })
  }, [searchParams, setSearchParams])

  const { byOp, byModel, dailySeries } = useMemo(() => {
    const op: Record<string, number> = {}
    const model: Record<string, number> = {}
    const day: Record<string, number> = {}

    for (const s of summary) {
      const cost = Number(s.total_cost_usd)
      op[s.operation] = (op[s.operation] ?? 0) + cost
      model[s.model] = (model[s.model] ?? 0) + cost
      const dayKey = s.day?.slice(0, 10) ?? 'unknown'
      if (dayKey !== 'unknown') day[dayKey] = (day[dayKey] ?? 0) + cost
    }

    return {
      byOp: op,
      byModel: model,
      dailySeries: buildDailySpendSeries(day),
    }
  }, [summary])

  const spend = useMemo(() => spendByTask(summary), [summary])

  const criticalCount =
    (stats.totalCalls === 0 ? 1 : 0) +
    (stats.spendSpike24h ? 1 : 0) +
    stats.failedCalls24h +
    (usesPlatformKeysOnly(stats) ? 1 : 0)

  usePublishPageContext({
    route: '/cost',
    title: `${activeMeta.label} · LLM Cost`,
    summary: activeMeta.description,
    filters: { tab: active, project_id: activeProjectId ?? undefined },
    criticalCount,
  })

  const tabOptions = useMemo(
    () => [
      { id: 'overview' as const, label: copy?.tabLabels?.overview ?? 'Overview' },
      // No counts on the tabs: "Breakdown 10" / "Raw log 65" repeated the
      // Operations and Total logged tiles right above (review 2026-11-18).
      { id: 'breakdown' as const, label: copy?.tabLabels?.breakdown ?? 'Breakdown' },
      { id: 'log' as const, label: copy?.tabLabels?.log ?? 'Raw log' },
    ],
    [copy?.tabLabels],
  )

  if (!activeProjectId) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-cost">
        <PageHeaderBar
          title={copy?.title ?? 'AI spend'}

          helpTitle={copy?.help?.title ?? 'About AI cost tracking'}
          helpWhatIsIt={
            copy?.help?.whatIsIt ??
            'Every AI call Mushi Mushi makes for your app is logged with its size and cost. Older cost records, from before each call was logged, are in the totals.'
          }
          helpUseCases={
            copy?.help?.useCases ?? [
              'Audit which edge function is spending the most',
              'Compare costs across models',
              'Spot a runaway cron from the daily trend',
            ]
          }
          helpHowToUse={
            copy?.help?.howToUse ??
            'Overview shows trend + health. Breakdown groups by operation/model. Raw log lets you search individual calls. Add BYOK in Settings to bill your own AI key.'
          }
        />
        <NoAppState purpose="see its AI spend" />
      </div>
    )
  }

  if (statsLoading && !statsData) {
    if (statsWait.timedOut) {
      return (
        <CiNotChecked
          what="AI spend"
          testId="cost-not-checked"
          onRetry={() => {
            statsWait.restart()
            reloadAll()
          }}
        />
      )
    }
    // In words too: with thousands of calls the sums can take a second or two.
    return (
      <PageState>
        <p className="mb-3 text-sm text-fg-secondary" aria-hidden="true">Adding up the AI calls…</p>
        <PanelSkeleton rows={6} label="Adding up the AI calls" />
      </PageState>
    )
  }
  if (statsError) {
    return <PageState><PageLoadError error={statsError} code={statsErrorCode} onRetry={reloadAll} /></PageState>
  }

  return (
    <div className="space-y-4" data-testid="mushi-page-cost">
      <PageHeaderBar
        title={copy?.title ?? 'AI spend'}
        projectScope={stats.projectName ?? undefined}
        helpExtra={<CostStageGuide topPriority={stats.topPriority} topOperation={stats.topOperation} />}
        helpTitle={copy?.help?.title ?? 'About AI cost tracking'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'Every AI call Mushi Mushi makes for your app is logged with its size and cost. Older cost records, from before each call was logged, are in the totals.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Audit which edge function is spending the most',
            'Compare costs across models',
            'Spot a runaway cron from the daily trend',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'Overview shows trend + health. Breakdown groups by operation/model. Raw log lets you search individual calls. Add BYOK in Settings to bill your own AI key.'
        }
      />

      <PanelGroup>
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            children: (
              <CostStatusBanner
                stats={stats}
                onTab={setActive}
                onViewFailures={viewFailures}
              />
            ),
          },
        ]}
      />

      <SegmentedControl appearance="tabs"
      value={active}
      onChange={setActive}
      options={tabOptions}
      ariaLabel="LLM cost sections"
      size="sm"
    />

      <div
        role="tabpanel"
        id={`cost-panel-${active}`}
        aria-labelledby={`cost-tab-${active}`}
      >
        {active === 'overview' && (
          <PanelGroup>
            <Section title="AI spend each day">
              {summaryError ? (
                <NumbersUnread what="what each task cost" failed onRetry={reloadSummary} />
              ) : !summaryData && summaryLoading ? (
                <TableSkeleton rows={3} />
              ) : spend.top ? (
                <DailySpendChart spend={spend} onOpenTask={openTask} onOpenUnpriced={() => setActive('breakdown')} />
              ) : spend.unpricedCalls > 0 ? (
                <UnpricedLine calls={spend.unpricedCalls} onOpen={() => setActive('breakdown')} alone />
              ) : (
                <div className="space-y-3">
                  <EmptySectionMessage
                    text="No AI spend in the last 14 days."
                    hint="Send a report or run a Health smoke test: each AI call it makes is logged here."
                  />
                  <Btn kind="open" to="/health" size="sm" variant="ghost">Open Mushi Mushi health</Btn>
                </div>
              )}
            </Section>
            <CostSnapshotStrip
              stats={stats}
              fetchedAt={lastFetchedAt}
              isValidating={isValidating}
              sectionTitle={copy?.sections?.snapshot ?? 'Spend snapshot'}
              statLabels={copy?.statLabels}
            />
            {!summaryError && dailySeries.activeDays > 0 && (
              <BudgetForecastCard
                projectId={activeProjectId}
                series={dailySeries}
                fmtSpend={fmtSpend}
                spendMonthUsd={stats.spendMonthUsd}
                unpricedEstimate={{ usd: stats.budgetEstimateUsd ?? 0, calls: stats.budgetEstimateCalls ?? 0 }}
              />
            )}
            <CostVendorCheck projectId={activeProjectId} />
            <CostReadout projectId={activeProjectId} />
          </PanelGroup>
        )}

        {active === 'breakdown' && (
          <PanelGroup>
            <div className="@container">
            <div className="grid grid-cols-1 gap-x-8 gap-y-4 @3xl:grid-cols-2" data-first-section="">
              <Section title="By task">
                <SpendList
                  what="what each task cost"
                  totals={byOp}
                  unread={{ loading: summaryLoading && !summaryData, failed: Boolean(summaryError), onRetry: reloadSummary }}
                  empty="Tasks appear here once an AI call is made."
                  name={(op) => <TaskName operation={op} />}
                />
              </Section>
              <Section title="By model">
                <SpendList
                  what="what each model cost"
                  totals={byModel}
                  unread={{ loading: summaryLoading && !summaryData, failed: Boolean(summaryError), onRetry: reloadSummary }}
                  empty="Models appear here once an AI call is made."
                  name={(model) => model}
                />
              </Section>
            </div>
            </div>
            <CostUnpricedPanel stats={stats} projectId={activeProjectId} onPriced={reloadAll} />
          </PanelGroup>
        )}

        {active === 'stages' && activeProjectId && <AiStagesPanel projectId={activeProjectId} />}

        {active === 'log' && activeProjectId && (
          <Section title="Every AI call" hint="One row per AI call. A search also finds the older cost records, from before each call was logged.">
            <CostRawLogTable projectId={activeProjectId} />
          </Section>
        )}
      </div>
      </PanelGroup>
    </div>
  )
}
