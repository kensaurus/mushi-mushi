/**
 * FILE: apps/admin/src/components/fixes/FixesFirstView.tsx
 * PURPOSE: The pieces /fixes shows besides the list of fixes (ADR 0069,
 *          "Fixes is a list of fixes"):
 *
 *            - FixesReadyToMerge: open fix PRs the review said to merge about
 *              their latest commit, with CI green (countDefinitions
 *              `isReadyToMerge`). "Merge when ready" queues them (ADR 0041).
 *              It renders nothing when there are none: it is an action, not
 *              a card to keep empty above the list.
 *            - FixesReleaseTrain: the five stations and the train on the
 *              tracks, the same picture and counts as Home and /pipeline.
 *            - FixesStoppedReasons: the reports auto-fix stopped on, one row
 *              per reason, each with its own Retry (it spends LLM budget),
 *              only where a retry can help.
 *
 *          The release train and the stopped reasons live inside the page's
 *          collapsed "Automation" section; Ready to merge sits above the list.
 */

import { AGENT_OUT_OF_USAGE_BUCKET } from '../../lib/agentOutOfUsage'
import { Link } from 'react-router-dom'
import { Btn, Section } from '../ui'
import { BarCell } from '../signal/BarCell'
import { StatusPill } from '../signal/StatusMark'
import { VitalText } from '../signal/VitalText'
import { IconAlertTriangle, IconCheck, IconReleases } from '../icons'
import { ReleaseStations, ReleaseTrainLine } from '../release/ReleaseStations'
import { stationsFromStages, trainNow } from '../../lib/releaseStations'
import { isReadyToMerge, pipelineApprovedGreen } from '../../lib/countDefinitions'
import { failureCause, fixCauseLabel, fixReportLabel, needsAttention } from '../../lib/fixReportTruth'
import { pluralize } from '../../lib/format'
import type { PipelineData } from '../../lib/pipeline'
import type { FixAttempt } from './types'
import { stuckViewHref } from '../../lib/stuckView'

/** Causes a new run repeats: the agent's own verdict that this is not a code change. */
const RETRY_REPEATS = new Set(['already_fixed', 'not_actionable', 'wrong_repo'])
/**
 * "Needs a person": the same agent gives the same answer, but another one may not (user-walk
 * 2026-12-06: the fixer could not see the front end, Cursor fixed it). Retry it with the other agent.
 */
const RETRY_WITH_ANOTHER = 'needs_human'

/** Where a cause is fixed when it is a setting, not a retry. */
function causeFix(cause: string, agentsOut: boolean): { label: string; to: string } | null {
  // Out of credits now: the remedy is on Spend credits (another agent, or the
  // date they come back). Once they are back, these retry like any failure.
  if (cause === AGENT_OUT_OF_USAGE_BUCKET && agentsOut) return { label: 'See what to do', to: '/credits#agent-credits' }
  if (cause.endsWith('_key_rejected')) return { label: 'Fix the key', to: cause.startsWith('github') ? '/integrations/config#platform-card-github' : '/settings?tab=byok' }
  return null
}

/**
 * What to do about a cause a retry will not clear: each in its own words, linked to where
 * it is done. "A retry would stop the same way: the agent says this is not a code change"
 * used to sit under "Needs your decision" and "Code is in another repo" too, and "None of
 * these can be retried right now" gave no next step (owner's fresh-user review, 2026-11-16).
 */
function nextStep(cause: string, pipelineHref: string): { text: string; link: { label: string; to: string } | null } | null {
  switch (cause) {
    case 'needs_human':
      return { text: 'The agent says a person must decide. Open each to fix it yourself or dismiss it.', link: null }
    case 'already_fixed':
      return { text: 'The agent says the code already does this. Check, then close the ones that are fixed.', link: { label: 'Check and close', to: pipelineHref } }
    case 'not_actionable':
      return { text: 'Nothing in the report points to code. Add detail to the report, or dismiss it.', link: null }
    case 'wrong_repo':
      return { text: 'The code lives in another repo. Connect that repo to its app, or dismiss these.', link: { label: 'Connect a repo', to: '/connect' } }
    case 'pr_closed_unmerged':
      return { text: 'Closed without merging: reopen it on GitHub, or start a new fix.', link: null }
    case 'ci_failed':
      return { text: 'Their own CI is red.', link: { label: 'Send to CI repair', to: pipelineHref } }
    default:
      return null
  }
}

