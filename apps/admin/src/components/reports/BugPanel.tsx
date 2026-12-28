/**
 * FILE: apps/admin/src/components/reports/BugPanel.tsx
 * PURPOSE: One bug, beside the list (ADR 0147, 0169), in the order a person asks: how bad and what it is, on
 *          the picture of where it stands; what was tried and what went wrong; how sure that is and why it
 *          breaks; the rest behind closed lines; and at the foot, always in view, what to do now. The side panel
 *          and the preview drawer both draw it.
 *
 *          Its head is the list's own row and stands at once. `preview` is the whole report: the story, the
 *          evidence and whether an agent has anything to change are only in there.
 */

import { useRef } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, btnClassName, CopyButton, ProseBlock, Skeleton, Tooltip } from '../ui'
import { SIGN_KINDS, signsOf, type AssessableReport } from '../../lib/assessment'
import { causeOf } from '../../lib/bugLook'
import { reportIsClosed } from '../../lib/bugState'
import { sureOf } from '../../lib/bugSure'
import { bugTale } from '../../lib/bugTale'
import { FIX_VIEWER_LINE, type FixGate } from '../../lib/fixGate'
import { reportHeadline } from '../../lib/format'
import { inlineMarkdown } from '../../lib/inlineMarkdown'
import { nextStepLine } from '../../lib/nextStepLine'
import { usePhone } from '../../lib/phone'
import { posthogReplayLink } from '../../lib/posthogReplayLink'
import { reportHasCodeLocation } from '../../lib/reportCodeLocation'
import { reportDiagnosisView } from '../../lib/reportDiagnosis'
import { isLocalDevUrl, LOCAL_DEV_TOOLTIP } from '../../lib/reportOrigin'
import { knownByWords } from '../../lib/reportProvenance'
import { reportDetailPath } from '../../lib/reportUrl'
import { CATEGORY_LABELS } from '../../lib/tokens'
import type { PreflightState } from '../../lib/useDispatchPreflight'
import { BugFold, BugLine } from '../bug/BugFold'
import { BugTale } from '../bug/BugTale'
import { SureAndWhy } from '../bug/SureAndWhy'
import { WhatNow } from '../bug/WhatNow'
import { fixedNotConfirmed, TriedIt } from '../fixes/TriedIt'
import { BugGround } from '../ground/BugGround'
import { IconChevronRight, IconEye } from '../icons'
import { bugCause } from '../report-detail/bugCause'
import { PosthogReplayLink } from '../report-detail/PosthogReplayLink'
import { SentryContextPanel } from '../report-detail/SentryContextPanel'
import type { ReportDetail } from '../report-detail/types'
import { CodeBlock } from '../ui/CodeBlock'
import { Fact } from './BugFacts'
import { bugStory, storyParts } from './bugStory'
import { CopyPromptButton, LEAD_WIDTH } from './CopyPromptButton'
import { DispatchFixPreflight } from './DispatchFixPreflight'
import { BreakdownLink, FiledBy, reportWhere } from './ReportRowSummaryMeta'
import { SimilarReportsLink } from './SimilarReportsLink'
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

