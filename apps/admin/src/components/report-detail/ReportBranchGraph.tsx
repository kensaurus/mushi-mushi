/**
 * FILE: apps/admin/src/components/report-detail/ReportBranchGraph.tsx
 */

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { apiFetch } from '../../lib/supabase'
import { FixGitGraph, type FixTimelineEvent } from '../FixGitGraph'
import { Badge, DetailRows } from '../ui'
import { IconGit } from '../icons'
import { EmptySectionMessage } from './ReportClassification'
import {
  ActionPill,
  ActionPillRow,
  ContainedBlock,
  SignalChip,
} from './ReportSurface'
import type { ReportFixAttempt } from './types'
import { InsideCardContext } from '../../lib/insideCard'
import { CHIP_TONE, prStateTone } from '../../lib/chipTone'
import { MIN_BACKGROUND_REFRESH_MS } from '../../lib/useFocusRefresh'
import { fixAgentName } from '../../lib/fixAgentName'

interface Props {
  fix: ReportFixAttempt
  traceUrl?: string | null
  className?: string
  /** The batch PR the fix's own PR was folded into (reports.custom_metadata.folded_into), if any. */
  foldedInto?: { number: number; url: string | null } | null
}

/**
 * Whether the fix's own PR closed, and the PR that matters instead. Same read as the Fix progress
 * card (FixProgressStream): a fix shipped in a batch has merged_via_pr_* and shipped_at; since
 * 2026-12-05 its own PR stays closed (merged_at null). Rows written before that kept pr_state
 * 'merged' and merged_at, so merged_via_pr_* decides, not pr_state.
 * @internal Exported for tests only.
 */
export function readOwnPr(fix: ReportFixAttempt): {
  ownPrClosed: boolean
  shippedVia: { number: number; url: string | null } | null
} {
  const shippedVia = fix.merged_via_pr_number
    ? { number: fix.merged_via_pr_number, url: fix.merged_via_pr_url ?? null }
    : null
  return { ownPrClosed: shippedVia != null || (fix.pr_state === 'closed' && !fix.merged_at), shippedVia }
}

/**
 * Once the fix's own PR is closed, its state changes are history: "PR closed without merge" is no
 * failure when the fix shipped in another PR, and "draft" or "folded, waiting" is no longer pending.
 * @internal Exported for tests only.
 */
export function closedPrHistory(events: FixTimelineEvent[], ownPrClosed: boolean): FixTimelineEvent[] {
  if (!ownPrClosed) return events
  return events.map((e) =>
    e.kind === 'pr_state_changed' && (e.status === 'fail' || e.status === 'pending') ? { ...e, status: null } : e,
  )
}

const OPEN_KEY_PREFIX = 'mushi.report-branchgraph.open:'

function readOpen(fixId: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback
  try {
    const raw = window.localStorage.getItem(OPEN_KEY_PREFIX + fixId)
    if (raw == null) return fallback
    return raw === '1'
  } catch {
    return fallback
  }
}

function persistOpen(fixId: string, open: boolean) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(OPEN_KEY_PREFIX + fixId, open ? '1' : '0')
  } catch {
    /* best-effort */
  }
}

function ciTone(conclusion?: string | null, status?: string | null):
  | 'neutral'
  | 'info'
  | 'ok'
  | 'warn'
  | 'danger' {
  const c = conclusion?.toLowerCase()
  if (c === 'success') return 'ok'
  if (c === 'failure' || c === 'timed_out') return 'danger'
  if (c === 'action_required') return 'warn'
  const s = status?.toLowerCase()
  if (s === 'in_progress' || s === 'queued' || s === 'pending') return 'info'
  return 'neutral'
}

function ciLabel(fix: ReportFixAttempt): string {
  const c = fix.check_run_conclusion?.toLowerCase()
  if (c) return c.replace(/_/g, ' ')
  const s = fix.check_run_status?.toLowerCase()
  if (s) return s.replace(/_/g, ' ')
  return 'waiting for checks'
}

/** Checks have reported something for this attempt. */
function hasCiSignal(fix: ReportFixAttempt): boolean {
  return Boolean(fix.check_run_conclusion || fix.check_run_status)
}

function badgeToneClass(
  tone: 'neutral' | 'info' | 'ok' | 'warn' | 'danger',
): string {
  switch (tone) {
    case 'ok':
      return CHIP_TONE.ok
    case 'danger':
      return CHIP_TONE.danger
    case 'warn':
      return CHIP_TONE.warn
    case 'info':
      return CHIP_TONE.info
    default:
      return 'bg-surface-overlay text-fg-muted'
  }
}

const POLL_INTERVAL_MS = MIN_BACKGROUND_REFRESH_MS

/**
 * @internal Exported for tests only. Open by default only while there is something to watch or act on: the fix is still running, or it
 * failed. A finished fix's event log is history (live measure 2026-12-19: 149 of the bug page's 215
 * small-text elements were this panel, open on a fix that had finished days before). A person's own
 * choice, kept per fix, still wins.
 */