interface StoppedReason {
  cause: string
  label: string
  /** Reports stopped for this reason (their latest attempt). */
  fixes: FixAttempt[]
  /** Of those, the ones a retry can clear now. */
  retryable: FixAttempt[]
  /** Why there is no Retry, and what to do instead, when there is none. */
  noRetry: string | null
  /** The retry should go to another agent than the one that answered (needs_human). */
  otherAgent: boolean
  fix: { label: string; to: string } | null
}

/** Stopped reports grouped by why, biggest first. */
function stoppedReasons(fixes: FixAttempt[], agentsOut: boolean, pipelineHref: string): StoppedReason[] {
  const byCause = new Map<string, FixAttempt[]>()
  for (const f of fixes) {
    if (!needsAttention(f)) continue
    const cause = failureCause(f)
    byCause.set(cause, [...(byCause.get(cause) ?? []), f])
  }
  return [...byCause.entries()]
    .map(([cause, list]) => {
      const keyFix = causeFix(cause, agentsOut)
      const repeats = RETRY_REPEATS.has(cause)
      // needs_human is never retryable for automation (the same agent repeats); a person may send it to another.
      const retryable = repeats || keyFix ? [] : cause === RETRY_WITH_ANOTHER ? list : list.filter((f) => f.retryable === true)
      const step = retryable.length === 0 || cause === RETRY_WITH_ANOTHER ? nextStep(cause, pipelineHref) : null
      const noRetry =
        cause === AGENT_OUT_OF_USAGE_BUCKET && agentsOut
          ? "A retry goes to the same account, which is out of credits. Fix them with Claude Code on your own computer, or wait until the credits come back."
          : keyFix
            ? 'A retry fails the same way until the key works.'
            : step
              ? step.text
              : retryable.length === 0
                ? 'No retry is offered for these. Show them to see each one’s reason.'
                : null
      return { cause, label: fixCauseLabel(cause), fixes: list, retryable, noRetry, fix: keyFix ?? step?.link ?? null, otherAgent: cause === RETRY_WITH_ANOTHER && retryable.length > 0 }
    })
    .sort((a, b) => b.fixes.length - a.fixes.length)
}

/**
 * Fix attempts /pipeline files as stuck somewhere other than "approved and green, not
 * queued": a merge-queue row held on a conflict or a used-up key, an Opus hold, red CI.
 * A green check summary does not make those ready (report e96a66a9, PR 303).
 */
function pipelineHeld(pipeline: PipelineData | null): Set<string> {
  const out = new Set<string>()
  for (const stage of pipeline?.stages ?? [])
    for (const g of stage.groups) if (g.tone === 'stuck' && g.id !== 'not_queued') for (const i of g.items) out.add(i.id)
  return out
}

/** Ready to merge, one row per PR. */
function readyFixes(fixes: FixAttempt[], pipeline: PipelineData | null): FixAttempt[] {
  const approvedGreen = pipelineApprovedGreen(pipeline)
  const held = pipelineHeld(pipeline)
  const seen = new Set<string>()
  return fixes.filter((f) => {
    if (held.has(f.id) || !isReadyToMerge(f, approvedGreen) || !f.pr_url || seen.has(f.pr_url)) return false
    seen.add(f.pr_url)
    return true
  })
}

/** Fix attempts already in the merge queue, from the pipeline read (its items carry the queue row). */
function queuedFixIds(pipeline: PipelineData | null): Set<string> {
  const out = new Set<string>()
  for (const stage of pipeline?.stages ?? []) for (const g of stage.groups) for (const i of g.items) if (i.queueId) out.add(i.id)
  return out
}

