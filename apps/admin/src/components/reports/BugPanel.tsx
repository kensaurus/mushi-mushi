/**
 * FILE: apps/admin/src/components/reports/BugPanel.tsx
 * PURPOSE: One bug, beside the list (ADR 0147): how bad, what, where it stands, the next step, then the
 *          facts that used to be chips on every row, what is going on, and the way to the full report.
 *          The side panel and the preview drawer both draw it.
 *
 *          It is built from the list's own row, so it costs no read. `preview` adds what only the whole
 *          report has (the screenshot, the fix prompt, Sentry) once somebody opened the bug.
 */

import { Link } from 'react-router-dom'
import { Badge, Btn, btnClassName, CopyButton, Loading, ProseBlock, Tooltip } from '../ui'
import type { ReportDetail } from '../report-detail/types'
import { CopyPromptButton, LEAD_WIDTH } from './CopyPromptButton'
import { usePhone } from '../../lib/phone'
import { PosthogReplayLink } from '../report-detail/PosthogReplayLink'
import { SentryContextPanel } from '../report-detail/SentryContextPanel'
import { posthogReplayLink } from '../../lib/posthogReplayLink'
import { EvidenceLadder } from '../evidence/EvidenceLadder'
import { StatusPill } from '../signal/StatusMark'
import { VitalText } from '../signal/VitalText'
import { gradedHappenedEvidence, reportEvidence } from '../../lib/assessment'
import { bugStateLabel, bugStepStatus, reportIsClosed } from '../../lib/bugState'
import { BugStateBadge } from '../fixes/BugStateBadge'
import { fixedNotConfirmed, TriedIt } from '../fixes/TriedIt'
import { reportHeadline } from '../../lib/format'
import { CodeBlock } from '../ui/CodeBlock'
import { inlineMarkdown } from '../../lib/inlineMarkdown'
import { isLocalDevUrl, LOCAL_DEV_TOOLTIP } from '../../lib/reportOrigin'
import { howSure, knownByWords } from '../../lib/reportProvenance'
import { reportDetailPath } from '../../lib/reportUrl'
import { CATEGORY_LABELS } from '../../lib/tokens'
import type { PreflightState } from '../../lib/useDispatchPreflight'
import { BugFactsBeside, Fact } from './BugFacts'
import { bugStory, storyParts } from './bugStory'
import { LookFirstChip, RowSeverity } from './ReportMetricCells'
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
  /** Its status changed here: read the list again. */
  onChanged?: (id: string) => void
  /** The full report's address, with the list's filters in it. */
  hrefOf?: (row: ReportRow) => string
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

export function BugPanelBody({ bug, activeProjectId, preview, showApp = false, group, hrefOf, ...actions }: Props) {
  const detailPath = hrefOf?.(bug) ?? reportDetailPath(bug.id, activeProjectId)
  const story = bugStory(bug, rowTitle(bug))
  const parts = story ? storyParts(story) : []
  const state = bug.bug_state
  const people = (bug.unique_users ?? 0) > 0 ? bug.unique_users! : (bug.dedup_count ?? 1)
  const loaded = preview?.report ?? null

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="bug-panel-body">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <RowSeverity row={bug} explain />
          {bug.status === 'reopened' ? <StatusPill status="failed" label="Reopened" /> : null}
          {state && !SAID_BY_STEPS.has(state.state) && bug.status !== 'reopened' ? <BugStateBadge state={state.state} label={bugStateLabel(state)} /> : null}
          {hasUnseenReporterReply(bug) ? <Badge tone="accent" dot title="The reporter replied. Open the report to read it.">New reply</Badge> : null}
        </div>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">
          <VitalText text={rowTitle(bug)} />
        </h3>
      </div>

      <StatusStepper status={bugStepStatus(state, bug.status) ?? bug.status} />

      <BugActions key={bug.id} bug={bug} detailPath={detailPath} people={people} preview={preview} {...actions} />
      {/* The button already says it; its hover says why. */}
      {state?.action.label === 'Check the evidence' ? null : <LookFirstChip bugState={state} row={bug} />}

      <BugFactsBeside
        facts={<>
        <Fact label="How it broke">{bug.eb_primary && bug.eb_primary !== 'none' ? <BreakdownLink row={bug} /> : null}</Fact>
        <Fact label="Known by">{knownByWords(bug)}</Fact>
        <Fact label="How sure"><HowSure bug={bug} preview={preview} /></Fact>
        <Fact label="Reached">{(bug.unique_users ?? 0) > 1 ? `${people} people${(bug.dedup_count ?? 1) > 1 ? `, in ${bug.dedup_count} reports` : ''}` : null}</Fact>
        <Fact label="Reports">{(bug.unique_users ?? 0) < 2 && (bug.dedup_count ?? 1) > 1 ? bug.dedup_count : null}</Fact>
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
        </>}
      >
      {story ? (
        <section className="border-t border-rule-subtle pt-3 @xl:border-t-0 @xl:pt-0">
          <h4 className="text-sm font-semibold text-fg">What is going on</h4>
          <div className="mt-1 space-y-2 text-sm text-fg-secondary text-pretty wrap-break-word @xl:text-base @xl:text-fg" data-testid="bug-story">
            {parts.map((part, i) => part.code != null
              ? <CodeBlock key={i} title="View the code" code={part.code} language={part.language} />
              : <p key={i} className={parts.length === 1 ? 'line-clamp-6 @xl:line-clamp-none' : undefined} title={parts.length === 1 ? story : undefined}>{inlineMarkdown(part.text)}</p>)}
          </div>
        </section>
      ) : null}

      <Link to={detailPath} className="inline-flex min-h-8 items-center self-start text-sm font-semibold text-accent-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-10" data-testid="bug-open-full">
        Open the full report<span aria-hidden="true" className="ml-1">›</span>
      </Link>

      {preview ? <PreviewEvidence preview={preview} story={story} /> : null}
      </BugFactsBeside>
    </div>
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
  return <EvidenceLadder value={evidence} testId="preview-evidence" className="max-w-full flex-wrap" />
}

