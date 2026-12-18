/**
 * FILE: apps/admin/src/components/reports/BugPanel.tsx
 * PURPOSE: One bug, beside the list (ADR 0147): how bad, what, where it stands, the next step, then the
 *          facts that used to be chips on every row, what is going on, and the way to the full report.
 *          The side panel and the preview drawer both draw it.
 *
 *          It is built from the list's own row, so it costs no read. `preview` adds what only the whole
 *          report has (the screenshot, the fix prompt, Sentry) once somebody opened the bug.
 */

import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, btnClassName, CopyButton, Loading, ProseBlock, Tooltip } from '../ui'
import { SentryContextPanel } from '../report-detail/SentryContextPanel'
import { EvidenceLadder } from '../evidence/EvidenceLadder'
import { StatusPill } from '../signal/StatusMark'
import { VitalText } from '../signal/VitalText'
import { gradedHappenedEvidence, reportEvidence } from '../../lib/assessment'
import { bugStateLabel, reportIsClosed } from '../../lib/bugState'
import { reportHeadline } from '../../lib/format'
import { isLocalDevUrl, LOCAL_DEV_TOOLTIP } from '../../lib/reportOrigin'
import { howSure, knownByWords } from '../../lib/reportProvenance'
import { reportDetailPath } from '../../lib/reportUrl'
import { CATEGORY_LABELS } from '../../lib/tokens'
import type { PreflightState } from '../../lib/useDispatchPreflight'
import { bugStory } from './bugStory'
import { BlastRadiusMeter, LookFirstChip, RowSeverity } from './ReportMetricCells'
import { BreakdownLink, FiledBy, reportWhere } from './ReportRowSummaryMeta'
import { FIX_VIEWER_LINE, type FixGate } from '../../lib/fixGate'
import { DispatchFixPreflight } from './DispatchFixPreflight'
import { SimilarReportsLink } from './SimilarReportsLink'
import { StatusStepper } from './StatusStepper'
import { hasUnseenReporterReply, rowOffersFix, type ReportRow } from './types'
import type { ReportPreviewState } from './useReportPreview'

/** What the page can do with the bug; the row itself only opens it. */
export interface BugActionsProps {
  onDismiss: (row: ReportRow) => void
  onDispatchFix: (row: ReportRow) => void
  onOpen: (row: ReportRow) => void
  dispatchBusy?: boolean
  preflight?: PreflightState
  /** All apps: this bug is in another app than the one the checklist was read for. */
  dispatchScopeNote?: string | null
  /** A viewer or a guest: says who can, in place of the buttons. */
  readOnly?: boolean
  /** This bug's app role (lib/fixGate): 'viewer' says who can; 'loading' shows no buttons yet. */
  fixGate?: FixGate
}

interface Props extends BugActionsProps {
  bug: ReportRow
  activeProjectId: string | null
  preview?: ReportPreviewState
  /** All apps: name the bug's app. */
  showApp?: boolean
  /** The folded group this bug stands for. */
  group?: { key: string; count: number; apps: number; expanded: boolean } | null
}

export function rowTitle(row: Pick<ReportRow, 'title' | 'summary' | 'description'>): string {
  const raw = row.title ?? row.summary ?? row.description
  return (typeof raw === 'string' && reportHeadline(raw)) || 'Untitled report'
}

/** States the steps already say; any other (Ready to review, Your decision, Fix failed) is shown. */
const SAID_BY_STEPS: ReadonlySet<string> = new Set(['new', 'diagnosed', 'drafting', 'live', 'closed'])