/** Ready to merge and not queued yet: while there is one, merging is the page's first step. */
export function fixesToQueue(fixes: FixAttempt[], pipeline: PipelineData | null): FixAttempt[] {
  const queued = queuedFixIds(pipeline)
  return readyFixes(fixes, pipeline).filter((f) => !queued.has(f.id))
}

interface ReadyProps {
  fixes: FixAttempt[]
  pipeline: PipelineData | null
  busy: boolean
  /** Queue these PRs to merge when ready (ADR 0041). Absent for a viewer: the list, no buttons. */
  onQueue?: (fixes: FixAttempt[]) => void
}

export function FixesReadyToMerge({ fixes, pipeline, busy, onQueue }: ReadyProps) {
  const ready = readyFixes(fixes, pipeline)
  if (ready.length === 0) return null
  const queued = queuedFixIds(pipeline)
  const toQueue = fixesToQueue(fixes, pipeline)
  return (
    <Section
      // "Fixes": Pull requests' "Ready to merge (any PR)" also counts PRs that are not fixes.
      title={`Fixes ready to merge: ${ready.length}`}
      id="fixes-ready"
      icon={<IconCheck />}
      action={
        onQueue && toQueue.length > 0 ? (
          <Btn kind="send" glyph="merge" size="sm" variant="primary" loading={busy} onClick={() => onQueue(toQueue)} data-testid="fixes-ready-queue-all">
            Merge {toQueue.length === 1 ? 'it' : `${toQueue.length}`} when ready
          </Btn>
        ) : undefined
      }
    >
      <ul className="divide-y divide-edge-subtle" data-testid="fixes-ready-list">
        {ready.map((f) => (
          <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2" data-testid={`fixes-ready-${f.id}`}>
            <Link to={`/reports/${f.report_id}`} title={f.report_title ?? undefined} className="min-w-0 flex-1 basis-48 wrap-break-word text-xs font-medium text-fg hover:underline phone:basis-full">
              <VitalText text={fixReportLabel(f)} />
            </Link>
            <a href={f.pr_url} target="_blank" rel="noreferrer" className="font-mono text-2xs text-fg-secondary hover:underline">
              #{f.pr_number ?? '?'}
            </a>
            {/* Plain words, no model name (ADR 0069): the review approved this commit. */}
            <StatusPill status="passed" label="Approved" />
            <StatusPill status="passed" label="CI passed" />
            {queued.has(f.id) ? (
              <span data-testid={`fixes-ready-${f.id}-queued`}>
                <StatusPill status="waiting" label="In the merge queue" />
              </span>
            ) : onQueue && ready.length > 1 && (
              // One fix: the heading's button already merges it.
              <Btn kind="send" glyph="merge" size="sm" variant="ghost" disabled={busy} onClick={() => onQueue([f])} data-testid={`fixes-ready-${f.id}-queue`}>
                Merge when ready
              </Btn>
            )}
          </li>
        ))}
      </ul>
    </Section>
  )
}

function pipelinePath(projectId: string | null): string {
  return projectId ? `/pipeline?project=${encodeURIComponent(projectId)}` : '/pipeline'
}

export function FixesReleaseTrain({ pipeline, projectId }: { pipeline: PipelineData | null; projectId: string | null }) {
  if (!pipeline) return null
  const pipelineHref = pipelinePath(projectId)
  return (
    <Section title="On the way to a release" id="fixes-release" icon={<IconReleases />} action={<Link to={pipelineHref} className="text-xs text-link">Progress →</Link>}>
      <div className="space-y-2">
        <ReleaseStations stations={pipeline.stations ?? stationsFromStages(pipeline.stages)} href={pipelineHref} stuckHref={stuckViewHref(projectId)} testId="fixes-release-stations" />
        <p className="text-xs text-fg-secondary">
          <ReleaseTrainLine train={trainNow(pipeline.trains)} href={pipelineHref} />
        </p>
      </div>
    </Section>
  )
}

