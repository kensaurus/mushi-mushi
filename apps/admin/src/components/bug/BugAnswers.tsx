/**
 * FILE: apps/admin/src/components/bug/BugAnswers.tsx
 * PURPOSE: What is known about one bug, in the order a person asks (ADR 0169): what was tried and what went
 *          wrong, how sure that is, why it breaks, what fixes it, and the evidence behind a closed line. The panel
 *          beside the Bugs list and the pane beside the Fixes queue both draw it, from one read (`readBug`).
 */

import type { ReactNode, Ref } from 'react'
import { SIGN_KINDS, signsOf, type AssessableReport } from '../../lib/assessment'
import { auditPlace, causeOf } from '../../lib/bugLook'
import { sureOf } from '../../lib/bugSure'
import { bugTale } from '../../lib/bugTale'
import { inlineMarkdown } from '../../lib/inlineMarkdown'
import { posthogReplayLink } from '../../lib/posthogReplayLink'
import { reportDiagnosisView, waitingCause } from '../../lib/reportDiagnosis'
import { bugCause } from '../report-detail/bugCause'
import { PosthogReplayLink } from '../report-detail/PosthogReplayLink'
import { SentryContextPanel } from '../report-detail/SentryContextPanel'
import type { ReportDetail } from '../report-detail/types'
import { bugStory } from '../reports/bugStory'
import type { ReportRow } from '../reports/types'
import type { ReportPreviewState } from '../reports/useReportPreview'
import { ProseBlock, Skeleton } from '../ui'
import { BugFold } from './BugFold'
import { BugTale } from './BugTale'
import { Story } from './Story'
import { SureAndWhy } from './SureAndWhy'

/** `row`: the list's own row; null where the list says nothing about the cause (the fix queue). */
export function readBug(row: ReportRow | null, title: string, preview: ReportPreviewState | undefined) {
  // The preview reads the same address as the bug's page, so it is the whole report.
  const report = (preview?.report ?? null) as unknown as ReportDetail | null
  const about = row ?? (preview?.report as ReportRow | null | undefined) ?? null
  return {
    row, preview, report, about,
    reading: Boolean(preview?.loading),
    tale: report ? bugTale(report) : null,
    story: about ? bugStory(about, title) : null,
    cause: report ? bugCause(report, title) : null,
  }
}

export function BugAnswers({ read, evidenceRef, fix }: {
  read: ReturnType<typeof readBug>
  evidenceRef?: Ref<HTMLDetailsElement>
  /** The fix that was written, in place of the one the diagnosis names. */
  fix?: ReactNode
}) {
  const { row, about, preview, report, reading, tale, story, cause } = read
  const signs = report ? signsOf(report as AssessableReport) : null
  return (
    <>
      {reading ? (
        <div className="space-y-2 border-b border-rule-subtle px-4 py-3 xl:px-6" data-testid="bug-reading">
          <p className="sr-only" role="status">Reading the whole report…</p>
          <Skeleton className="h-11 w-full" /><Skeleton className="h-11 w-full" /><Skeleton className="h-11 w-full" />
        </div>
      ) : tale ? <BugTale tale={tale} /> : story ? <Story story={story} /> : null}

      {about ? (
        <SureAndWhy
          sure={sureOf(report ? { ...report, known_by: about.known_by, evidence_level: about.evidence_level } as Parameters<typeof sureOf>[0] : about, Boolean(report))}
          signs={signs}
          cause={causeOf(report ?? about)}
          place={auditPlace(report ?? about)}
          why={cause?.cause ?? (report ? waitingCause(report) : null)}
          failed={report ? reportDiagnosisView(report).kind === 'failed' : false}
        />
      ) : null}

      {preview?.error ? <p role="alert" className="border-b border-rule-subtle px-4 py-2 text-sm text-fg xl:px-6">{row ? 'The whole report could not be read.' : 'The bug could not be read.'} {preview.error}</p> : null}
      {fix ?? (cause?.fix ? <BugFold title="What fixes it" testId="bug-fold-fix"><p className="whitespace-pre-line">{inlineMarkdown(cause.fix)}</p></BugFold> : null)}
      {report && preview ? (
        <BugFold ref={evidenceRef} title="Evidence" hint={`${signs!.length} of ${SIGN_KINDS.length} kinds`} testId="bug-evidence">
          <Evidence report={preview.report!} shot={preview.shot} />
        </BugFold>
      ) : null}
    </>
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