export function BugPanelBody({ bug, activeProjectId, preview, showApp = false, group, ...actions }: Props) {
  const detailPath = reportDetailPath(bug.id, activeProjectId)
  const story = bugStory(bug, rowTitle(bug))
  const state = bug.bug_state
  const people = (bug.unique_users ?? 0) > 0 ? bug.unique_users! : (bug.dedup_count ?? 1)
  const loaded = preview?.report ?? null

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="bug-panel-body">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <RowSeverity row={bug} />
          {bug.status === 'reopened' ? <StatusPill status="failed" label="Reopened" /> : null}
          {state && !SAID_BY_STEPS.has(state.state) && bug.status !== 'reopened' ? <Badge tone="info" dot>{bugStateLabel(state)}</Badge> : null}
          {hasUnseenReporterReply(bug) ? <Badge tone="accent" dot title="The reporter replied. Open the report to read it.">New reply</Badge> : null}
        </div>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">
          <VitalText text={rowTitle(bug)} />
        </h3>
      </div>

      <StatusStepper status={bug.status} />

      <BugActions key={bug.id} bug={bug} detailPath={detailPath} people={people} {...actions} />
      {/* The button already says it; its hover says why. */}
      {state?.action.label === 'Check the evidence' ? null : <LookFirstChip bugState={state} row={bug} />}

      {/* mushi-mushi-allowlist: fact labels share one 5.5rem column so values line up */}
      <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm text-fg" data-testid="bug-facts">
        <Fact label="How it broke">{bug.eb_primary && bug.eb_primary !== 'none' ? <BreakdownLink row={bug} /> : null}</Fact>
        <Fact label="Known by">{knownByWords(bug)}</Fact>
        <Fact label="How sure"><HowSure bug={bug} preview={preview} /></Fact>
        <Fact label="Reached">
          {people > 1 ? (
            <BlastRadiusMeter
              value={people}
              tooltip={(bug.unique_users ?? 0) > 0 ? `${people} people ran into this, in ${bug.dedup_count ?? 1} reports.` : `${people} reports of this.`}
            />
          ) : null}
        </Fact>
        <Fact label="App">{showApp ? bug.project_name : null}</Fact>
        <Fact label="Filed by"><FiledBy row={bug} /></Fact>
        <Fact label="Where">{reportWhere(bug)}</Fact>
        <Fact label="Sent from">
          {isLocalDevUrl(bug.environment?.url) ? (
            <Tooltip content={LOCAL_DEV_TOOLTIP}>
              <span className="cursor-help">Local dev</span>
            </Tooltip>
          ) : null}
        </Fact>
        <Fact label="Repeats">
          {group && group.count > 1 ? <SimilarReportsLink groupKey={group.key} variantCount={group.count} appCount={group.apps} expanded={group.expanded} className="px-0! text-sm!" /> : null}
        </Fact>
        {loaded ? (
          <>
            <Fact label="Kind">{loaded.category ? (CATEGORY_LABELS[loaded.category] ?? loaded.category) : null}</Fact>
            <Fact label="Report ID"><code className="text-2xs">{bug.id.slice(0, 8)}</code> <CopyButton value={bug.id} size="sm" label="Copy the report ID" /></Fact>
          </>
        ) : null}
      </dl>

      {story ? (
        <section className="border-t border-rule-subtle pt-3">
          <h4 className="text-sm font-semibold text-fg">What is going on</h4>
          <p className="mt-1 line-clamp-6 text-sm text-fg-secondary text-pretty wrap-break-word" title={story} data-testid="bug-story">
            {story}
          </p>
        </section>
      ) : null}

      <Link to={detailPath} className="inline-flex min-h-8 items-center self-start text-sm font-semibold text-accent-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-10" data-testid="bug-open-full">
        Open the full report<span aria-hidden="true" className="ml-1">›</span>
      </Link>

      {preview ? <PreviewEvidence preview={preview} story={story} /> : null}
    </div>
  )
}

/** One fact; a bug that has none of it shows no row. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children == null || children === false || children === '') return null
  return (
    <>
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 wrap-break-word">{children}</dd>
    </>
  )
}

/** Three steps for a finding read in code; the evidence ladder for a bug that happened. */
function HowSure({ bug, preview }: { bug: ReportRow; preview?: ReportPreviewState }) {
  const sure = howSure(bug)
  if (sure) {
    return (
      <span className="flex min-w-0 items-center gap-2" title={sure.hint} data-testid="bug-how-sure">
        <span aria-hidden="true" className="flex w-12 shrink-0 gap-0.5">
          {[1, 2, 3].map((n) => (
            <span key={n} className={`h-1.5 flex-1 rounded-xs ${n <= sure.step ? 'bg-fg-secondary' : 'bg-edge-subtle'}`} />
          ))}
        </span>
        {sure.words}
      </span>
    )
  }
  const evidence = preview?.report
    ? reportEvidence(preview.report)
    : gradedHappenedEvidence({ ...bug, custom_metadata: bug.metadata_source ? { source: bug.metadata_source } : null })
  if (!evidence) return <span className="text-fg-muted">Not rated yet</span>
  return <EvidenceLadder value={evidence} testId="preview-evidence" />
}

