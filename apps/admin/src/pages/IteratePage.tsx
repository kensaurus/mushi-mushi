/**
 * FILE: apps/admin/src/pages/IteratePage.tsx
 * PURPOSE: One line with the next step, then the runs (or the form for a new one), then the readout.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { pdcaRunsFromEnvelope, type PdcaRunsEnvelope } from '../lib/pdcaRuns'
import { useRealtimeReload } from '../lib/realtime'
import { usePublishPageContext } from '../lib/pageContext'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useEntitlements } from '../lib/useEntitlements'
import { usePageCopy } from '../lib/copy'
import { useToast } from '../lib/toast'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { PageState } from '../components/PageState'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Section, SegmentedControl, PanelGroup } from '../components/ui'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { IterateSnapshotStrip } from '../components/iterate/IterateSnapshotStrip'
import { IterateReadout } from '../components/iterate/IterateReadout'
import { PdcaRunTable } from '../components/iterate/PdcaRunTable'
import { NewRunForm } from '../components/iterate/NewRunForm'
import { PdcaRunDrawer } from '../components/iterate/PdcaRunDrawer'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { PageLoadError } from '../components/PageLoadError'
import { ListPager } from '../components/ListPager'
import type { PdcaRun } from '../components/iterate/types'
import {
  EMPTY_ITERATE_STATS,
  type IterateStats,
  type IterateTabId,
} from '../components/iterate/IterateStatsTypes'
import { MIN_BACKGROUND_REFRESH_MS, tabVisible } from '../lib/useFocusRefresh'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'

const TABS: Array<{ id: IterateTabId; label: string; description: string }> = [
  {
    id: 'runs',
    label: 'Runs',
    description: 'All producer/critic loops — Trigger queued runs, abort active ones, open detail drawer.',
  },
  {
    id: 'new',
    label: 'New Run',
    description: 'Queue a target URL with critic persona, score target, and iteration cap.',
  },
]

/** Runs per page on the Runs tab (the list route allows up to 100). */
const RUNS_PAGE_SIZE = 50

/** No tab, and `?tab=overview` from old links, open the runs. */
function resolveIterateTab(value: string | null): IterateTabId {
  return value === 'new' ? 'new' : 'runs'
}

