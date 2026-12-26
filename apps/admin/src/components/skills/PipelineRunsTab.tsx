/**
 * Agent skills, Pipeline Runs: this app's runs, and the open one beside them.
 *
 * skill_pipeline_step_runs is Realtime-enabled: an INSERT or UPDATE re-fetches the list and the open
 * run, so step states stay live without polling.
 * The skeleton stays until the first fetch settles, so a cached empty list does not flash the empty state.
 */

import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { useEntitlements } from '../../lib/useEntitlements'
import { usePageData } from '../../lib/usePageData'
import { apiFetch } from '../../lib/supabase'
import { Btn, PageEmpty, RelativeTime } from '../ui'
import { StepLine } from '../signal/StepLine'
import { pipelineLineSteps } from '../../lib/skillRunSteps'
import { Drawer } from '../Drawer'
import { useRealtime } from '../../lib/realtime'
import { ConfirmDialog } from '../ConfirmDialog'
import { PageLoadError } from '../PageLoadError'
import { describePipelineCancel, pipelineCancelBody, type PipelineCancelResult } from '../../lib/skillPipelines'
import { consoleDate, pluralizeWithCount } from '../../lib/format'
import { skillDisplayName } from '../../lib/skillDisplay'
import type { AgentSkill, PipelineRun } from './skillPipelineTypes'
import { skillName, BugTitle, useMediaMin, PipelineStatus, SkeletonRows } from './SkillPipelineBits'
import { PipelineRunDetail } from './PipelineRunDetail'

// mushi-mushi-allowlist: the run and its buttons
const ROW = 'grid grid-cols-1 items-center gap-x-4 gap-y-2 py-2 @3xl:grid-cols-[minmax(0,1fr)_11rem]'
// mushi-mushi-allowlist: the run, its steps, its state, the time (the columns of SkillsRunningNow)
const RUN = 'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus @3xl:grid-cols-[minmax(0,1fr)_7rem_7rem_7rem]'

