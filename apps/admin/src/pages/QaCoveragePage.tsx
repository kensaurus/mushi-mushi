/**
 * FILE: apps/admin/src/pages/QaCoveragePage.tsx
 * PURPOSE: QA Coverage Suite page — list of automated user-story tests,
 *          their pass/fail status, screenshot timeline, and Browserbase
 *          replay links. Allows creating new stories and triggering
 *          manual runs.
 *
 * OVERVIEW:
 * - Story card grid: pass rate bar, last-run status chip, provider badge,
 *   "Run now" action (the words, with the play icon, at least 32 x 32 px) that is disabled while a run is pending/queued.
 *   Open and Run are sibling buttons: the card is not a button wrapped
 *   around Run (axe nested-interactive).
 * - Story drawer: auto-opens after "Run now" and auto-polls every 3 s
 *   while a run is pending or running so the user sees live progress.
 * - Create story modal: NL prompt + optional provider picker.
 * - Queued runs live in qa_story_runs (status = 'pending'). The
 *   qa-story-runner edge function picks them up immediately (manual
 *   trigger) or on its hourly cron.
 *
 * DEPENDENCIES:
 * - useActiveProjectId, apiFetch, usePageData, useToast
 * - qa_stories + qa_story_runs + qa_story_evidence tables (migration 20260514)
 * - qa_story_coverage_24h MV for summary stats
 */

import { useState, useCallback, useEffect, useRef } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useSetupStatus } from '../lib/useSetupStatus'
import { readRememberedProjectName } from '../lib/projectPresence'
import { RunStrip, type RunStripDay } from '../components/qa-coverage/RunStrip'
import { usePageData } from '../lib/usePageData'
import { useToast } from '../lib/toast'
import { apiFetch } from '../lib/supabase'
import { automationField } from '../lib/automatedBrowser'
import { withPersonProof } from '../lib/personProof'
import { useVerifyItsYou } from '../components/security/VerifyItsYouDialog'
import {
  Card,
  Btn,
  CodeValue,
  ErrorAlert,
  EmptyState,
  Input,
  RelativeTime,
  Badge,
  CountBadge,
} from '../components/ui'
import { PageStatus, toMetrics } from '../components/ui/page-status'
import { StatusMark, StatusPill } from '../components/signal/StatusMark'
import { cliRunCommand, cloudCanRunScript, providerWords, qaPageStatus, skipReason, storyRunStatus } from '../lib/qaSkipReason'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { url as urlValidator } from '../lib/validators'
import {
  QA_COVERAGE_FILTERS,
  matchesQaCoverageFilter,
  resolveQaCoverageFilter,
  type QaCoverageFilter,
} from '../lib/qaCoverageFilter'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Drawer } from '../components/Drawer'
import { CreateStoryModal } from '../components/qa-coverage/CreateStoryModal'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { IconExternalLink, IconClock, IconChevronDown, IconChevronUp, IconQaCoverage } from '../components/icons'
import {
  EMPTY_QA_COVERAGE_STATS,
  type QaCoverageStats,
} from '../components/qa-coverage/QaCoverageStatsTypes'
import { QaProviderGuideCard } from '../components/qa-coverage/QaProviderGuideCard'
import { useEntitlements } from '../lib/useEntitlements'
import { CHIP_TONE, runStatusChipTone } from '../lib/chipTone'
import { qaCoverageLinks } from '../lib/statCardLinks'
import { HelpNote } from '../components/ui/HelpNote'
import { LIVE_RUN_POLL_MS, tabVisible } from '../lib/useFocusRefresh'

// ── Types ─────────────────────────────────────────────────────────────────

interface QaStoryCoverage {
  story_id: string
  project_id: string
  name: string
  enabled: boolean
  browser_provider: string
  /** Live status from qa_stories.last_run_status — updates immediately after a run */
  last_run_status: string | null
  /** True when the story uses directFetch mode (content-only, no screenshots) */
  is_direct_fetch?: boolean
  runs_24h: number
  passed_24h: number
  failed_24h: number
  error_24h: number
  pass_rate_pct: number | null
  /** Most recent of MV last_run_at and live qa_stories.updated_at */
  last_run_at: string | null
  last_failure_url: string | null
  /** Pass/fail per UTC day for the last 7 days, oldest first; null when the server could not read it, absent on an older server. */
  last_7d?: RunStripDay[] | null
  /** The newest run, when Firecrawl stopped it (out of credits, key refused): it did not run (review 2026-12-14 M3). */
  last_did_not_run?: { reason: string; at: string } | null
}

interface QaStoryFull {
  id: string
  project_id: string
  name: string
  prompt: string | null
  script: string | null
  script_lang: string
  browser_provider: string
  schedule_cron: string | null
  enabled: boolean
  byok_provider: string | null
  /** Page the runner opens. Null = falls back to a URL in the prompt or the project's crawler URL. */
  target_url: string | null
  approval_status?: string | null
  created_at: string
  updated_at: string
}

interface QaStoryRun {
  id: string
  story_id: string
  status: string
  latency_ms: number | null
  started_at: string
  finished_at: string | null
  provider: string | null
  provider_session_url: string | null
  summary: string | null
  assertion_failures: Array<{ step: string; expected: string | null; actual: string | null }>
  error_message: string | null
  triggered_by: string | null
  created_at: string
}

interface QaEvidence {
  id: string
  kind: 'screenshot' | 'console' | 'network' | 'video' | 'trace' | 'dom' | 'har'
  storage_path: string
  mime: string | null
  step_label: string | null
  captured_at: string
  signed_url: string | null
}

// ── Constants ──────────────────────────────────────────────────────────────

const PROVIDER_LABEL: Record<string, string> = {
  local:             'Local',
  browserbase:       'Browserbase',
  firecrawl_actions: 'Firecrawl',
}

/** Chip chrome per run status — routed through the shared console tone util. */
const STATUS_BG: Record<string, string> = {
  passed:  runStatusChipTone('passed'),
  failed:  runStatusChipTone('failed'),
  error:   runStatusChipTone('error'),
  timeout: runStatusChipTone('timeout'),
  running: runStatusChipTone('running'),
  pending: CHIP_TONE.neutral,
}

const ACTIVE_STATUSES = new Set(['pending', 'running'])

// ── Story card ─────────────────────────────────────────────────────────────

