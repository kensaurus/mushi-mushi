/**
 * FILE: apps/admin/src/components/FixProgressStream.tsx
 * PURPOSE: V5.3 §2.10 — visualize the live PDCA loop on a single report.
 *          Shows the agent's progress (queued → running → completed) with
 *          PR + Langfuse + CI links the moment the worker writes them.
 *          Also pulls the latest fix_attempts row so historic attempts and
 *          the rationale are visible alongside in-flight progress.
 */

import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/supabase'
import { usePlatformIntegrations } from '../lib/usePlatformIntegrations'
import { Card, Skeleton, Badge } from './ui'
import { ActionPill, ActionPillRow, ContainedBlock } from './report-detail/ReportSurface'
import type { DispatchState } from '../lib/dispatchFix'
import { CHIP_TONE, chipToneKeyOf } from '../lib/chipTone'
import { readFixCi } from '../lib/ciInfra'
import { agentFlaggedFix, verdictFromError } from '../lib/pdcaAct'
import { ProposedFix } from './fixes/ProposedFix'
import { HelpNote } from './ui/HelpNote'
import type { CiInfraVerdict } from '../lib/ciTypes'

interface FixAttempt {
  id: string
  status: string
  agent: string
  branch?: string
  pr_url?: string
  pr_number?: number
  rationale?: string
  summary?: string
  files_changed?: string[]
  lines_changed?: number
  llm_model?: string | null
  llm_input_tokens?: number | null
  llm_output_tokens?: number | null
  langfuse_trace_id?: string | null
  check_run_status?: string | null
  check_run_conclusion?: string | null
  ci_infra?: CiInfraVerdict | null
  pr_state?: string | null
  merged_at?: string | null
  /** The merged PR the fix shipped in when its own PR closed unmerged (a batch, F1). */
  merged_via_pr_number?: number | null
  merged_via_pr_url?: string | null
  review_passed?: boolean
  review_reasoning?: string | null
  error?: string
  /** The agent's no-PR answer (already_fixed, not_actionable, …) when it opened no PR. */
  failure_category?: string | null
  started_at: string
  completed_at?: string
}

const STAGE_LABEL: Record<string, string> = {
  queueing: 'Queueing',
  queued: 'Queued',
  running: 'Agent running',
  completed: 'Completed',
  failed: 'Failed',
}

const STAGE_TONE: Record<string, string> = {
  idle: 'bg-surface-overlay text-fg-muted',
  queueing: CHIP_TONE.info,
  queued: CHIP_TONE.info,
  running: `${CHIP_TONE.info} animate-pulse`,
  completed: CHIP_TONE.ok,
  failed: CHIP_TONE.danger,
}

function totalTokens(a: FixAttempt | null): string | null {
  if (!a) return null
  const t = (a.llm_input_tokens ?? 0) + (a.llm_output_tokens ?? 0)
  if (t === 0) return null
  if (t >= 1_000) return `${(t / 1_000).toFixed(1)}k tokens`
  return `${t} tokens`
}

interface Props {
  reportId: string
  dispatchState: DispatchState
  /**
   * False when the report has no fix attempt on record. Then, until a dispatch
   * starts, there is nothing to hydrate and the panel renders nothing, so the
   * /v1/admin/fixes list read is skipped (REPORT C: one wasted call on every
   * open of an unfixed report). Defaults to true for other callers.
   */
  hasFixHistory?: boolean
  /** The page already shows the attempt's raw error once (the bug page's Details fold): leave it out here. */
  attemptErrorShownAbove?: boolean
  /** The batch PR the report's fix PR was folded into (reports.custom_metadata.folded_into), if any. */
  foldedInto?: number | null
  /**
   * The bug page's read of its fix PR against the base (ci-sync, F4): the CI pill says "Conflicts
   * with <base>" instead of "CI passed" for that attempt. The fixes list read here does not carry it.
   */
  prConflict?: { fixId: string; mergeableState: string | null; baseRef: string | null } | null
}