export function branchGraphOpenByDefault(fix: Pick<ReportFixAttempt, 'status'>): boolean {
  return fix.status === 'queued' || fix.status === 'running' || fix.status === 'failed'
}

export function ReportBranchGraph({ fix, traceUrl, className = '', foldedInto = null }: Props) {
  const [open, setOpen] = useState(() => readOpen(fix.id, branchGraphOpenByDefault(fix)))
  const [events, setEvents] = useState<FixTimelineEvent[] | null>(null)
  const [baseBranch, setBaseBranch] = useState<string | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [secondsToNextPoll, setSecondsToNextPoll] = useState<number>(POLL_INTERVAL_MS / 1000)
  const cancelledRef = useRef(false)

  // A newer attempt can replace `fix` without a remount. Reset per-fix state
  // with React's previous-prop pattern: state, not a ref mutated in render,
  // so a discarded render cannot skip the reset.
  const [prevFixId, setPrevFixId] = useState(fix.id)
  if (prevFixId !== fix.id) {
    setPrevFixId(fix.id)
    setOpen(readOpen(fix.id, true))
    setEvents(null)
    setBaseBranch(null)
    setLoadError(false)
    setSecondsToNextPoll(POLL_INTERVAL_MS / 1000)
  }

  // A closed PR's CI result is history: no CI chip, no CI row, no polling for it.
  const { ownPrClosed, shippedVia } = readOwnPr(fix)
  const folded = ownPrClosed && !shippedVia ? foldedInto : null
  const isLive = fix.status === 'queued' || fix.status === 'running'
  const isCiPending = (() => {
    if (ownPrClosed) return false
    const c = fix.check_run_conclusion?.toLowerCase()
    if (c) return false
    const s = fix.check_run_status?.toLowerCase()
    return s === 'in_progress' || s === 'queued' || s === 'pending'
  })()
  const shouldPoll = isLive || isCiPending
  const prLabel = fix.pr_number ? `PR #${fix.pr_number}` : 'PR'

  useEffect(() => {
    cancelledRef.current = false
    let timer: ReturnType<typeof setInterval> | null = null
    let countdownTimer: ReturnType<typeof setInterval> | null = null

    const load = async () => {
      try {
        const res = await apiFetch<{ events: FixTimelineEvent[]; base_branch?: string | null }>(
          `/v1/admin/fixes/${fix.id}/timeline`,
        )
        if (cancelledRef.current) return
        if (res.ok && res.data) {
          setEvents(res.data.events)
          setBaseBranch(res.data.base_branch ?? null)
        } else setLoadError(true)
      } catch {
        if (!cancelledRef.current) setLoadError(true)
      }
      if (!cancelledRef.current) {
        setSecondsToNextPoll(POLL_INTERVAL_MS / 1000)
      }
    }

    void load()
    if (shouldPoll) {
      timer = setInterval(load, POLL_INTERVAL_MS)
      countdownTimer = setInterval(() => {
        if (cancelledRef.current) return
        setSecondsToNextPoll((prev) => (prev > 1 ? prev - 1 : POLL_INTERVAL_MS / 1000))
      }, 1000)
    }

    return () => {
      cancelledRef.current = true
      if (timer) clearInterval(timer)
      if (countdownTimer) clearInterval(countdownTimer)
    }
  }, [fix.id, shouldPoll])

  const toggle = () => {
    setOpen((prev) => {
      const next = !prev
      persistOpen(fix.id, next)
      return next
    })
  }

  const tone = ciTone(fix.check_run_conclusion, fix.check_run_status)
  const ciSignalTone =
    tone === 'ok' ? 'info' : tone === 'danger' ? 'danger' : tone === 'warn' ? 'warn' : 'neutral'

  const metaRows = [
    fix.branch
      ? {
          label: 'Branch',
          value: (
            <code className={`rounded-sm ${CHIP_TONE.neutral} px-1.5 py-px font-mono text-2xs`}>
              {fix.branch}
            </code>
          ),
          wrap: true,
        }
      : null,
    // No PR, no checks: a fix that failed before its PR has no CI row at all
    // (it read "CI not started" beside "Fix failed", the live page, 2026-11-30).
    fix.pr_url && !ownPrClosed
      ? {
          label: 'CI status',
          value: <Badge className={badgeToneClass(tone)}>{ciLabel(fix)}</Badge>,
        }
      : null,
    ownPrClosed
      ? { label: 'PR state', value: <Badge tone="neutral">closed</Badge> }
      : fix.pr_state
        ? {
            label: 'PR state',
            value: (
              <Badge tone={prStateTone(fix.pr_state)}>
                {fix.pr_state}
              </Badge>
            ),
          }
        : null,
    fix.commit_sha
      ? {
          label: 'Commit',
          value: (
            <code className={`rounded-sm ${CHIP_TONE.neutral} px-1.5 py-px font-mono text-2xs tabular-nums`}>
              {fix.commit_sha.slice(0, 7)}
            </code>
          ),
        }
      : null,
    fix.files_changed && fix.files_changed.length > 0
      ? {
          label: 'Diff size',
          value: (
            <span className="inline-flex items-center gap-1">
              <SignalChip tone="neutral">
                {fix.files_changed.length} file{fix.files_changed.length === 1 ? '' : 's'}
              </SignalChip>
              {fix.lines_changed != null && (
                <SignalChip tone="brand" className="tabular-nums">
                  {fix.lines_changed} lines
                </SignalChip>
              )}
            </span>
          ),
        }
      : null,
    // One agent name from the attempt's kind and model (ADR 0131 N3/N4, lib/fixAgentName.ts).
    fix.agent || fix.llm_model
      ? {
          label: 'Agent',
          value: <span className="text-2xs text-fg-secondary" data-testid="branch-graph-agent">{fixAgentName(fix)}</span>,
        }
      : null,
  ].filter(Boolean) as Array<{ label: string; value: ReactNode; wrap?: boolean }>

  return (
    <section
      className={`layout-section ${className}`}
      aria-label="Branch & PR timeline"
    >
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 rounded-sm text-left underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <IconGit />
          <span className="text-sm font-semibold text-fg">
            Branch & PR timeline
          </span>
          {shippedVia && <SignalChip tone="brand">Shipped in PR #{shippedVia.number}</SignalChip>}
          {folded && <SignalChip tone="neutral">Folded into PR #{folded.number}</SignalChip>}
          {fix.pr_number && (
            <SignalChip tone={ownPrClosed ? 'neutral' : 'brand'}>
              PR #{fix.pr_number}{ownPrClosed ? ' (closed)' : ''}
            </SignalChip>
          )}
          {hasCiSignal(fix) && !ownPrClosed ? (
            <SignalChip tone={ciSignalTone as 'info' | 'danger' | 'warn' | 'neutral'}>
              CI · {ciLabel(fix)}
            </SignalChip>
          ) : null}
          {shouldPoll && (
            <SignalChip tone="info" className="gap-1">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-info motion-safe:animate-pulse" aria-hidden />
              live · {secondsToNextPoll}s
            </SignalChip>
          )}
        </span>
        <Badge tone="neutral" className="shrink-0" aria-hidden>
          {open ? '▾' : '▸'}
        </Badge>
      </button>
      {open && (
        // This section is the card: what it holds draws no box of its own (ADR 0081).
        <InsideCardContext.Provider value>
          <div className="mt-3 space-y-2.5 border-t border-rule-subtle pt-3">
            {metaRows.length > 0 && <DetailRows dense items={metaRows} />}

            <ActionPillRow>
              {shippedVia && (
                <ActionPill href={shippedVia.url ?? undefined} tone="brand">
                  Shipped in PR #{shippedVia.number}{shippedVia.url ? ' ↗' : ''}
                </ActionPill>
              )}
              {folded && (
                <ActionPill href={folded.url ?? undefined} tone="neutral">
                  Folded into PR #{folded.number}{folded.url ? ' ↗' : ''}
                </ActionPill>
              )}
              {fix.pr_url && (
                <ActionPill href={fix.pr_url} tone={ownPrClosed ? 'neutral' : 'brand'}>
                  {ownPrClosed ? `${prLabel} (closed)` : `View ${prLabel}`} ↗
                </ActionPill>
              )}
              {traceUrl && (
                <ActionPill href={traceUrl} tone="neutral">
                  Langfuse trace ↗
                </ActionPill>
              )}
              {fix.branch && fix.pr_url && (
                <ActionPill
                  href={`${fix.pr_url.replace(/\/pull\/\d+.*/, '')}/tree/${encodeURIComponent(fix.branch)}`}
                  tone="neutral"
                >
                  Branch on GitHub ↗
                </ActionPill>
              )}
            </ActionPillRow>

            <ContainedBlock label="Pipeline events" tone="muted">
              {events ? (
                events.length === 0 ? (
                  <EmptySectionMessage
                    text="No timeline events yet."
                    hint="The fix worker will post branch, commit, and PR updates here as it runs."
                  />
                ) : (
                  <FixGitGraph
                    events={closedPrHistory(events, ownPrClosed)}
                    prUrl={fix.pr_url}
                    prNumber={fix.pr_number}
                    // The branch line names its own PR's state; a closed PR's "merged" would be the batch's.
                    prState={ownPrClosed ? null : fix.pr_state}
                    branchName={fix.branch}
                    baseBranch={baseBranch}
                    commitSha={fix.commit_sha}
                    agentModel={fixAgentName(fix)}
                    filesChanged={fix.files_changed}
                    linesChanged={fix.lines_changed}
                  />
                )
              ) : loadError ? (
                <EmptySectionMessage
                  text="Could not load timeline."
                  hint="It will retry on the next refresh."
                />
              ) : (
                <p className="text-xs text-fg-faint">Loading timeline…</p>
              )}
            </ContainedBlock>
          </div>
        </InsideCardContext.Provider>
      )}
    </section>
  )
}