export function BugPanelBody({ bug, activeProjectId, preview, showApp = false, group, hrefOf, ...actions }: Props) {
  const detailPath = hrefOf?.(bug) ?? reportDetailPath(bug.id, activeProjectId)
  const title = rowTitle(bug)
  const story = bugStory(bug, title)
  const people = (bug.unique_users ?? 0) > 0 ? bug.unique_users! : (bug.dedup_count ?? 1)
  // The preview reads the same address as the bug's page, so it is the whole report.
  const report = (preview?.report ?? null) as unknown as ReportDetail | null
  const reading = Boolean(preview?.loading)
  const tale = report ? bugTale(report) : null
  const cause = report ? bugCause(report, title) : null
  const signs = report ? signsOf(report as AssessableReport) : null
  const evidenceRef = useRef<HTMLDetailsElement>(null)
  const broke = bug.eb_primary && bug.eb_primary !== 'none'

  return (
    <div className="flex min-w-0 grow flex-col" data-testid="bug-panel-body">
      <BugGround
        id="bugs"
        bug={bug}
        title={title}
        when={{ received: bug.created_at }}
        badges={hasUnseenReporterReply(bug) ? <Badge tone="accent" dot title="The reporter replied. Open the report to read it.">New reply</Badge> : null}
      />

      {reading ? (
        <div className="space-y-2 border-b border-rule-subtle px-4 py-3 xl:px-6" data-testid="bug-reading">
          <p className="sr-only" role="status">Reading the whole report…</p>
          <Skeleton className="h-11 w-full" /><Skeleton className="h-11 w-full" /><Skeleton className="h-11 w-full" />
        </div>
      ) : tale ? <BugTale tale={tale} /> : story ? (
        <section className="border-b border-rule-subtle px-4 py-3 xl:px-6">
          <h4 className="ground-word">What is going on</h4>
          <Story story={story} />
        </section>
      ) : null}

      <SureAndWhy
        sure={sureOf(report ? { ...report, known_by: bug.known_by, evidence_level: bug.evidence_level } as Parameters<typeof sureOf>[0] : bug, Boolean(report))}
        signs={signs}
        cause={causeOf(report ?? bug)}
        why={cause?.cause ?? null}
        failed={report ? reportDiagnosisView(report).kind === 'failed' : false}
      />

      {preview?.error ? <p role="alert" className="border-b border-rule-subtle px-4 py-2 text-sm text-fg xl:px-6">The whole report could not be read. {preview.error}</p> : null}
      {cause?.fix ? <BugFold title="What fixes it" testId="bug-fold-fix"><p className="whitespace-pre-line">{inlineMarkdown(cause.fix)}</p></BugFold> : null}
      {report && preview ? (
        <BugFold ref={evidenceRef} title="Evidence" hint={`${signs!.length} of ${SIGN_KINDS.length} kinds`} testId="bug-evidence">
          <Evidence report={preview.report!} shot={preview.shot} />
        </BugFold>
      ) : null}
      {broke ? <BugLine title="How it broke" testId="bug-line-broke"><BreakdownLink row={bug} /></BugLine> : null}
      <BugFold title="Every detail" hint={people > 1 ? ((bug.unique_users ?? 0) > 1 ? `${people} people` : `${people} reports`) : null} testId="bug-fold-details">
        {tale && story ? <Story story={story} /> : null}
        <BugFacts bug={bug} people={people} showApp={showApp} group={group} category={report?.category ?? null} />
      </BugFold>
      <Link to={detailPath} className="bug-fold bug-line hover:bg-ground-sage" data-testid="bug-open-full">
        <span className="bug-fold-title">Open the full report</span>
        <span className="bug-fold-hint"><IconChevronRight size={14} /></span>
      </Link>

      <BugNext
        key={bug.id}
        bug={bug}
        detailPath={detailPath}
        people={people}
        report={report}
        reading={reading}
        unsure={cause?.unsure ?? false}
        onEvidence={() => {
          const el = evidenceRef.current
          if (!el) return
          el.open = true
          el.scrollIntoView({ block: 'start' })
        }}
        {...actions}
      />
    </div>
  )
}

/** The report's own words that the title leaves out, with their paragraphs and code. */
function Story({ story }: { story: string }) {
  return (
    <div className="mt-1 space-y-2 text-base text-fg text-pretty wrap-break-word" data-testid="bug-story">
      {storyParts(story).map((part, i) => part.code != null
        ? <CodeBlock key={i} title="View the code" code={part.code} language={part.language} />
        : <p key={i}>{inlineMarkdown(part.text)}</p>)}
    </div>
  )
}