export function FixProgressStream({ reportId, dispatchState, hasFixHistory = true, attemptErrorShownAbove = false, foldedInto = null, prConflict = null }: Props) {
  const [latest, setLatest] = useState<FixAttempt | null>(null)
  const [loading, setLoading] = useState(true)
  const platform = usePlatformIntegrations()

  // Hydrate the fix_attempts row for this report whenever the live SSE
  // dispatch stream advances. The dispatch SSE (consumed by useDispatchFix)
  // already pushes status updates in real time — so we only need to reload
  // the rich attempt metadata (rationale, files changed, tokens) on each
  // status transition, plus once on mount for any historic attempt. This
  // replaces the previous 5s poll, which kept hammering /v1/admin/fixes for
  // every visitor to a report page even when nothing was happening.
  const dispatchStatus = dispatchState.status
  useEffect(() => {
    if (!hasFixHistory && dispatchStatus === 'idle') {
      setLatest(null)
      setLoading(false)
      return
    }
    let cancelled = false
    const fetchLatest = async () => {
      // Ask for this report's newest attempt. The unfiltered list stops at the
      // 50 newest fixes, so an older report's fix never showed here.
      const res = await apiFetch<{ fixes: FixAttempt[] }>(
        `/v1/admin/fixes?report_id=${encodeURIComponent(reportId)}&limit=1`,
      )
      if (cancelled) return
      if (res.ok && res.data) {
        setLatest(res.data.fixes[0] ?? null)
      }
      setLoading(false)
    }
    void fetchLatest()
    return () => { cancelled = true }
  }, [reportId, dispatchStatus, hasFixHistory])

  const stage = dispatchState.status
  // while we fetch the historic attempt, show a layout-shaped
  // placeholder *only* if the live dispatch is in flight — the UI then
  // visibly reserves the row instead of silently popping in once the
  // network round-trip completes. Pre-dispatch reports stay clean.
  const isInFlightStage = stage === 'queueing' || stage === 'queued' || stage === 'running'
  if (loading) {
    if (!isInFlightStage) return null
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label="Loading fix progress"
        className="rounded-md border border-edge-subtle bg-surface-raised/40 px-3 py-2.5 mb-3 space-y-2"
      >
        <div className="flex items-center gap-2">
          <Skeleton className="h-4 w-20 rounded" />
          <Skeleton className="h-3 w-24" />
        </div>
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-2/3" />
      </div>
    )
  }
  if (stage === 'idle' && !latest) return null

  const traceUrl = platform.traceUrl(latest?.langfuse_trace_id)
  // The fix's own PR closed (P-SBC4, 2026-12-04): its CI result is history, never a red badge under a
  // page that says the bug is live through the batch that shipped it. Name the PR that matters instead.
  const shippedVia = latest?.merged_via_pr_number ? { number: latest.merged_via_pr_number, url: latest.merged_via_pr_url ?? null } : null
  const ownPrClosed = !dispatchState.prUrl && (shippedVia != null || (latest?.pr_state === 'closed' && !latest.merged_at))
  const isInFlight = isInFlightStage
  const tokenStr = totalTokens(latest)

  return (
    <Card  className="px-3 py-2.5 mb-3">
      {/* Wraps, and the model id breaks anywhere: an id like "grok-4.7?reasoning_effort=xhigh&context=500k"
          has no space to break at, and on one unshrinkable line it pushed the report page past
          390 px with a sideways scrollbar (walk r9 NEW 9). */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 mb-1.5" data-testid="fix-progress-head">
        <div className="flex min-w-0 items-center gap-2">
          {/* Only a live dispatch gets a chip. Idle read "Not started" beside a failed
              attempt, and a finished dispatch's "Completed" beside red CI: the page
              header owns the bug's state (BugStateBar, ADR 0075 §4). */}
          {isInFlight ? (
            <Badge tone={chipToneKeyOf(STAGE_TONE[stage])}>
              {STAGE_LABEL[stage] ?? stage}
            </Badge>
          ) : null}
          <span
            title="Each automatic fix goes through four steps: plan it, write it, check it, ship it."
            className="text-sm font-semibold text-fg"
          >
            Fix progress
          </span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-2xs">
          {latest?.llm_model && <span className="min-w-0 font-mono text-fg-faint wrap-anywhere" data-testid="fix-progress-model">{latest.llm_model}</span>}
          {tokenStr && <span className="whitespace-nowrap text-fg-faint">{tokenStr}</span>}
        </div>
      </div>

      {dispatchState.error && (
        <ContainedBlock tone="warn" label="Could not start the fix">
          <p className="text-2xs text-danger wrap-break-word text-pretty">{dispatchState.error}</p>
        </ContainedBlock>
      )}

      {isInFlight && (
        <ContainedBlock tone="info">
          <HelpNote>
            The fix-worker is generating a structured patch with your BYOK key. Status updates stream in live; you can close this page without losing progress — the work continues server-side.
          </HelpNote>
        </ContainedBlock>
      )}

      {/* Three plain sentences from the diff; the agent's own explanation behind "Show agent log".
          The error stays in its own block below, so it is not in the log twice. */}
      {latest && stage !== 'queueing' ? (
        <ProposedFix
          attempt={{ summary: latest.summary, rationale: latest.rationale, files_changed: latest.files_changed, lines_changed: latest.lines_changed }}
          className="mt-1.5"
        />
      ) : null}

      <ActionPillRow className="mt-2">
        {shippedVia && !dispatchState.prUrl && (
          <ActionPill href={shippedVia.url ?? undefined} tone="brand">
            Shipped in PR #{shippedVia.number}{shippedVia.url ? ' ↗' : ''}
          </ActionPill>
        )}
        {ownPrClosed && !shippedVia && foldedInto != null && (
          <ActionPill tone="neutral">Folded into PR #{foldedInto}</ActionPill>
        )}
        {(dispatchState.prUrl ?? latest?.pr_url) && (
          <ActionPill href={dispatchState.prUrl ?? latest?.pr_url} tone={ownPrClosed ? 'neutral' : 'brand'}>
            {ownPrClosed ? `PR${latest?.pr_number ? ` #${latest.pr_number}` : ''} (closed)` : `View PR${latest?.pr_number ? ` #${latest.pr_number}` : ''}`} ↗
          </ActionPill>
        )}
        {traceUrl && (
          <ActionPill href={traceUrl} tone="neutral">
            Langfuse trace ↗
          </ActionPill>
        )}
        {!ownPrClosed && (latest?.check_run_conclusion || latest?.ci_infra?.infra) && (() => {
          // An infra stop is a warning and a plain cancel is neutral (ADR 0033).
          const ci = readFixCi(prConflict && prConflict.fixId === latest.id ? { ...latest, pr_mergeable_state: prConflict.mergeableState, pr_base_ref: prConflict.baseRef } : latest)
          return (
            <ActionPill tone={ci.tone} to={ci.infra ? '/ci' : undefined}>
              {ci.label}
            </ActionPill>
          )
        })()}
        {agentFlaggedFix(latest) && (
          <ActionPill tone="warn">Extra review flagged</ActionPill>
        )}
      </ActionPillRow>

      {/* An agent's answer (already fixed, nothing to change, …) is not an
          error: the recommendation above quotes it once. Printing it again
          here in red said the same thing three times (journey walk 2026-11-28). */}
      {latest?.error && stage !== 'failed' && !isAgentVerdict(latest) && !attemptErrorShownAbove && (
        // The raw text sits behind Details: it showed three times on one page (live walk 2026-12-01).
        <details className="group mt-1.5 text-2xs" data-testid="fix-progress-attempt-error">
          <summary className="cursor-pointer list-none text-fg-secondary hover:text-fg">
            <span className="inline-block transition-transform group-open:rotate-90" aria-hidden="true">▸</span> The last attempt stopped with an error. Details
          </summary>
          <p className="mt-1 font-mono text-2xs text-danger wrap-anywhere">{latest.error}</p>
        </details>
      )}
    </Card>
  )
}

const AGENT_VERDICTS = new Set(['already_fixed', 'not_actionable', 'wrong_repo', 'needs_human'])

/** The attempt ended with the agent's answer rather than a breakage. */
function isAgentVerdict(attempt: FixAttempt): boolean {
  return AGENT_VERDICTS.has(attempt.failure_category ?? '') || verdictFromError(attempt.error) !== null
}