export function IteratePage() {
  const copy = usePageCopy('/iterate')
  const [searchParams, setSearchParams] = useSearchParams()
  const { canEditProject } = useEntitlements()
  // A viewer cannot start a run, so a link to New Run opens the runs.
  const activeTab = canEditProject ? resolveIterateTab(searchParams.get('tab')) : 'runs'

  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null
  const toast = useToast()

  const [selectedRun, setSelectedRun] = useState<PdcaRun | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [runsPage, setRunsPage] = useState(1)
  // Abort is irreversible: it goes through a confirm dialog (console QA 21).
  const [abortTarget, setAbortTarget] = useState<PdcaRun | null>(null)
  // Runs with a Trigger or Abort request in flight, so a second click cannot
  // queue a second paid runner call.
  const [busyRunIds, setBusyRunIds] = useState<ReadonlySet<string>>(new Set())
  const markBusy = useCallback((id: string, busy: boolean) => {
    setBusyRunIds((prev) => {
      const next = new Set(prev)
      if (busy) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<IterateStats>('/v1/admin/pdca/stats')
  const stats = { ...EMPTY_ITERATE_STATS, ...statsData }

  const listPath =
    activeProjectId && activeTab === 'runs'
      ? `/v1/admin/pdca?project_id=${activeProjectId}&limit=${RUNS_PAGE_SIZE}&page=${runsPage}`
      : null

  const {
    data: runs,
    loading: runsLoading,
    error: runsError,
    reload: reloadRuns,
    isValidating: runsValidating,
  } = usePageData<PdcaRunsEnvelope<PdcaRun>>(listPath, { deps: [activeProjectId, activeTab] })

  // The list route is flat-paginated and coerceApiResult re-nests it under
  // `data.data`. Reading the hook value as an array threw
  // `runs.filter is not a function` on every Runs-tab visit and, via the
  // route boundary, blanked the whole console (2026-09-23).
  const runsEnvelope = pdcaRunsFromEnvelope(runs)
  const runList = runsEnvelope.runs
  const runsTotal = runsEnvelope.total ?? runList.length
  // No runs yet: the status block's "Start a run" is the one way in, so the header button and
  // the Runs | New Run tab bar would repeat it; both come back once a run exists or New Run is open.
  const noRunsFirstStep = (runsTotal === 0 && activeTab === 'runs') && !runsLoading

  useEffect(() => {
    setRunsPage(1)
  }, [activeProjectId])
  const activeRuns = runList.filter((r) => r.status === 'running' || r.status === 'queued')

  // Newest first on the server: the last queued one has waited longest.
  const nextQueued = runList.filter((r) => r.status === 'queued').at(-1) ?? null

  const reloadAll = useCallback(() => {
    reloadStats()
    reloadRuns()
  }, [reloadStats, reloadRuns])

  // pdca_iterations has no project_id column: it stays unfiltered (housekeeping P1.10).
  useRealtimeReload(['pdca_runs', { table: 'pdca_iterations' }], reloadAll, { projectId: activeProjectId })

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  useEffect(() => {
    const hasActive = stats.running + stats.queued > 0 || activeRuns.length > 0
    if (hasActive && !pollRef.current) {
      // Realtime above already reloads on every run change; this is the backstop (MB-089).
      pollRef.current = setInterval(() => {
        if (tabVisible()) reloadAll()
      }, MIN_BACKGROUND_REFRESH_MS)
    } else if (!hasActive && pollRef.current) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current)
        pollRef.current = null
      }
    }
  }, [stats.running, stats.queued, activeRuns.length, reloadAll])

  const setActiveTab = useCallback(
    (tab: IterateTabId) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        if (tab === 'runs') next.delete('tab')
        else next.set('tab', tab)
        return next
      })
    },
    [setSearchParams],
  )

  usePublishPageContext({
    route: '/iterate',
    title: projectName ? `Draft and review rounds · ${projectName}` : 'Draft and review rounds',
    summary: !statsData
      // Not read (yet): nothing is known, and "none" would be a claim.
      ? statsLoading ? 'Loading improvement runs…' : undefined
      : stats.running + stats.queued > 0
        ? `${stats.running + stats.queued} round${stats.running + stats.queued === 1 ? '' : 's'} running now`
        : stats.total === 0
          ? 'No rounds yet'
          : `${stats.succeeded} ${stats.succeeded === 1 ? 'round' : 'rounds'} finished${stats.typicalScore != null ? `, typical score ${stats.typicalScore} of 10` : ''}`,
    criticalCount: stats.running + stats.queued,
  })

  const tabOptions = useMemo(
    () =>
      TABS.filter((t) => canEditProject || t.id !== 'new').map((t) => ({
        id: t.id,
        label: copy?.tabLabels?.[t.id] ?? t.label,
        count:
          t.id === 'runs' && stats.total > 0
            ? stats.total
            : t.id === 'runs' && stats.queued + stats.running > 0
              ? stats.queued + stats.running
              : undefined,
      })),
    [canEditProject, copy?.tabLabels, stats.total, stats.queued, stats.running],
  )

  const openDetail = useCallback(
    async (run: PdcaRun) => {
      const res = await apiFetch<PdcaRun>(`/v1/admin/pdca/${run.id}`)
      if (res.ok && res.data) {
        setSelectedRun(res.data)
        setDrawerOpen(true)
      } else {
        toast.error('Failed to load run', res.error?.message)
      }
    },
    [toast],
  )

  // After Abort or Trigger the open drawer must show the new state, not the
  // one it opened with (console QA 21: it kept "Running" and an enabled Abort).
  const refetchRun = useCallback(async (runId: string) => {
    const res = await apiFetch<PdcaRun>(`/v1/admin/pdca/${runId}`, { cache: 'no-store' })
    if (res.ok && res.data) setSelectedRun((cur) => (cur?.id === runId ? res.data! : cur))
  }, [])

  const requestAbort = useCallback(
    (runId: string) => {
      const run = runList.find((r) => r.id === runId) ?? (selectedRun?.id === runId ? selectedRun : null)
      if (run) setAbortTarget(run)
    },
    [runList, selectedRun],
  )

  const abortRun = useCallback(
    async (runId: string) => {
      markBusy(runId, true)
      try {
        const res = await apiFetch(`/v1/admin/pdca/${runId}`, { method: 'DELETE' })
        if (!res.ok) {
          toast.error("Couldn't abort this run", res.error?.message ?? 'Try again in a moment.')
          return
        }
        toast.success('Run aborted', 'No more iterations will start.')
        reloadAll()
        await refetchRun(runId)
      } finally {
        markBusy(runId, false)
        setAbortTarget(null)
      }
    },
    [markBusy, refetchRun, reloadAll, toast],
  )

  const triggerRun = useCallback(
    async (runId: string) => {
      if (busyRunIds.has(runId)) return
      markBusy(runId, true)
      try {
        const res = await apiFetch(`/v1/admin/pdca/${runId}/trigger`, { method: 'POST' })
        if (res.ok) {
          toast.success('Runner started', 'The first iteration is on its way.')
        } else {
          toast.error("Couldn't start this run", res.error?.message ?? 'Try again in a moment.')
        }
        reloadAll()
        await refetchRun(runId)
      } finally {
        markBusy(runId, false)
      }
    },
    [busyRunIds, markBusy, refetchRun, reloadAll, toast],
  )

  const refreshSelectedRun = useCallback(async () => {
    if (!selectedRun) return
    await refetchRun(selectedRun.id)
  }, [refetchRun, selectedRun])

  if (statsLoading && !statsData) {
    return <PageState><PanelSkeleton label="Loading the improvement runs" inCard={false} /></PageState>
  }

  if (statsError) {
    return <PageState><PageLoadError error={statsError} resource="improvement runs" onRetry={reloadStats} /></PageState>
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-iterate">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={noRunsFirstStep ? null : (
          <SegmentedControl<IterateTabId> appearance="tabs" size="sm" scrollable ariaLabel="Improvement run sections" value={activeTab} options={tabOptions} onChange={setActiveTab} />
        )}
        title={copy?.title ?? 'Draft and review rounds'}
        projectScope={stats.projectName ?? projectName ?? undefined}
        helpTitle={copy?.help?.title ?? 'About improvement runs'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'Each run fetches a live page, generates improved markup (producer), then scores it with an LLM critic persona until target score or max iterations.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            "Improve a dashboard page's visual hierarchy automatically",
            'Run a WCAG accessibility critique cycle on a live URL',
            'Use a conversion persona to suggest CTA and copy improvements',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'Queue a run on New Run. Click Trigger on queued rows in Runs. Open a run for score timeline and critique export.'
        }
      />
      </div>

      <div data-first-section="">
      <PanelGroup>
      <ReadOnlyLine />
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            children: (
              <IterateSnapshotStrip
                stats={stats}
                mayStart={canEditProject}
                statsFetchedAt={statsFetchedAt}
                statsValidating={statsValidating}
                withAction={activeTab === 'runs'}
                busy={nextQueued != null && busyRunIds.has(nextQueued.id)}
                onTriggerNext={nextQueued ? () => void triggerRun(nextQueued.id) : null}
                onNewRun={() => setActiveTab('new')}
              />
            ),
          },
        ]}
      />

      {!activeProjectId ? (
        <NoAppState purpose="run page improvements on it" />
      ) : (
        <>
          {activeTab === 'runs' && (
            <>
              {runsLoading && (
                <TableSkeleton rows={5} showFilters={false} label="Loading improvement runs" />
              )}
              {runsError && (
                <PageLoadError error={runsError} resource="the run list" onRetry={reloadRuns} />
              )}
              {/* No runs at all: the status block above is the first step
                  ("No improvement runs yet · Start a run"); an empty Run
                  history said it a second time (2026-10-28). */}
              {!runsLoading && !runsError && !((runsTotal === 0)) && (
                <Section title="Did the page get better?">
                  <PdcaRunTable
                    runs={runList}
                    projectName={stats.projectName ?? projectName}
                    mayChange={canEditProject}
                    onOpen={(r) => void openDetail(r)}
                    onAbort={requestAbort}
                    onTrigger={(id) => void triggerRun(id)}
                    busyIds={busyRunIds}
                  />
                  <ListPager
                    page={runsPage}
                    pageSize={RUNS_PAGE_SIZE}
                    total={runsTotal}
                    noun="runs"
                    onPage={setRunsPage}
                    busy={runsValidating}
                  />
                </Section>
              )}
            </>
          )}

          {activeTab === 'new' && (
            <Section title="Queue new run">
              <NewRunForm
                projectId={activeProjectId}
                projectName={stats.projectName ?? projectName}
                onCreated={() => {
                  setActiveTab('runs')
                  reloadAll()
                }}
              />
            </Section>
          )}
        </>
      )}

      <IterateReadout stats={stats} fetchedAt={statsFetchedAt} isValidating={statsValidating} />
      </PanelGroup>
      </div>

      {drawerOpen && selectedRun && (
        <PdcaRunDrawer
          run={selectedRun}
          mayChange={canEditProject}
          open={drawerOpen}
          onClose={() => {
            setDrawerOpen(false)
            setSelectedRun(null)
          }}
          onAbort={requestAbort}
          onTrigger={(id) => void triggerRun(id)}
          onRefresh={() => void refreshSelectedRun()}
          busy={busyRunIds.has(selectedRun.id)}
        />
      )}

      {abortTarget && (
        <ConfirmDialog confirmKind="destructive"
          title="Stop this improvement run?"
          body={`Mushi Mushi stops the run on ${abortTarget.target_url} after the current step. Iterations already scored stay in history. An aborted run cannot be resumed: queue a new one to try again.`}
          confirmLabel="Abort run"
          cancelLabel="Keep running"
          tone="danger"
          loading={busyRunIds.has(abortTarget.id)}
          onConfirm={() => abortRun(abortTarget.id)}
          onCancel={() => {
            if (!busyRunIds.has(abortTarget.id)) setAbortTarget(null)
          }}
        />
      )}
    </div>
  )
}