/**
 * One black button, the bug's next step, then the quiet ones. As on the bug's own page (ADR 0163): on a wide
 * screen the prompt leads, because the coding agent is open beside it; on a phone nobody pastes, so the fix leads.
 */
function BugActions({ bug, preview, detailPath, people, onDismiss, onDispatchFix, onOpen, onChanged, dispatchBusy = false, preflight, dispatchScopeNote = null, readOnly = false, fixGate = 'can' }: BugActionsProps & { bug: ReportRow; preview?: ReportPreviewState; detailPath: string; people: number }) {
  const phone = usePhone()
  // The Live tab holds these; Home sends people here to say if a fix works (newcomer test, 2026-12-27).
  if (fixedNotConfirmed(bug) && !readOnly && fixGate === 'can') {
    const state = preview?.report?.bug_state ?? bug.bug_state
    return <TriedIt reportId={bug.id} projectId={bug.project_id} bugPath={detailPath} live={state?.state === 'live'} onChanged={() => onChanged?.(bug.id)} />
  }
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
  const primary = btnClassName({ variant: 'primary', size: 'md', className: LEAD_WIDTH })
  const mayFix = !review && rowOffersFix(bug)
  // A diagnosed bug has its prompt even where no fix of ours may start; an older API says no action.
  const prompt = !review && (action ? action.kind === 'fix' : mayFix)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="bug-actions">
      {/* The preview reads the same address as the bug's page, so it is the whole report. */}
      {prompt ? <CopyPromptButton reportId={bug.id} loaded={(preview?.report ?? null) as unknown as ReportDetail | null} lead={!phone || !mayFix} /> : null}
      {review ? (
        <a href={review.url} target="_blank" rel="noopener noreferrer" className={primary} data-button-strength="main">{review.label}</a>
      ) : mayFix ? (
        <DispatchFixPreflight
          second={prompt && !phone}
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
      ) : prompt ? null : (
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
  const posthogReplay = posthogReplayLink(report.custom_metadata)
  return (
    <div className="flex min-w-0 flex-col gap-3 border-t border-rule-subtle pt-3" data-testid="bug-evidence">
      {report.description && report.description.trim() !== story ? <ProseBlock value={report.description} mode="auto" maxWidth="max-w-none" /> : null}
      {shot.src ? (
        <img src={shot.src} onError={shot.onError} alt="Report screenshot" className="max-h-80 w-auto max-w-full self-start rounded-sm border border-edge/60" />
      ) : (
        <p className="text-sm text-fg-muted">No screenshot came with this report.</p>
      )}
      {posthogReplay ? <PosthogReplayLink href={posthogReplay} /> : null}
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