export function PipelineRunsTab({
  projectId,
  addToast,
  initialRunId,
  onOpenSkill,
  onRunOnBug,
}: {
  projectId: string | null
  addToast: (t: { type: string; message: string }) => void
  initialRunId: string | null
  onOpenSkill: (slug: string) => void
  /** Opens the bug-fix skill in the catalog, where the bug is picked by its title. */
  onRunOnBug: () => void
}) {
  const [selectedRun, setSelectedRun] = useState<PipelineRun | null>(null)
  const autoSelectedRef = useRef<string | null>(null)
  const [loadingRunId, setLoadingRunId] = useState<string | null>(null)
  const [abortingId, setAbortingId] = useState<string | null>(null)
  const { canEditProject } = useEntitlements()

  const { data, loading, error, reload, isValidating } = usePageData<{ data: PipelineRun[]; total: number }>(
    projectId ? `/v1/admin/skills/pipelines?project_id=${projectId}&limit=100` : null,
  )

  const { data: catalogMeta } = usePageData<{ data: AgentSkill[] }>(
    '/v1/admin/skills?limit=200',
  )

  // Memoise so the reference only changes when the catalog actually loads —
  // PipelineRunDetail's flow-node effect depends on this to re-label slug → title.
  const skillTitleMap = useMemo(
    () => new Map((catalogMeta?.data ?? []).map((s) => [s.slug, skillDisplayName(s)] as const)),
    [catalogMeta],
  )

  const runs = data?.data ?? []
  const runsTotal = data?.total ?? runs.length
  // A cached empty list is not the answer while this visit's fetch is still
  // running: the empty state flashed, then the runs appeared (runs tab).
  // Once a fetch has settled, a later refresh keeps the empty line.
  const [runsSettled, setRunsSettled] = useState(false)
  useEffect(() => {
    if (!loading && !isValidating) setRunsSettled(true)
  }, [loading, isValidating])

  const isLgUp = useMediaMin(1024)

  // Realtime: reload list when any step changes
  useRealtime(
    { table: 'skill_pipeline_step_runs', enabled: !!projectId },
    reload,
  )

  const loadRunDetail = useCallback(async (run: PipelineRun) => {
    setLoadingRunId(run.id)
    try {
      const res = await apiFetch<PipelineRun>(`/v1/admin/skills/pipelines/${run.id}`)
      if (res.ok && res.data) {
        setSelectedRun(res.data)
      } else {
        setSelectedRun(run)
        if (!res.ok) addToast({ type: 'error', message: res.error?.message ?? "Couldn't load run details — showing summary only" })
      }
    } catch {
      setSelectedRun(run)
    } finally {
      setLoadingRunId(null)
    }
  }, [addToast])

  useEffect(() => {
    if (!initialRunId || loading || runs.length === 0) return
    if (autoSelectedRef.current === initialRunId) return
    const match =
      runs.find((r) => r.id === initialRunId) ??
      runs.find((r) => r.id.startsWith(initialRunId))
    if (match) {
      autoSelectedRef.current = initialRunId
      void loadRunDetail(match)
    }
  }, [initialRunId, loading, runs, loadRunDetail])

  const refetchSelected = useCallback(async (runId: string) => {
    const res = await apiFetch<PipelineRun>(`/v1/admin/skills/pipelines/${runId}`)
    if (res.ok && res.data) setSelectedRun((cur) => (cur?.id === runId ? res.data! : cur))
  }, [])

  // Cancel is irreversible and, for cloud runs, reaches out to Cursor Cloud,
  // so it goes through a confirm dialog (console QA 24).
  const [cancelTarget, setCancelTarget] = useState<PipelineRun | null>(null)

  const abortRun = useCallback(async (runId: string) => {
    setAbortingId(runId)
    try {
      const res = await apiFetch<PipelineCancelResult>(`/v1/admin/skills/pipelines/${runId}`, { method: 'DELETE' })
      if (!res.ok) {
        addToast({ type: 'error', message: res.error?.message ?? "Couldn't cancel this pipeline — try again" })
        return
      }
      const outcome = describePipelineCancel(res.data)
      addToast({ type: outcome.tone, message: outcome.message })
      reload()
      await refetchSelected(runId)
    } catch (err) {
      addToast({ type: 'error', message: String(err) })
    } finally {
      setAbortingId(null)
      setCancelTarget(null)
    }
  }, [addToast, reload, refetchSelected])

  const requestCancel = useCallback(
    (runId: string) => {
      const run = runs.find((r) => r.id === runId) ?? (selectedRun?.id === runId ? selectedRun : null)
      if (run) setCancelTarget(run)
    },
    [runs, selectedRun],
  )

  // Manual check-in for the current step (console QA 105). Handoff runs
  // have no agent to report back, so the console needs its own control.
  const [checkingIn, setCheckingIn] = useState(false)
  const checkinStep = useCallback(
    async (runId: string, stepIndex: number, status: 'passed' | 'failed' | 'skipped') => {
      setCheckingIn(true)
      try {
        const res = await apiFetch(`/v1/admin/skills/pipelines/${runId}/steps/${stepIndex}/checkin`, {
          method: 'POST',
          body: JSON.stringify({ status, notes: 'Checked in from the console.' }),
        })
        if (!res.ok) {
          addToast({ type: 'error', message: res.error?.message ?? "Couldn't update this step — try again" })
          return
        }
        addToast({
          type: 'success',
          message: `Step ${stepIndex + 1} marked ${status}.`,
        })
        reload()
        await refetchSelected(runId)
      } finally {
        setCheckingIn(false)
      }
    },
    [addToast, reload, refetchSelected],
  )

  // Also realtime-reload the selected run detail
  useRealtime(
    {
      table: 'skill_pipeline_step_runs',
      filter: selectedRun ? `run_id=eq.${selectedRun.id}` : undefined,
      enabled: !!selectedRun,
    },
    useCallback(async () => {
      if (!selectedRun) return
      const res = await apiFetch<PipelineRun>(`/v1/admin/skills/pipelines/${selectedRun.id}`)
      if (res.ok && res.data) setSelectedRun(res.data)
    }, [selectedRun]),
  )

  if (loading || (!runsSettled && isValidating && runs.length === 0)) return <SkeletonRows count={5} />
  if (error) return <PageLoadError error={error} resource="pipeline runs" onRetry={reload} />

  return (
    <div className="flex flex-col lg:flex-row gap-4 min-w-0">
      {cancelTarget ? (
        <ConfirmDialog confirmKind="destructive"
          title={`Cancel the ${skillName(cancelTarget.root_skill_slug, skillTitleMap)} pipeline?`}
          body={pipelineCancelBody(cancelTarget.mode)}
          confirmLabel="Cancel pipeline"
          cancelLabel="Keep running"
          tone="danger"
          loading={abortingId === cancelTarget.id}
          onConfirm={() => abortRun(cancelTarget.id)}
          onCancel={() => {
            if (abortingId !== cancelTarget.id) setCancelTarget(null)
          }}
        />
      ) : null}
      {/* Run list */}
      <div className="flex-1 flex flex-col min-w-0">
        {runs.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-subtle pb-2">
            <h2 className="text-sm font-semibold text-fg">
              {runs.length === runsTotal ? pluralizeWithCount(runsTotal, 'run') : `${runs.length} of ${runsTotal} runs`}
            </h2>
            {canEditProject ? (
              <Btn kind="open" type="button" size="sm" variant={selectedRun ? 'ghost' : 'primary'} onClick={onRunOnBug}>Run a skill on a bug</Btn>
            ) : null}
          </div>
        )}
        {runs.length === 0 ? (
          <PageEmpty
            data-testid="pipeline-runs-empty"
            title="No pipeline runs on this app"
            sentence={canEditProject ? 'Pick a skill in the catalog, then pick the bug by its title.' : undefined}
            action={<Btn kind="open" type="button" variant="primary" size="sm" onClick={onRunOnBug}>Browse Catalog</Btn>}
          />
        ) : (
          <ul aria-label="Pipeline runs" className="@container divide-y divide-rule-subtle">
          {runs.map((run) => {
            const name = skillName(run.root_skill_slug, skillTitleMap)
            return (
            <li
              key={run.id}
              aria-current={selectedRun?.id === run.id ? 'true' : undefined}
              className={`${ROW} ${selectedRun?.id === run.id ? 'bg-surface-overlay' : 'hover:bg-surface-overlay'}`}
            >
              <button
                type="button"
                onClick={() => loadRunDetail(run)}
                title={`${run.id.slice(0, 8)}, ${run.mode}, ${consoleDate(run.created_at, { time: true })}`}
                className={RUN}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-fg">{name}</span>
                  <span className="block truncate text-sm text-fg-secondary">
                    {run.report_id ? <BugTitle reportId={run.report_id} reportTitle={run.report_title} fallback={`Report: ${run.report_id.slice(0, 8)}`} /> : 'No bug'}
                  </span>
                </span>
                <StepLine
                  label={name}
                  steps={pipelineLineSteps({ status: run.status, mode: run.mode, steps: run.steps ?? run.skill_pipeline_step_runs ?? [] }, (slug) => skillName(slug, skillTitleMap))}
                  className="justify-self-end @3xl:justify-self-start"
                />
                <PipelineStatus status={run.status} mode={run.mode} />
                <span className="justify-self-end whitespace-nowrap text-sm text-fg-secondary">
                  {loadingRunId === run.id ? 'Loading…' : <RelativeTime value={run.created_at} />}
                </span>
              </button>
              <div className="hidden justify-end gap-1 @3xl:flex">
                <Btn kind="open"
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onOpenSkill(run.root_skill_slug)}
                  title="Open skill in catalog"
                >
                  Skill
                </Btn>
                {canEditProject && ['pending', 'running'].includes(run.status) && (
                  <Btn kind="destructive" glyph="stop"
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => requestCancel(run.id)}
                    disabled={abortingId === run.id}
                    title="Cancel pipeline run"
                  >
                    {abortingId === run.id ? '…' : 'Cancel'}
                  </Btn>
                )}
              </div>
            </li>
            )
          })}
          </ul>
        )}
      </div>

      {/* Desktop pipeline detail */}
      {selectedRun && isLgUp ? (
        <PipelineRunDetail
          run={selectedRun}
          skillTitleMap={skillTitleMap}
          onClose={() => setSelectedRun(null)}
          onOpenSkill={onOpenSkill}
          onAbort={requestCancel}
          aborting={abortingId === selectedRun.id}
          onCheckin={checkinStep}
          checkingIn={checkingIn}
          addToast={addToast}
        />
      ) : null}

      {/* Mobile pipeline drawer */}
      {!isLgUp ? (
        <Drawer
          open={!!selectedRun}
          onClose={() => setSelectedRun(null)}
          title={selectedRun ? skillName(selectedRun.root_skill_slug, skillTitleMap) : 'Pipeline run'}
          ariaLabel="Pipeline run detail"
          padded
          width="lg"
        >
          {selectedRun ? (
            <PipelineRunDetail
              run={selectedRun}
              skillTitleMap={skillTitleMap}
              onClose={() => setSelectedRun(null)}
              onOpenSkill={onOpenSkill}
              onAbort={requestCancel}
              aborting={abortingId === selectedRun.id}
              onCheckin={checkinStep}
              checkingIn={checkingIn}
              addToast={addToast}
              embedded
            />
          ) : null}
        </Drawer>
      ) : null}
    </div>
  )
}