interface StoppedProps {
  fixes: FixAttempt[]
  projectId: string | null
  /** Reports auto-fix stopped on, from /v1/admin/fixes/stats: the status line's "Stopped". */
  stoppedTotal?: number
  busy: boolean
  /** Narrow the list to one cause. */
  onShowCause: (cause: string) => void
  /** Open the retry confirm for these reports. Absent when the reader may not start a fix (lib/fixGate). */
  onRetry?: (fixes: FixAttempt[], label: string, otherAgent?: boolean) => void
  /** In the Retry buttons' place when onRetry is absent (a viewer); null shows nothing (the role is loading). */
  retryNote?: string | null
  /** The fix agents are out of credits now (lib/agentCredits.ts): no Retry for the refused runs. */
  agentsOut?: boolean
}

export function FixesStoppedReasons({ fixes, projectId, stoppedTotal, busy, onShowCause, onRetry, retryNote = null, agentsOut = false }: StoppedProps) {
  const reasons = stoppedReasons(fixes, agentsOut, pipelinePath(projectId))
  if (reasons.length === 0) return null
  const listed = reasons.reduce((n, r) => n + r.fixes.length, 0)
  // The reasons come from the attempts loaded below (the newest 200), so they
  // can cover fewer reports than the status line's "Stopped 48" (it read 47).
  const stopped = Math.max(listed, stoppedTotal ?? 0)
  const maxStopped = Math.max(1, ...reasons.map((r) => r.fixes.length))
  return (
    <Section title={`Stopped: ${stopped} ${pluralize(stopped, 'report')}`} id="fixes-stopped" icon={<IconAlertTriangle />}>
      {/* The definition is the ⓘ on the Stopped number; only the coverage caveat stays. */}
      {stopped > listed && <p className="mb-2 text-xs text-fg-muted">Reasons for the newest {listed}.</p>}
      <ul className="divide-y divide-edge-subtle" data-testid="fixes-stopped-reasons">
        {reasons.map((r) => (
          <li key={r.cause} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2" data-testid={`fixes-stopped-${r.cause}`}>
            {/* How many stopped on this reason, as a bar against the biggest reason. */}
            <BarCell value={r.fixes.length} max={maxStopped} tone="danger" text={r.fixes.length} widthClass="w-12" className="shrink-0" />
            <button
              type="button"
              onClick={() => onShowCause(r.cause)}
              className="min-w-0 flex-1 basis-40 text-left text-xs font-medium text-fg hover:underline"
              title={`Show the ${r.fixes.length} stopped ${pluralize(r.fixes.length, 'report')} in the list below`}
            >
              {r.label}
            </button>
            {r.retryable.length > 0 && !onRetry && retryNote ? (
              <span className="text-xs text-fg-secondary" data-testid={`fixes-stopped-${r.cause}-viewer`}>{retryNote}</span>
            ) : null}
            {r.retryable.length > 0 && onRetry && (
              <Btn kind="fix"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => onRetry(r.retryable, r.label, r.otherAgent)}
                title={r.otherAgent ? 'Sends each report to another coding agent than the one that answered; spends LLM budget. You confirm first.' : 'Runs a coding agent again on each report; spends LLM budget. You confirm first.'}
                data-testid={`fixes-stopped-${r.cause}-retry`}
              >
                {r.otherAgent ? `Retry ${r.retryable.length} with another agent` : `Retry ${r.retryable.length}`}
              </Btn>
            )}
            {/* A needs-a-person stop keeps its guidance beside the retry with another agent. */}
            {(r.retryable.length === 0 || r.otherAgent) && (
              <span className="basis-full pl-24 text-2xs text-fg-muted sm:basis-auto sm:pl-0" data-testid={`fixes-stopped-${r.cause}-no-retry`}>
                {r.noRetry}
                {r.fix && (
                  <Link to={r.fix.to} className="ml-1.5 font-medium text-accent-foreground hover:text-accent underline underline-offset-2">
                    {r.fix.label} →
                  </Link>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
    </Section>
  )
}