function BugFacts({ bug, people, showApp, group, category }: { bug: ReportRow; people: number; category: string | null } & Pick<Props, 'showApp' | 'group'>) {
  return (
    <dl className="bug-facts">
      <Fact label="Known by">{knownByWords(bug)}</Fact>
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
      <Fact label="Kind">{category ? (CATEGORY_LABELS[category] ?? category) : null}</Fact>
      <Fact label="Report ID"><span className="tabular-nums">{bug.id.slice(0, 8)}</span> <CopyButton value={bug.id} size="sm" label="Copy the report ID" /></Fact>
    </dl>
  )
}

interface NextProps extends Omit<BugActionsProps, 'hrefOf'> {
  bug: ReportRow
  report: ReportDetail | null
  /** The whole report is on its way. */
  reading: boolean
  detailPath: string
  people: number
  unsure: boolean
  onEvidence: () => void
}

/** What to do now: the server's sentence and the buttons. */
function BugNext({ unsure, ...props }: NextProps) {
  const { bug, report, reading } = props
  const state = report?.bug_state ?? bug.bug_state
  // Only the whole report says whether an agent has anything to change. Until it is read there is no main button, so it never turns into another.
  const noCode = Boolean(report) && (state ? state.action.kind === 'fix' : rowOffersFix(bug)) && !reportHasCodeLocation(report!)
  const waits = reading && (state ? state.action.kind === 'fix' : rowOffersFix(bug))
  const actions = <BugActions {...props} noCode={noCode} waits={waits} />
  if (reportIsClosed(bug.status) && !state?.line) return null
  const line = !state?.line || waits ? null : nextStepLine(state, { unsure, noCode })
  const why = !state?.fix_offered && state?.fix_offer_reason && !line?.includes(state.fix_offer_reason) ? state.fix_offer_reason : null
  return (
    <WhatNow line={line ?? (waits ? 'Reading the report…' : null)} note={noCode || waits ? null : why}>{actions}</WhatNow>
  )
}

/**
 * One black button, the bug's next step, then the quiet ones. As on the bug's own page (ADR 0163): on a wide
 * screen the prompt leads, because the coding agent is open beside it; on a phone nobody pastes, so the fix leads.
 */
function BugActions({ bug, report, detailPath, people, noCode, waits, onEvidence, onDismiss, onDispatchFix, onOpen, onChanged, dispatchBusy = false, preflight, dispatchScopeNote = null, readOnly = false, fixGate = 'can' }: Omit<NextProps, 'unsure' | 'reading'> & { noCode: boolean; waits: boolean }) {
  const phone = usePhone()
  // The Live tab holds these; Home sends people here to say if a fix works (newcomer test, 2026-12-27).
  if (fixedNotConfirmed(bug) && !readOnly && fixGate === 'can') {
    const state = report?.bug_state ?? bug.bug_state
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
  const mayFix = !review && !noCode && !waits && rowOffersFix(bug)
  // A diagnosed bug has its prompt even where no fix of ours may start; an older API says no action.
  const prompt = !review && !noCode && !waits && (action ? action.kind === 'fix' : mayFix)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="bug-actions">
      {prompt ? <CopyPromptButton reportId={bug.id} loaded={report} lead={!phone || !mayFix} /> : null}
      {waits ? (
        <Skeleton className="h-9 max-w-80 grow phone:h-11" />
      ) : noCode ? (
        <button type="button" onClick={onEvidence} className={primary} data-button-strength="main" data-testid="bug-check-evidence">
          <IconEye size={14} />
          Check the evidence
        </button>
      ) : review ? (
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

/** What came with the report: its words, the picture, the trace. */
function Evidence({ report, shot }: { report: NonNullable<ReportPreviewState['report']>; shot: ReportPreviewState['shot'] }) {
  const posthogReplay = posthogReplayLink(report.custom_metadata)
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {report.description ? <ProseBlock value={report.description} mode="auto" maxWidth="max-w-none" /> : null}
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