/** One black button, the bug's next step, and one quiet one. */
function BugActions({ bug, detailPath, people, onDismiss, onDispatchFix, onOpen, dispatchBusy = false, preflight, dispatchScopeNote = null, readOnly = false, fixGate = 'can' }: BugActionsProps & { bug: ReportRow; detailPath: string; people: number }) {
  if (reportIsClosed(bug.status)) return null
  if (readOnly || fixGate === 'viewer') {
    return (
      <p className="text-sm text-fg-secondary" data-testid="bug-read-only">
        {FIX_VIEWER_LINE} or dismiss it.
      </p>
    )
  }
  // The role is still loading: neither the buttons nor the line, so nothing flickers.
  if (fixGate === 'loading') return null
  const action = bug.bug_state?.action
  const review = action?.kind === 'review_pr' && action.url ? { label: action.label, url: action.url } : null
  const primary = btnClassName({ variant: 'primary', size: 'md', className: 'min-w-0 flex-1 max-sm:min-h-11' })
  return (
    <div className="flex min-w-0 items-center gap-2" data-testid="bug-actions">
      {review ? (
        <a href={review.url} target="_blank" rel="noopener noreferrer" className={primary} data-button-strength="main">{review.label}</a>
      ) : rowOffersFix(bug) ? (
        <DispatchFixPreflight
          busy={dispatchBusy}
          severity={bug.severity}
          blastRadius={people}
          confidence={bug.confidence}
          onConfirm={() => onDispatchFix(bug)}
          blockReason={dispatchScopeNote ?? bug.dispatch_block ?? null}
          onOpenDetail={() => onOpen(bug)}
          preflight={dispatchScopeNote ? undefined : preflight}
          repoUrl={dispatchScopeNote ? null : (preflight?.repoUrl ?? null)}
        />
      ) : (
        <Link to={detailPath} className={primary} title={bug.bug_state?.fix_offer_reason} data-button-strength="main" data-testid="bug-triage">
          {action?.kind === 'triage' && action.label ? action.label : 'Triage'}
        </Link>
      )}
      <Btn kind="quiet" variant="ghost" size="md" onClick={() => onDismiss(bug)} data-testid="bug-dismiss">
        Dismiss
      </Btn>
    </div>
  )
}

/** What only the whole report has. */
function PreviewEvidence({ preview: { report, loading, error, shot }, story }: { preview: ReportPreviewState; story: string | null }) {
  if (loading) return <Loading text="Loading the screenshot and logs…" />
  if (error) return <p role="alert" className="text-sm text-fg-secondary">The screenshot and logs could not be loaded. {error}</p>
  if (!report) return null
  return (
    <div className="flex min-w-0 flex-col gap-3 border-t border-rule-subtle pt-3" data-testid="bug-evidence">
      {report.fix_packet ? <CopyFixPromptButton packet={report.fix_packet} /> : null}
      {report.description && report.description.trim() !== story ? <ProseBlock value={report.description} mode="auto" maxWidth="max-w-none" /> : null}
      {shot.src ? (
        <img src={shot.src} onError={shot.onError} alt="Report screenshot" className="max-h-80 w-auto max-w-full self-start rounded-sm border border-edge/60" />
      ) : (
        <p className="text-sm text-fg-muted">No screenshot came with this report.</p>
      )}
      <SentryContextPanel
        mushiBreadcrumbs={report.breadcrumbs}
        sentryContext={report.custom_metadata?.sentry}
        sentryEventId={report.sentry_event_id}
        sentryReplayId={report.sentry_replay_id}
        sentryTraceId={report.sentry_trace_id}
        sentryRelease={report.sentry_release}
        sentryEnvironment={report.sentry_environment}
        sentryIssueUrl={report.sentry_issue_url}
        sentryLinks={report.sentry_links}
        tags={report.tags}
      />
    </div>
  )
}

function CopyFixPromptButton({ packet }: { packet: string }) {
  const [copied, setCopied] = useState(false)
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(packet)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard blocked: the full report's launcher is the fallback.
    }
  }
  return (
    <Btn kind="bring" glyph="copy" variant="ghost" size="sm" onClick={onCopy} className="self-start">
      {copied ? 'Copied' : 'Copy fix prompt'}
    </Btn>
  )
}