/** Exported for the nested-control test. */
export function StoryCard({
  coverage,
  isQueued,
  onRunNow,
  onSelect,
  highlighted,
  onRunInCloud,
  switching = false,
}: {
  coverage: QaStoryCoverage
  isQueued: boolean
  /** Absent for viewers: the API refuses their runs. */
  onRunNow?: (id: string) => void
  onSelect: (id: string) => void
  highlighted: boolean
  /** Switch this story to the cloud runner (Firecrawl). Absent for viewers. */
  onRunInCloud?: (id: string) => void
  switching?: boolean
}) {
  const passRate = coverage.pass_rate_pct
  // Nothing finished and the newest run was a skip: the attempts were skips, not runs.
  const allSkipped = passRate === null && coverage.runs_24h > 0 && coverage.last_run_status === 'skipped'
  const barTone = passRate === null ? 'bg-fg-faint/40' : passRate >= 80 ? 'bg-ok' : passRate >= 50 ? 'bg-warn' : 'bg-danger'
  const disabled = isQueued || !coverage.enabled
  const mark = isQueued ? { status: 'waiting' as const, label: 'Queued' } : storyRunStatus(coverage)
  const why = skipReason(coverage)

  return (
    <Card
      className={`group relative cursor-pointer p-3 transition-[transform,opacity] hover:shadow-md ${highlighted ? 'ring-2 ring-brand' : ''} ${why ? 'border-st-cancelled/60' : ''}`}
    >
      {/* Sibling of Run and Replay. Card onClick would set role=button and nest those controls. */}
      <button
        type="button"
        className="absolute inset-0 z-0 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        aria-label={`Open ${coverage.name}`}
        onClick={() => onSelect(coverage.story_id)}
      />
      <div className="pointer-events-none relative z-10 flex flex-col gap-2">
        {/* Header: name, state as a mark, where it runs, Run */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <span className="block truncate text-sm leading-snug font-bold text-fg">{coverage.name}</span>
            <span className="flex flex-wrap items-center gap-1.5">
              <StatusPill status={mark.status} label={mark.label} />
              <span className="text-2xs text-fg-secondary" data-testid="qa-story-runner">{providerWords(coverage.browser_provider)}</span>
            </span>
          </div>

          {onRunNow ? (
            <Btn kind="run"
              size="sm"
              variant="ghost"
              className="pointer-events-auto shrink-0 min-h-8 min-w-8"
              loading={isQueued}
              disabled={disabled}
              type="button"
              onClick={(e: React.MouseEvent) => { e.stopPropagation(); onRunNow(coverage.story_id) }}
              aria-label={isQueued ? `Queued…, ${coverage.name}` : `Run now, ${coverage.name}`}
              title={isQueued ? 'A run is already queued or in progress' : coverage.enabled ? 'Run it now' : 'Turn the test on first'}
            >
              {isQueued ? 'Queued…' : 'Run now'}
            </Btn>
          ) : null}
        </div>

        {/* Why it did not run, and the fix, in the card itself (console-first). */}
        {why ? (
          <div className="pointer-events-auto flex flex-col gap-1.5 rounded-sm border border-st-cancelled/45 bg-st-cancelled-soft px-2 py-1.5" data-testid="qa-skip-reason">
            <p className="text-2xs leading-snug text-fg">{why.text}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {why.cloudFixes && onRunInCloud ? (
                <Btn kind="run"
                  size="sm"
                  variant="primary"
                  loading={switching}
                  disabled={switching}
                  onClick={(e: React.MouseEvent) => { e.stopPropagation(); onRunInCloud(coverage.story_id) }}
                  title="Switch this test to the Firecrawl cloud runner, so its schedule runs it"
                >
                  Run in the cloud
                </Btn>
              ) : null}
              {why.kind !== 'busy' ? <CodeValue inline value={cliRunCommand(coverage.story_id)} /> : null}
            </div>
          </div>
        ) : null}

        {/* Pass rate over finished runs; skipped runs are counted apart, never as failures. */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-2xs">
            <span className="text-fg-secondary tabular-nums">
              {/* Every attempt skipped: say so, so the card agrees with the lead's "never ran" (local check 2026-11-19). */}
              {coverage.runs_24h === 0 ? 'No runs in 24h' : allSkipped ? `${coverage.runs_24h} skipped · 24h` : `${coverage.runs_24h} run${coverage.runs_24h === 1 ? '' : 's'} · 24h`}
            </span>
            {passRate !== null ? (
              <span className={`font-bold tabular-nums ${passRate >= 80 ? 'text-ok-foreground' : passRate >= 50 ? 'text-warn-foreground' : 'text-danger-foreground'}`}>
                {passRate}%
              </span>
            ) : (
              <span className="text-fg-secondary">{coverage.runs_24h > 0 && !allSkipped ? 'nothing checked' : '—'}</span>
            )}
          </div>
          <div className="h-1 w-full overflow-hidden rounded-full bg-surface-overlay">
            <div
              className={`ci-grow-x h-full rounded-full ${barTone}`}
              style={{ width: passRate !== null ? `${Math.max(2, Math.min(100, passRate))}%` : '0%' }}
            />
          </div>
        </div>

        {coverage.last_7d ? <RunStrip days={coverage.last_7d} /> : null}

        {/* Footer row: last run time + failure link */}
        <div className="flex items-center justify-between gap-2">
          {coverage.last_run_at ? (
            <div className="flex items-center gap-1 text-2xs text-fg-secondary">
              <IconClock className="h-2.5 w-2.5 shrink-0" />
              <RelativeTime value={coverage.last_run_at} />
            </div>
          ) : (
            <span className="text-2xs text-fg-secondary">never run</span>
          )}

          {coverage.last_failure_url && (
            <a
              href={coverage.last_failure_url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="pointer-events-auto relative z-10 flex items-center gap-0.5 text-2xs text-danger hover:underline"
            >
              <IconExternalLink className="h-2.5 w-2.5" />
              Replay
            </a>
          )}
        </div>
      </div>
    </Card>
  )
}

// ── Evidence kind badge ────────────────────────────────────────────────────

// ── Expanded run detail row ────────────────────────────────────────────────

/** Exported for the evidence test. */
export function RunDetail({
  run,
  projectId,
  storyId,
  isDirectFetch,
}: {
  run: QaStoryRun
  projectId: string
  storyId: string
  /** True when the story uses directFetch mode — shows a "content-only mode" note instead of "No evidence captured" */
  isDirectFetch?: boolean
}) {
  const { data: evData, loading: evLoading } = usePageData<{ evidence: QaEvidence[] }>(
    `/v1/admin/projects/${projectId}/qa-stories/${storyId}/runs/${run.id}/evidence`,
    { deps: [run.id] },
  )
  // Only evidence with a file behind it. An older server may still send rows with none.
  const evidence = (evData?.evidence ?? []).filter((ev): ev is QaEvidence & { signed_url: string } => Boolean(ev.signed_url))

  const durationSecs =
    run.latency_ms != null
      ? (run.latency_ms / 1000).toFixed(1)
      : run.finished_at
      ? ((new Date(run.finished_at).getTime() - new Date(run.started_at).getTime()) / 1000).toFixed(1)
      : null

  return (
    <div className="border-t border-edge-subtle mt-2 pt-3 space-y-3">
      {/* Meta row */}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-2xs text-fg-secondary">
        <span>
          <span className="text-fg-faint">Triggered by</span>{' '}
          <span className="font-medium">{run.triggered_by ?? 'cron'}</span>
        </span>
        {run.provider && (
          <span>
            <span className="text-fg-faint">Provider</span>{' '}
            <span className="font-medium">{PROVIDER_LABEL[run.provider] ?? run.provider}</span>
          </span>
        )}
        {durationSecs && (
          <span>
            <span className="text-fg-faint">Duration</span>{' '}
            <span className="font-medium tabular-nums">{durationSecs}s</span>
          </span>
        )}
        {run.finished_at && (
          <span>
            <span className="text-fg-faint">Finished</span>{' '}
            <RelativeTime value={run.finished_at} />
          </span>
        )}
      </div>

      {/* Summary */}
      {run.summary && (
        <p className="text-2xs text-fg-secondary leading-relaxed">{run.summary}</p>
      )}

      {/* Error message */}
      {run.error_message && (
        <ErrorAlert
          title="Run failed"
          message={run.error_message}
        />
      )}

      {/* Assertion failures */}
      {run.assertion_failures?.length > 0 && (
        <div>
          <div className="text-3xs font-semibold text-fg-secondary mb-1.5">
            Assertion failures ({run.assertion_failures.length})
          </div>
          <div className="rounded-sm border border-edge-subtle overflow-hidden">
            <table className="w-full text-2xs">
              <thead>
                <tr className="bg-surface-raised border-b border-edge-subtle">
                  <th className="text-left px-2.5 py-1.5 font-medium text-fg-muted w-1/3">Step</th>
                  <th className="text-left px-2.5 py-1.5 font-medium text-fg-muted w-1/3">Expected</th>
                  <th className="text-left px-2.5 py-1.5 font-medium text-fg-muted w-1/3">Got</th>
                </tr>
              </thead>
              <tbody>
                {run.assertion_failures.map((f, i) => (
                  <tr key={i} className="border-t border-edge-subtle/50 align-top">
                    <td className="px-2.5 py-1.5 font-mono text-fg truncate max-w-0 w-1/3">
                      <span title={f.step}>{f.step}</span>
                    </td>
                    <td className="px-2.5 py-1.5 text-fg-secondary italic max-w-0 w-1/3">
                      <span title={f.expected ?? '(any)'}>{f.expected ?? <em className="text-fg-faint">any</em>}</span>
                    </td>
                    <td className="px-2.5 py-1.5 text-danger italic max-w-0 w-1/3">
                      <span title={f.actual ?? '(missing)'}>{f.actual ?? <em>missing</em>}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Evidence */}
      {evLoading && (
        <div className="text-2xs text-fg-faint italic">Loading evidence…</div>
      )}
      {!evLoading && evidence.length > 0 && (
        <div>
          <div className="text-3xs font-semibold text-fg-secondary mb-1.5">
            Evidence ({evidence.length})
          </div>
          <div className="space-y-2">
            {evidence.map((ev) => (
              <div key={ev.id} className="rounded-sm border border-edge-subtle overflow-hidden">
                {/* Evidence header */}
                <div className="flex items-center gap-2 px-2.5 py-1.5 bg-surface-raised border-b border-edge-subtle">
                  <Badge>{ev.kind}</Badge>
                  {ev.step_label && (
                    <span className="text-3xs font-mono text-fg-secondary truncate">{ev.step_label}</span>
                  )}
                  <span className="text-3xs text-fg-faint ml-auto tabular-nums">
                    <RelativeTime value={ev.captured_at} />
                  </span>
                </div>
                {/* Evidence body */}
                {(ev.kind === 'screenshot' || ev.kind === 'video') && ev.signed_url ? (
                  ev.kind === 'screenshot' ? (
                    <a href={ev.signed_url} target="_blank" rel="noopener noreferrer">
                      <img
                        src={ev.signed_url}
                        alt={ev.step_label ?? 'Screenshot'}
                        width={800}
                        height={192}
                        className="w-full max-h-48 object-contain bg-surface-overlay"
                        loading="lazy"
                      />
                    </a>
                  ) : (
                    <video src={ev.signed_url} controls className="w-full max-h-48" />
                  )
                ) : (
                  <div className="px-2.5 py-2">
                    <a
                      href={ev.signed_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-2xs text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity"
                    >
                      <IconExternalLink className="h-3 w-3" />
                      Download {ev.kind}
                    </a>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {!evLoading && evidence.length === 0 && (
        isDirectFetch ? (
          <div className="flex items-start gap-1.5 rounded-sm border border-edge-subtle/50 bg-surface-raised/60 px-2.5 py-2">
            <span className="text-3xs font-medium text-fg-muted mt-px">Content-only mode</span>
            <span className="text-2xs text-fg-faint leading-relaxed">
              Assertions verified against raw HTML — no screenshots or session replay captured.
            </span>
          </div>
        ) : (
          <p className="text-2xs text-fg-faint italic">No evidence captured for this run.</p>
        )
      )}

      {/* Session replay link */}
      {run.provider_session_url && (
        <a
          href={run.provider_session_url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-2xs text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity font-medium"
        >
          <IconExternalLink className="h-3 w-3" />
          Open session replay in {PROVIDER_LABEL[run.provider ?? ''] ?? run.provider}
        </a>
      )}
    </div>
  )
}

// ── Story drawer ──────────────────────────────────────────────────────────

function StoryDrawer({
  storyId,
  projectId,
  onClose,
  onRunNow,
  isQueued,
  initialRunId,
  onStoryChanged,
}: {
  storyId: string
  projectId: string
  onClose: () => void
  onRunNow: (id: string) => void
  isQueued: boolean
  initialRunId?: string
  /** Grid + stats reload after a toggle / edit / delete. */
  onStoryChanged: () => void
}) {
  const { success: toastSuccess, error: toastError } = useToast()
  const proof = useVerifyItsYou()
  // Viewers read runs; the API refuses their run, edit and delete.
  const { canEditProject } = useEntitlements()
  const { data: story, reload: reloadStory } = usePageData<QaStoryFull>(
    `/v1/admin/projects/${projectId}/qa-stories/${storyId}`,
    { deps: [storyId] },
  )
  const { data: runs, reload: reloadRuns } = usePageData<{ runs: QaStoryRun[] }>(
    `/v1/admin/projects/${projectId}/qa-stories/${storyId}/runs?limit=20`,
    { deps: [storyId] },
  )

  const recentRuns = runs?.runs ?? []
  const hasActiveRun = isQueued || recentRuns.some((r) => ACTIVE_STATUSES.has(r.status))
  // initialRunId from ?run= URL param preselects a specific run (e.g. from Slack deep links)
  const [expandedRunId, setExpandedRunId] = useState<string | null>(initialRunId ?? null)

  // Detect directFetch mode from the story script so RunDetail can show
  // "content-only mode" instead of "No evidence captured for this run."
  const isDirectFetch = (() => {
    const script = story?.script ?? null
    if (!script || script.startsWith('http')) return false
    try {
      const parsed = JSON.parse(script) as Record<string, unknown>
      return parsed.directFetch === true
    } catch { return false }
  })()

  // Auto-expand: prefer initialRunId, then fall back to most recent run
  useEffect(() => {
    if (recentRuns.length > 0 && expandedRunId === null) {
      setExpandedRunId(recentRuns[0].id)
    }
  }, [recentRuns, expandedRunId])

  // Poll every 10 s, while visible, while a run is active
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  useEffect(() => {
    if (hasActiveRun) {
      pollRef.current = setInterval(() => {
        if (tabVisible()) void reloadRuns()
      }, LIVE_RUN_POLL_MS)
    } else {
      if (pollRef.current) clearInterval(pollRef.current)
    }
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, [hasActiveRun, reloadRuns])

  const drawerTitle = (
    <div className="space-y-1 min-w-0">
      <div className="text-sm font-semibold text-fg leading-snug truncate">{story?.name ?? 'Story details'}</div>
      {story && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-2xs text-fg-secondary">{providerWords(story.browser_provider)}</span>
          {story.schedule_cron && (
            <span className="inline-flex items-center gap-1 text-3xs font-mono text-fg-faint">
              <IconClock className="h-2.5 w-2.5" />
              {story.schedule_cron}
            </span>
          )}
          {!story.enabled && (
            <Badge tone="neutral">
              disabled
            </Badge>
          )}
        </div>
      )}
    </div>
  )

  const [targetDraft, setTargetDraft] = useState<string | null>(null)
  const [savingField, setSavingField] = useState<'target' | 'enabled' | 'provider' | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const targetValue = targetDraft ?? story?.target_url ?? ''
  const targetDirty = targetDraft !== null && targetDraft.trim() !== (story?.target_url ?? '')
  const targetError = targetDraft?.trim() ? urlValidator({ optional: true })(targetDraft.trim()) : null

  const patchStory = useCallback(
    async (patch: Record<string, unknown>, field: 'target' | 'enabled' | 'provider', okMessage: string) => {
      setSavingField(field)
      // Turning on an acceptance check no person approved yet is its approval (D20): the server
      // then asks for "Verify it's you", and only then. Other tests never see the dialog.
      const res = await withPersonProof(
        proof.ask,
        { title: "Verify it's you: approve the acceptance check", action: 'approve an acceptance check', items: [story?.name ?? 'This test'], gate: true },
        (withProof) => apiFetch(`/v1/admin/projects/${projectId}/qa-stories/${storyId}`, {
          method: 'PATCH',
          body: JSON.stringify({ ...patch, ...(withProof ? { personProof: true } : {}), ...automationField() }),
        }),
        { upfront: false },
      )
      setSavingField(null)
      if (!res) return
      if (!res.ok) {
        toastError(res.error?.message ?? 'Could not save the story. Try again.')
        return
      }
      toastSuccess(okMessage)
      setTargetDraft(null)
      reloadStory()
      onStoryChanged()
    },
    [projectId, storyId, story?.name, proof.ask, toastError, toastSuccess, reloadStory, onStoryChanged],
  )

  const deleteStory = useCallback(async () => {
    setDeleting(true)
    const res = await apiFetch(`/v1/admin/projects/${projectId}/qa-stories/${storyId}`, { method: 'DELETE' })
    setDeleting(false)
    if (!res.ok) {
      toastError(res.error?.message ?? 'Could not delete the story. Try again.')
      return
    }
    setConfirmDelete(false)
    toastSuccess('Story deleted')
    onStoryChanged()
    onClose()
  }, [projectId, storyId, toastError, toastSuccess, onStoryChanged, onClose])

  const drawerHeaderAction = story && canEditProject ? (
    <Btn kind="run"
      size="sm"
      variant="ghost"
      loading={isQueued}
      disabled={isQueued || !story.enabled}
      onClick={() => onRunNow(storyId)}
      title={isQueued ? 'Run already queued' : story.enabled ? 'Trigger manual run' : 'Turn the story on first'}
    >
      {isQueued ? 'Queued…' : 'Run now'}
    </Btn>
  ) : undefined

  return (
    <>
    {proof.dialog}
    <Drawer
      open
      onClose={onClose}
      title={drawerTitle}
      ariaLabel="Story details"
      headerAction={drawerHeaderAction}
      width="lg"
    >
      <div className="px-5 py-4 space-y-5">
          {story && canEditProject && (
            <div className="space-y-3 rounded-sm border border-edge-subtle p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-2xs text-fg-secondary">
                  {story.enabled
                    ? 'On: runs on its schedule and from Run now.'
                    : 'Off: it will not run until you turn it on.'}
                </p>
                <Btn kind={story.enabled ? 'destructive' : 'save'}
                  size="sm"
                  variant={story.enabled ? 'ghost' : 'primary'}
                  loading={savingField === 'enabled'}
                  onClick={() =>
                    void patchStory(
                      { enabled: !story.enabled },
                      'enabled',
                      story.enabled ? 'Story turned off' : 'Story turned on',
                    )
                  }
                >
                  {story.enabled ? 'Turn off' : 'Turn on'}
                </Btn>
              </div>
              {/* Where it runs: a test on your computer is skipped by the schedule, so the switch sits here too. */}
              <div className="flex flex-wrap items-center justify-between gap-2" data-testid="qa-drawer-runner">
                <p className="text-2xs text-fg-secondary">
                  Runs: <span className="font-bold text-fg">{providerWords(story.browser_provider)}</span>
                  {story.browser_provider === 'local' ? ' (the schedule skips it; run it with the command below)' : ''}
                </p>
                {story.browser_provider !== 'firecrawl_actions' && cloudCanRunScript(story.script) ? (
                  <Btn kind="run"
                    size="sm"
                    variant="ghost"
                    loading={savingField === 'provider'}
                    onClick={() => void patchStory({ browser_provider: 'firecrawl_actions' }, 'provider', 'It now runs in the cloud on its schedule')}
                  >
                    Run in the cloud
                  </Btn>
                ) : null}
              </div>
              {story.browser_provider !== 'firecrawl_actions' ? <CodeValue value={cliRunCommand(story.id)} /> : null}
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1">
                  <Input
                    label="Target URL"
                    type="url"
                    inputMode="url"
                    value={targetValue}
                    onChange={(e) => setTargetDraft(e.target.value)}
                    placeholder="https://yourapp.com/pricing"
                    name="qa-story-edit-target-url"
                    autoComplete="off"
                    className="font-mono"
                  />
                </div>
                <Btn kind="save" variant="ghost"
                  size="sm"
                  disabled={!targetDirty || !!targetError}
                  loading={savingField === 'target'}
                  onClick={() =>
                    void patchStory({ target_url: targetValue.trim() || null }, 'target', 'Target URL saved')
                  }
                >
                  Save URL
                </Btn>
              </div>
              <p className={`text-2xs ${targetError ? 'text-danger' : 'text-fg-faint'}`}>
                {targetError
                  ? targetError.message
                  : story.target_url
                    ? 'The runner opens this page before checking your prompt.'
                    : 'No target URL set. The runner uses a URL in the prompt or the project crawler URL, and fails if neither exists.'}
              </p>
              <div className="flex justify-end">
                <Btn kind="destructive" size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
                  Delete story
                </Btn>
              </div>
            </div>
          )}

          {story?.prompt && (
            <div className="space-y-1">
              <span className="text-2xs font-semibold text-fg-secondary">Prompt</span>
              <p className="text-sm text-fg-secondary leading-relaxed">{story.prompt}</p>
            </div>
          )}

          {story?.script && (
            <details className="rounded-sm border border-edge-subtle">
              <summary className="px-3 py-2 text-2xs font-medium text-fg cursor-pointer select-none hover:bg-surface-raised transition-opacity">
                Script ({story.script_lang})
              </summary>
              <pre className="px-3 pb-3 pt-1 text-2xs font-mono text-fg-secondary overflow-x-auto whitespace-pre-wrap max-h-48">
                {story.script}
              </pre>
            </details>
          )}

          {/* Run history */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-2xs font-semibold text-fg-secondary">
                Run history
              </span>
              {hasActiveRun && (
                <span className="inline-flex items-center gap-1 text-3xs text-brand">
                  <span className="inline-block h-1.5 w-1.5 rounded-full bg-brand motion-safe:animate-pulse" />
                  live
                </span>
              )}
            </div>

            {isQueued && recentRuns.length === 0 && (
              <Card  className="px-3 py-2.5 text-2xs text-fg-secondary leading-relaxed">
                Queued. The runner picks it up within seconds, and this list updates by itself.
              </Card>
            )}

            {recentRuns.length === 0 && !isQueued && (
              <p className="text-2xs text-fg-faint italic">No runs yet. Trigger a run above.</p>
            )}

            <div className="space-y-1.5">
              {recentRuns.map((run) => {
                const isExpanded = expandedRunId === run.id

                return (
                  <div
                    key={run.id}
                    className={`rounded-md border overflow-hidden transition-opacity ${STATUS_BG[run.status] ?? 'bg-surface-raised border-edge-subtle'}`}
                  >
                    {/* Run summary row — click to expand */}
                    <Btn
                      type="button"
                      variant="ghost"
                      className="w-full flex items-center gap-2 px-3 py-2.5 text-left hover:bg-surface-overlay !border-0 !rounded-none !bg-transparent hover:!bg-surface-overlay shadow-none hover:-translate-y-0"
                      onClick={() => setExpandedRunId(isExpanded ? null : run.id)}
                      aria-expanded={isExpanded}
                    >
                      <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-bold text-fg">
                        <StatusMark status={storyRunStatus({ enabled: true, last_run_status: run.status }).status} />
                        {storyRunStatus({ enabled: true, last_run_status: run.status }).label}
                      </span>
                      {run.latency_ms && (
                        <span className="text-3xs text-fg-faint tabular-nums shrink-0">
                          {(run.latency_ms / 1000).toFixed(1)}s
                        </span>
                      )}
                      <span className="flex-1 min-w-0 text-2xs text-fg-secondary truncate">
                        {run.summary ?? (run.error_message ? run.error_message.slice(0, 60) : '')}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-3xs text-fg-faint tabular-nums">
                          <RelativeTime value={run.started_at} />
                        </span>
                        {isExpanded
                          ? <IconChevronUp className="h-3 w-3 text-fg-faint shrink-0" />
                          : <IconChevronDown className="h-3 w-3 text-fg-faint shrink-0" />
                        }
                      </div>
                    </Btn>

                    {/* Expanded run detail */}
                    {isExpanded && (
                      <div className="px-3 pb-3">
                        <RunDetail run={run} projectId={projectId} storyId={storyId} isDirectFetch={isDirectFetch} />
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
        </div>
      </div>
      {confirmDelete && story ? (
        <ConfirmDialog confirmKind="destructive"
          title={`Delete "${story.name}"?`}
          body="The story, its schedule and its run history are removed. This cannot be undone. To pause it instead, use Turn off."
          confirmLabel="Delete story"
          tone="danger"
          loading={deleting}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={deleteStory}
        />
      ) : null}
    </Drawer>
    </>
  )
}

// ── Page ───────────────────────────────────────────────────────────────────

// ── Pending-review story type ──────────────────────────────────────────────

interface PendingReviewStory {
  id: string
  name: string
  source: string
  origin_story_node_id: string | null
  automation_mode: string
  approval_status: string
  generated_pr_url: string | null
  created_at: string
}

export function QaCoveragePage() {
  const projectId = useActiveProjectId()
  const setup = useSetupStatus(projectId)
  // One app's tests, including while All apps is selected. The header names
  // that app from the last setup list so the scope is not blank for the
  // whole load.
  const appName = setup.data
    ? (setup.activeProject?.project_name?.trim() || null)
    : readRememberedProjectName(projectId)
  const { has, canEditProject } = useEntitlements()
  const inventoryEnabled = has('inventory_v2')
  const { success: toastSuccess, error: toastError } = useToast()
  const proof = useVerifyItsYou()
  const [searchParams, setSearchParams] = useSearchParams()
  const highlightId = searchParams.get('highlight') ?? searchParams.get('story') ?? ''
  // ?story= opens the drawer directly (e.g. from Slack "View run" links).
  // ?run= can preselect a specific run inside the drawer (handled in StoryDrawer).
  const storyParam = searchParams.get('story')
  const [selectedStoryId, setSelectedStoryId] = useState<string | null>(storyParam)
  // In-app links (e.g. "Top failing story →") change ?story= on the mounted
  // page; the useState initialiser alone only covered a fresh load.
  useEffect(() => {
    if (storyParam) setSelectedStoryId(storyParam)
  }, [storyParam])
  // ?tab= drives the grid filter (stat cards, banner CTAs, server topPriorityTo).
  const filter = resolveQaCoverageFilter(searchParams)
  const setFilter = useCallback(
    (next: QaCoverageFilter) => {
      setSearchParams((prev) => {
        const p = new URLSearchParams(prev)
        p.delete('status')
        if (next === 'all') p.delete('tab')
        else p.set('tab', next)
        return p
      }, { replace: true })
    },
    [setSearchParams],
  )
  const [showCreate, setShowCreate] = useState(false)
  const [queuedIds, setQueuedIds] = useState<Set<string>>(new Set())
  const [approvingIds, setApprovingIds] = useState<Set<string>>(new Set())
  const [optimisticHiddenIds, setOptimisticHiddenIds] = useState<Set<string>>(new Set())
  const [confirmReject, setConfirmReject] = useState<PendingReviewStory | null>(null)

  const { data, loading, error, reload } = usePageData<{ coverage: QaStoryCoverage[] }>(
    projectId ? `/v1/admin/projects/${projectId}/qa-coverage` : null,
    { deps: [projectId] },
  )

  const {
    data: qaStatsData,
    reload: reloadQaStats,
    isValidating: qaStatsValidating,
    lastFetchedAt: qaStatsFetchedAt,
  } = usePageData<QaCoverageStats>(
    projectId ? `/v1/admin/projects/${projectId}/qa-coverage/stats` : null,
    { deps: [projectId] },
  )
  const qaStats = qaStatsData ?? EMPTY_QA_COVERAGE_STATS

  const { data: pendingData, reload: reloadPending } = usePageData<{ stories: PendingReviewStory[] }>(
    inventoryEnabled && projectId
      ? `/v1/admin/inventory/${projectId}/stories/pending-review`
      : null,
    { deps: [projectId, inventoryEnabled] },
  ) // gated by inventory_v2 — avoids 402 + UpgradeNudge on Free and Builder

  const reloadAll = useCallback(() => {
    reload()
    reloadQaStats()
    reloadPending()
  }, [reload, reloadQaStats, reloadPending])

  const pendingReview = (pendingData?.stories ?? []).filter((s) => !optimisticHiddenIds.has(s.id))

  const coverage = data?.coverage ?? []
  // No tests at all: the page is one empty state with one "+ New story"
  // (2026-11-18 sweep: banner, a snapshot of zeros and the empty card said
  // it three times, with three buttons).
  const noStories = !loading && !error && data != null && coverage.length === 0 && pendingReview.length === 0
  const visibleCoverage = coverage.filter((c) => matchesQaCoverageFilter(c, filter))
  const lead = qaPageStatus(coverage, { pendingRuns: qaStats.pendingRuns, canEdit: canEditProject })

  // A highlighted card (stat link, banner, dashboard tile) can be far below
  // the fold; bring it into view once the grid has rendered.
  useEffect(() => {
    if (!highlightId || loading) return
    const el = document.getElementById(`qa-story-${highlightId}`)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [highlightId, loading, filter])

  const handleRunNow = useCallback(async (storyId: string) => {
    if (queuedIds.has(storyId)) return // prevent double-click
    const res = await apiFetch(`/v1/admin/projects/${projectId}/qa-stories/${storyId}/run`, {
      method: 'POST',
    })
    if (res.ok) {
      toastSuccess('Run queued — opening run history')
      setQueuedIds((prev) => new Set(prev).add(storyId))
      setSelectedStoryId(storyId) // auto-open drawer
      // Safety: always unblock the button after 90 s in case polling misses the completion
      setTimeout(() => {
        setQueuedIds((prev) => { const n = new Set(prev); n.delete(storyId); return n })
      }, 90_000)
      setTimeout(() => void reload(), 5000)
    } else if (res.error?.message?.includes('disabled') || (res as { error?: { code?: string } }).error?.code === 'Story is disabled') {
      toastError('This story is turned off. Open it and choose Turn on, then run it.')
    } else {
      toastError(res.error?.message ?? 'Failed to queue run')
    }
  }, [projectId, queuedIds, reload, toastSuccess, toastError])

  // "Run in the cloud": the story moves to the Firecrawl runner, so its schedule runs it
  // (a story set to run on your computer is skipped by every tick, qa-story-runner).
  const [switchingIds, setSwitchingIds] = useState<Set<string>>(new Set())
  const handleRunInCloud = useCallback(async (storyIds: readonly string[]) => {
    if (storyIds.length === 0) return
    setSwitchingIds((prev) => new Set([...prev, ...storyIds]))
    // Read each story first: one holding a Playwright script stays on your computer, because the
    // cloud runner would ignore the script and could pass without running the test.
    const stories = await Promise.all(
      storyIds.map((sid) => apiFetch<QaStoryFull>(`/v1/admin/projects/${projectId}/qa-stories/${sid}`)),
    )
    const switchable = storyIds.filter((_, i) => stories[i]!.ok && cloudCanRunScript(stories[i]!.data?.script))
    const scripted = storyIds.filter((_, i) => stories[i]!.ok && !cloudCanRunScript(stories[i]!.data?.script))
    const unread = storyIds.length - switchable.length - scripted.length
    const results = await Promise.all(
      switchable.map((sid) =>
        apiFetch(`/v1/admin/projects/${projectId}/qa-stories/${sid}`, {
          method: 'PATCH',
          body: JSON.stringify({ browser_provider: 'firecrawl_actions' }),
        }),
      ),
    )
    setSwitchingIds((prev) => { const n = new Set(prev); for (const sid of storyIds) n.delete(sid); return n })
    const failed = results.filter((r) => !r.ok)
    const moved = switchable.length - failed.length
    if (moved > 0) toastSuccess(moved === 1 ? 'It now runs in the cloud on its schedule' : `${moved} tests now run in the cloud on their schedule`)
    if (scripted.length > 0) {
      toastError(
        scripted.length === 1 && storyIds.length === 1
          ? 'This test is a Playwright script, which only runs on your computer. Copy its command and run it there.'
          : `${scripted.length} of these are Playwright scripts, which only run on your computer. Copy each one's command from its card.`,
      )
    }
    if (failed.length > 0 || unread > 0) {
      toastError(failed[0]?.error?.message ?? `${failed.length + unread} of ${storyIds.length} could not be switched. Try again.`)
    }
    reloadAll()
  }, [projectId, reloadAll, toastSuccess, toastError])

  const handleClearQueued = useCallback((storyId: string) => {
    setQueuedIds((prev) => { const n = new Set(prev); n.delete(storyId); return n })
  }, [])

  const handleApproval = useCallback(async (storyId: string, status: 'approved' | 'rejected') => {
    setApprovingIds((prev) => new Set(prev).add(storyId))
    // Optimistic: hide the row immediately so the list updates without waiting for the API
    setOptimisticHiddenIds((prev) => new Set(prev).add(storyId))
    // Approving an acceptance check is its approval (D20): the server then asks for "Verify it's
    // you", and only then. Cancelled: nothing changed, so the row comes back.
    const name = (pendingData?.stories ?? []).find((s) => s.id === storyId)?.name ?? 'This test'
    const res = await withPersonProof(
      proof.ask,
      { title: "Verify it's you: approve the acceptance check", action: 'approve an acceptance check', items: [name], gate: true },
      (withProof) => apiFetch(`/v1/admin/inventory/${projectId}/stories/${storyId}/approval`, {
        method: 'PATCH',
        body: JSON.stringify({ status, ...(withProof ? { personProof: true } : {}), ...automationField() }),
      }),
      { upfront: false },
    )
    setApprovingIds((prev) => { const n = new Set(prev); n.delete(storyId); return n })
    if (!res) {
      setOptimisticHiddenIds((prev) => { const n = new Set(prev); n.delete(storyId); return n })
      return
    }
    if (res.ok) {
      toastSuccess(status === 'approved' ? 'Test approved and enabled' : 'Test rejected and turned off')
      reloadPending()
      reload()
    } else {
      // Rollback: restore the row if the API call failed
      setOptimisticHiddenIds((prev) => { const n = new Set(prev); n.delete(storyId); return n })
      toastError(res.error?.message ?? 'Failed to update approval')
    }
  }, [projectId, pendingData, proof.ask, reload, reloadPending, toastSuccess, toastError])

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-qa-coverage">
      {proof.dialog}
      <PageHeaderBar
        title="Scheduled tests"
        icon={<IconQaCoverage />}
        projectScope={appName}
        helpTitle="About Scheduled tests"
        helpWhatIsIt="Automated user-story tests that run on a schedule via Playwright (local), Browserbase (cloud), or Firecrawl. Each story is a natural-language prompt or a full Playwright script. Results appear in the run history: status, the failed assertions and, on Browserbase, a replay link."
        helpUseCases={[
          'Catch regressions in critical user flows before a release',
          'Run a test on demand after a deploy to verify the fix landed',
          'Use Browserbase for CI-like confidence without managing infrastructure',
        ]}
        helpHowToUse="Click + New test to add a test. Click a story card to open the run history drawer. Click Run now to trigger an immediate run."
      >
        {!noStories && (
        <Btn kind="save" glyph="edit" size="sm" className="whitespace-nowrap" disabled={!canEditProject} title={canEditProject ? undefined : 'Viewers have read-only access. Ask a team owner or admin.'} onClick={() => setShowCreate(true)}>
          + New test
        </Btn>
        )}
      </PageHeaderBar>

      {/* The lead: what is wrong, why, and the one button that fixes it (2026-11-19). It is read
          from the story list itself, so it names the same stories the cards below show. */}
      {data != null && !noStories && (
        <PagePosture
          slots={[
            {
              priority: POSTURE_PRIORITY.status,
              children: (
                <PageStatus
                  ariaLabel="Scheduled tests status"
                  tone={lead.tone}
                  sentence={lead.sentence}
                  freshness={{ at: qaStatsFetchedAt, isValidating: qaStatsValidating || loading }}
                  metrics={toMetrics([
                    { label: 'Passing', value: lead.passing, tone: 'ok', to: qaCoverageLinks.passing, hint: 'Tests whose finished runs passed at least 80% of the time in the last 24 hours.' },
                    { label: 'Failing', value: lead.failing, tone: lead.failing > 0 ? 'danger' : 'neutral', to: qaCoverageLinks.failing, hint: 'Tests whose finished runs passed less than 80% of the time in the last 24 hours.' },
                    {
                      label: 'Never ran',
                      value: lead.neverRan,
                      tone: lead.neverRan > 0 ? 'warn' : 'neutral',
                      hint: 'Turned-on tests the schedule skipped all day, so nothing was checked. One mark per test; each card says why.',
                      // One skipped mark per test, its name and reason on hover (2026-11-19).
                      visual:
                        lead.neverRanTests.length > 0 ? (
                          <span className="flex flex-wrap items-center gap-1" data-testid="qa-never-ran-marks">
                            {lead.neverRanTests.slice(0, 12).map((t) => (
                              <span key={t.id} title={`${t.name}: ${t.why}`}>
                                <StatusMark status="cancelled" label={`${t.name}: never ran`} />
                              </span>
                            ))}
                            {lead.neverRanTests.length > 12 && <span className="font-mono text-2xs font-bold text-fg-secondary">+{lead.neverRanTests.length - 12}</span>}
                          </span>
                        ) : undefined,
                    },
                  ])}
                  action={
                    lead.action.kind === 'open_failing' ? (
                      <Btn kind="open" size="sm" variant="primary" onClick={() => setSelectedStoryId((lead.action as { storyId: string }).storyId)}>
                        Open {lead.action.name}
                      </Btn>
                    ) : lead.action.kind === 'run_in_cloud' ? (
                      <Btn kind="run"
                        size="sm"
                        variant="primary"
                        loading={lead.action.storyIds.some((sid) => switchingIds.has(sid))}
                        onClick={() => void handleRunInCloud((lead.action as { storyIds: string[] }).storyIds)}
                        title="Switch these tests to the Firecrawl cloud runner, so their schedule runs them"
                        data-testid="qa-run-all-in-cloud"
                      >
                        {lead.action.storyIds.length === 1 ? 'Run it in the cloud' : `Run all ${lead.action.storyIds.length} in the cloud`}
                      </Btn>
                    ) : lead.action.kind === 'copy_cli' ? (
                      <CodeValue inline value={cliRunCommand(lead.action.storyId)} />
                    ) : (
                      <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reloadAll} loading={qaStatsValidating || loading}>
                        Refresh
                      </Btn>
                    )
                  }
                  data-testid="qa-status"
                />
              ),
            },
          ]}
        />
      )}

      {error && <ErrorAlert message={error} onRetry={reloadAll} />}

      {/* Generated tests waiting for a person: shown only when there are some. */}
      {pendingReview.length > 0 && (
      <Card className="p-4 space-y-3 ring-1 ring-warn/40 border-warn/30 bg-surface-raised">
        <div className="flex items-center gap-2">
          <IconQaCoverage className="h-4 w-4 text-warn" />
          <span className="text-sm font-semibold text-fg">Generated tests to review</span>
          <CountBadge count={pendingReview.length} tone="warn" label={`${pendingReview.length} generated tests to review`} />
        </div>
        <HelpNote>
          Mushi Mushi wrote these tests from your user stories or from a failing test. Approve to add one to the schedule, or reject to turn it off.
        </HelpNote>
          <div className="space-y-2">
            {pendingReview.map((story) => (
              <div key={story.id} className="flex items-center gap-3 p-2.5 rounded-md bg-surface-overlay border border-edge-subtle text-2xs">
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-fg truncate">{story.name}</p>
                  {story.origin_story_node_id && (
                    <p className="text-fg-muted">story: <code>{story.origin_story_node_id}</code></p>
                  )}
                </div>
                {story.generated_pr_url && (
                  <a href={story.generated_pr_url} target="_blank" rel="noreferrer" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity flex items-center gap-1">
                    <IconExternalLink className="h-3 w-3" />
                    PR
                  </a>
                )}
                <Btn kind="save"
                  size="sm"
                  variant="ghost"
                  loading={approvingIds.has(story.id)}
                  disabled={!canEditProject}
                  title={canEditProject ? undefined : 'Viewers have read-only access. Ask a team owner or admin.'}
                  onClick={() => void handleApproval(story.id, 'approved')}
                >
                  ✓ Approve
                </Btn>
                <Btn kind="destructive" glyph="stop"
                  size="sm"
                  variant="ghost"
                  loading={approvingIds.has(story.id)}
                  disabled={!canEditProject}
                  title={canEditProject ? undefined : 'Viewers have read-only access. Ask a team owner or admin.'}
                  onClick={() => setConfirmReject(story)}
                >
                  ✕ Reject
                </Btn>
              </div>
            ))}
          </div>
      </Card>
      )}

      {/* Story grid */}
      {loading && (
        <PanelSkeleton rows={4} label="Loading scheduled tests" inCard={false} />
      )}

      {!loading && !error && coverage.length === 0 && (
        <EmptyState
          title="No scheduled tests yet"
          description="A scheduled test walks through one user flow on a timer and tells you when it fails. Start with a Firecrawl story: no setup needed."
          action={
            <Btn kind="save" glyph="edit" size="sm" className="whitespace-nowrap" disabled={!canEditProject} title={canEditProject ? undefined : 'Viewers have read-only access. Ask a team owner or admin.'} onClick={() => setShowCreate(true)}>
              + New test
            </Btn>
          }
        />
      )}

      {/* The runner guide sits under the call to action, collapsed: it answers
          "which runner?" once someone is about to add a story, and never pushes
          "+ New story" below the fold (round-2 sweep 2026-11-18). */}
      {!loading && !error && coverage.length === 0 && <QaProviderGuideCard />}

      {!loading && coverage.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter stories">
          {QA_COVERAGE_FILTERS.map((f) => {
            const count = coverage.filter((c) => matchesQaCoverageFilter(c, f.id)).length
            const active = filter === f.id
            return (
              <Btn
                key={f.id}
                size="sm"
                variant={active ? 'primary' : 'ghost'}
                aria-pressed={active}
                onClick={() => setFilter(f.id)}
              >
                {f.label} <span className="tabular-nums opacity-70">{count}</span>
              </Btn>
            )
          })}
        </div>
      )}

      {!loading && coverage.length > 0 && visibleCoverage.length === 0 && (
        <p className="text-2xs text-fg-muted">
          No stories match this filter.{' '}
          <Btn kind="open" size="sm" variant="ghost" onClick={() => setFilter('all')}>
            Show all stories
          </Btn>
        </p>
      )}

      {!loading && visibleCoverage.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {visibleCoverage.map((c) => (
            <div key={c.story_id} id={`qa-story-${c.story_id}`} className="min-w-0">
              <StoryCard
                coverage={c}
                isQueued={queuedIds.has(c.story_id)}
                onRunNow={canEditProject ? handleRunNow : undefined}
                onSelect={setSelectedStoryId}
                highlighted={c.story_id === highlightId}
                onRunInCloud={canEditProject ? (sid) => void handleRunInCloud([sid]) : undefined}
                switching={switchingIds.has(c.story_id)}
              />
            </div>
          ))}
        </div>
      )}

      {/* Story drawer */}
      {selectedStoryId && projectId && (
        <StoryDrawer
          key={selectedStoryId}
          storyId={selectedStoryId}
          projectId={projectId}
          isQueued={queuedIds.has(selectedStoryId)}
          onRunNow={handleRunNow}
          onStoryChanged={reloadAll}
          initialRunId={searchParams.get('run') ?? undefined}
          onClose={() => {
            handleClearQueued(selectedStoryId)
            setSelectedStoryId(null)
            // Clean up URL params so back-button / sharing don't re-open drawer
            setSearchParams((prev) => {
              const next = new URLSearchParams(prev)
              next.delete('story')
              next.delete('run')
              return next
            }, { replace: true })
          }}
        />
      )}

      {confirmReject ? (
        <ConfirmDialog confirmKind="destructive"
          title={`Reject "${confirmReject.name}"?`}
          body="The generated test is turned off and leaves this review queue. You can turn it back on later from its card in the story grid (Turned off filter)."
          confirmLabel="Reject test"
          tone="danger"
          loading={approvingIds.has(confirmReject.id)}
          onCancel={() => setConfirmReject(null)}
          onConfirm={async () => {
            const id = confirmReject.id
            await handleApproval(id, 'rejected')
            setConfirmReject(null)
          }}
        />
      ) : null}

      {/* Create modal */}
      {showCreate && projectId && (
        <CreateStoryModal
          projectId={projectId}
          onClose={() => setShowCreate(false)}
          onCreated={reload}
        />
      )}
    </div>
  )
}
